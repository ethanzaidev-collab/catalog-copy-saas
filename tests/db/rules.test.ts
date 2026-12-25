/** Rule sets, shop copy, confirmed facts, spot checks, rewriting and approval policy, against the real database. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Copy } from "@/core/types";
import { defaultRules, type RuleSet } from "@/core/ruleset";
import { CHANNELS } from "@/core/channels";
import { closeDatabase } from "@/server/db";
import { OperationError } from "@/server/errors";
import { operations } from "@/server/operations";
import { executeInTeam, type OutputOf } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import type { Role } from "@/server/schema";
import { giveUp, recheckImport, writeItem } from "@/server/writing";
import { admin, buildWorld, csvFor, HONEST, itemsOf, LYING, MAPPING, startBatch, writerOf, type World } from "../support/world";

let world: World;
beforeAll(async () => {
  world = await buildWorld("RULES");
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const as = (role: Role) => world.people[role];
const item = (itemId: string, role: Role = "owner") => executeInTeam(operations.getItem, as(role), world.slug, { itemId });
const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const seg = (text: string) => ({ text, sources: [] as string[] });

/** One item of a new batch, written with this copy. */
async function fresh(copy: Copy, kind: "write" | "check" = "write") {
  const batchId = await startBatch(world.slug, as("owner"), null, kind);
  const ids = await itemsOf(batchId);
  const job = { teamId: world.teamId, itemId: ids[0]! };
  await writeItem(job, writerOf(copy));
  return { batchId, ids, itemId: ids[0]!, job };
}
const approve = (role: Role, itemId: string, version: number, note = "") => executeInTeam(operations.approveItem, as(role), world.slug, { itemId, version, note });
const edit = (role: Role, itemId: string, version: number, copy: Copy) => executeInTeam(operations.editItem, as(role), world.slug, { itemId, version, copy });
async function importAgain(change: (csv: string) => string): Promise<void> {
  const bytes = new Uint8Array(Buffer.from(change(csvFor("RULES").toString())));
  const { id } = await executeInTeam(operations.uploadFile, as("owner"), world.slug, { filename: "again.csv", bytes });
  await executeInTeam(operations.commitImport, as("owner"), world.slug, { importId: id, mapping: MAPPING });
  await recheckImport({ teamId: world.teamId, importId: id, userId: as("owner").userId });
}

describe("rule sets", () => {
  const rules = (change: Partial<RuleSet> = {}): RuleSet => ({ ...defaultRules(CHANNELS[0]!), ...change });
  const create = (name: string) => executeInTeam(operations.createRuleset, as("editor"), world.slug, { name, rules: rules() });
  const update = (rulesetId: string, version: number, name: string, change: Partial<RuleSet>) =>
    executeInTeam(operations.updateRuleset, as("editor"), world.slug, { rulesetId, version, name, rules: rules(change) });

  test("a batch keeps the version it was started with", async () => {
    const { id } = await create("Strict words");
    const { id: batchId } = await executeInTeam(operations.createBatch, as("owner"), world.slug, { kind: "write", rulesetId: id, importId: null });
    await update(id, 1, "Strict words", { avoid: ["simple"] });
    const { id: later } = await executeInTeam(operations.createBatch, as("owner"), world.slug, { kind: "write", rulesetId: id, importId: null });
    const status = async (batch: string) => {
      const [itemId] = await itemsOf(batch);
      await writeItem({ teamId: world.teamId, itemId: itemId! }, writerOf(HONEST));
      return (await item(itemId!)).status;
    };
    // "A simple shape." is fine by version 1 and not by version 2.
    expect([await status(batchId), await status(later)]).toEqual(["ready", "flagged"]);
  });

  test("two people saving at once: the second is told, nothing is lost", async () => {
    const { id } = await create("Raced");
    const both = await Promise.all([code(update(id, 1, "Raced", { tone: "warm" })), code(update(id, 1, "Raced", { tone: "crisp" }))]);
    expect(both.sort()).toEqual(["allowed", "conflict"]);
  });

  test("a name is used once, whatever its capitals, and is free again after archiving", async () => {
    const { id } = await create("Seasonal");
    expect(await code(create("SEASONAL"))).toBe("invalid");
    expect((await Promise.all([code(create("Twin")), code(create("twin"))])).sort()).toEqual(["allowed", "invalid"]);
    await executeInTeam(operations.archiveRuleset, as("editor"), world.slug, { rulesetId: id });
    expect(await code(create("Seasonal"))).toBe("allowed");
    expect(await code(update(id, 1, "Seasonal", {}))).toBe("not_found");
    expect(await code(executeInTeam(operations.createBatch, as("owner"), world.slug, { kind: "write", rulesetId: id, importId: null }))).toBe("not_found");
  });

  test("the last set cannot be archived", async () => {
    const other = await buildWorld("LAST");
    const sets = await executeInTeam(operations.listRulesets, other.people.owner, other.slug, {});
    const archive = (rulesetId: string) => code(executeInTeam(operations.archiveRuleset, other.people.owner, other.slug, { rulesetId }));
    expect([await archive(sets[0]!.id), await archive(sets[1]!.id), await archive(sets[2]!.id)]).toEqual(["allowed", "allowed", "invalid"]);
  });

  test("the record says what was changed and leaves out what was not", async () => {
    const { id } = await create("Recorded");
    await update(id, 1, "Recorded", { title: { max: 55 }, tone: "warm" });
    const { rows } = await executeInTeam(operations.listRecord, as("owner"), world.slug, {});
    expect(rows.find((row) => row.action === "rules.changed" && row.target === id)!.detail).toEqual({
      name: "Recorded",
      version: 2,
      before: { title: { max: 70 }, tone: "plain" },
      after: { title: { max: 55 }, tone: "warm" },
    });
  });
});

describe("the shop's own copy", () => {
  test("goes through the same check without a model, and is not labelled as written by AI", async () => {
    const never = { ...writerOf(HONEST), write: async () => Promise.reject(new Error("a model was asked")) };
    const batchId = await startBatch(world.slug, as("owner"), world.importId, "check");
    const [itemId] = await itemsOf(batchId);
    expect(await writeItem({ teamId: world.teamId, itemId: itemId! }, never)).toBe("written");
    const found = await item(itemId!);
    expect(found).toMatchObject({ status: "flagged", kind: "check", draft: { author: "file", model: null, version: 1 } });
    expect(found.draft!.copy.description.map((part) => part.text)).toEqual(["Holds 300 ml.", "Fully waterproof."]);

    await edit("owner", itemId!, 1, HONEST);
    await approve("owner", itemId!, 2);
    const google = await executeInTeam(operations.exportBatch, as("owner"), world.slug, { batchId, format: "google" });
    expect(google.text.split("\n")[1]!.split("\t")).toEqual(["RULES-1", "Mug", "", "Holds 300 ml.", ""]);
    expect((await executeInTeam(operations.exportBatch, as("owner"), world.slug, { batchId })).text).toMatch(/"no"\r\n$/);
  });

  test("copy a model wrote is labelled in both files, also after a person edited it", async () => {
    const { batchId, itemId } = await fresh(HONEST);
    await edit("owner", itemId, 1, { ...HONEST, description: [seg("Holds 300 ml, for every day.")] });
    await approve("owner", itemId, 2);
    const google = await executeInTeam(operations.exportBatch, as("owner"), world.slug, { batchId, format: "google" });
    expect(google.text.split("\n")[1]).toBe('RULES-1\t\ttrained_algorithmic_media:"Mug"\t\ttrained_algorithmic_media:"Holds 300 ml, for every day."');
    expect((await executeInTeam(operations.exportBatch, as("owner"), world.slug, { batchId })).text).toContain('"title, bullets, description"');
  });

  test("a file without columns for it leaves the shop copy as it was", async () => {
    const bytes = new Uint8Array(csvFor("RULES"));
    const { id } = await executeInTeam(operations.uploadFile, as("owner"), world.slug, { filename: "plain.csv", bytes });
    await executeInTeam(operations.commitImport, as("owner"), world.slug, { importId: id, mapping: { ...MAPPING, currentTitle: null, currentDescription: null } });
    expect((await executeInTeam(operations.countProducts, as("owner"), world.slug, { importId: id })).withCopy).toBe(3);
  });
});

describe("a fact confirmed by a person", () => {
  const confirm = (productId: string, label: string, value: string) =>
    executeInTeam(operations.confirmFact, as("editor"), world.slug, { productId, label, value, note: "data sheet, page 2" });

  test("backs copy that waits, says who stands behind it, and can be taken back", async () => {
    const { itemId } = await fresh(LYING);
    const { productId, status } = await item(itemId);
    expect(status).toBe("flagged");
    await confirm(productId, "Water resistance", "Fully waterproof");
    const after = await item(itemId);
    expect(after.status).toBe("ready");
    const row = after.confirmed.find((fact) => fact.label === "Water resistance")!;
    expect(row).toMatchObject({ value: "Fully waterproof", note: "data sheet, page 2", by: "RULES editor" });
    await executeInTeam(operations.withdrawFact, as("editor"), world.slug, { productId, factId: row.id });
    expect((await item(itemId)).status).toBe("flagged");
  });

  test("never overrides the file: not when it is added, and not when the file learns the same thing later", async () => {
    const { itemId } = await fresh(HONEST);
    const { productId } = await item(itemId);
    expect(await code(confirm(productId, "material", "Gold"))).toBe("invalid");
    await confirm(productId, "Finish", "Glazed");
    expect((await item(itemId)).facts.fields.map((field) => field.value)).toContain("Glazed");
    await importAgain((csv) => csv.replace("Capacity", "Finish"));
    const fields = (await item(itemId)).facts.fields.filter((field) => field.label === "Finish");
    expect(fields.map((field) => field.value)).toEqual(["300 ml"]);
    await importAgain((csv) => csv);
    expect((await item(itemId)).facts.fields.map((field) => field.value)).toContain("Glazed");
  });

  test("cannot make room for a claim that is never allowed", async () => {
    const { itemId } = await fresh({ ...HONEST, description: [seg("Our best mug.")] });
    const { productId } = await item(itemId);
    await confirm(productId, "Rank", "best mug");
    expect((await item(itemId)).status).toBe("flagged");
  });
});

describe("when the product data changes", () => {
  test("approved copy that is no longer true goes back to review, and says why", async () => {
    const { itemId } = await fresh(HONEST);
    await approve("owner", itemId, 1);
    await importAgain((csv) => csv);
    expect((await item(itemId)).status).toBe("approved");
    await importAgain((csv) => csv.replaceAll(",300 ml,", ",250 ml,"));
    const after = await item(itemId);
    expect(after.status).toBe("flagged");
    expect(after.history[0]).toMatchObject({ action: "reopened", note: expect.stringMatching(/product data changed/) });
    await importAgain((csv) => csv);
    expect((await item(itemId)).status).toBe("ready");
  });

  test("a statement somebody accepted with a reason stays accepted", async () => {
    const { itemId } = await fresh(LYING);
    await approve("owner", itemId, 2, "The supplier confirmed it");
    await importAgain((csv) => csv);
    expect((await item(itemId)).status).toBe("approved");
  });
});

describe("approval policy", () => {
  const policy = (approveTogether: boolean, secondPerson: boolean) => executeInTeam(operations.setPolicy, as("owner"), world.slug, { approveTogether, secondPerson });
  const together = (role: Role, batchId: string) => executeInTeam(operations.approveReady, as(role), world.slug, { batchId });
  afterAll(() => policy(true, false));

  test("nobody approves their own edit, alone or together, and somebody else can", async () => {
    await policy(true, true);
    const { batchId, itemId } = await fresh(HONEST);
    await edit("editor", itemId, 1, HONEST);
    expect((await item(itemId, "editor")).needsSomebodyElse).toBe(true);
    expect(await code(approve("editor", itemId, 2))).toBe("invalid");
    expect(await together("editor", batchId)).toEqual({ approved: 0, held: 0, own: 1 });
    expect((await item(itemId, "reviewer")).needsSomebodyElse).toBe(false);
    expect(await together("reviewer", batchId)).toEqual({ approved: 1, held: 0, own: 0 });
  });

  test("asking a model for another wording does not make one's own edit somebody else's", async () => {
    await policy(true, true);
    const { batchId, itemId, job } = await fresh(HONEST);
    await edit("editor", itemId, 1, HONEST);
    await executeInTeam(operations.rewriteItem, as("editor"), world.slug, { itemId, version: 2, path: "description.0" });
    await writeItem({ ...job, rewrite: { path: "description.0", version: 2 } }, writerOf(HONEST, "A calm shape."));
    expect(await item(itemId, "editor")).toMatchObject({ status: "ready", needsSomebodyElse: true, draft: { version: 3, author: "model" } });
    expect(await code(approve("editor", itemId, 3))).toBe("invalid");
    expect(await together("editor", batchId)).toEqual({ approved: 0, held: 0, own: 1 });
    expect(await code(approve("reviewer", itemId, 3))).toBe("allowed");
  });

  test("approving together can be switched off", async () => {
    await policy(false, false);
    const { batchId, itemId } = await fresh(HONEST);
    expect(await code(together("owner", batchId))).toBe("invalid");
    expect(await code(approve("owner", itemId, 1))).toBe("allowed");
  });
});

describe("spot checks", () => {
  const draw = (batchId: string, count: number) => executeInTeam(operations.drawSpotChecks, as("reviewer"), world.slug, { batchId, count });
  const state = (batchId: string) => executeInTeam(operations.getSpotChecks, as("reviewer"), world.slug, { batchId });
  const answer = (input: Parameters<typeof operations.answerSpotCheck.run>[1]) => executeInTeam(operations.answerSpotCheck, as("reviewer"), world.slug, input);

  test("what a person finds goes back to review and stays marked until the sentence is changed", async () => {
    const { batchId, itemId } = await fresh(HONEST);
    await approve("owner", itemId, 1);
    await draw(batchId, 10);
    const { next, drawn, left } = await state(batchId);
    expect([drawn, left]).toEqual([1, 0]);
    expect(await code(answer({ checkId: next!.id, result: "missed", sentence: "Not in the copy.", reason: "Wrong" }))).toBe("invalid");
    await answer({ checkId: next!.id, result: "missed", sentence: "For every day.", reason: "Only for guests" });
    expect(await code(answer({ checkId: next!.id, result: "fine" }))).toBe("conflict");

    const found = await item(itemId);
    expect(found.status).toBe("flagged");
    expect(found.history[0]).toMatchObject({ action: "reopened", note: "Spot check: Only for guests" });
    expect(await code(approve("owner", itemId, 1))).toBe("invalid");
    const elsewhere = await edit("owner", itemId, 1, { ...HONEST, title: seg("A Mug") });
    expect(elsewhere.status).toBe("flagged");
    const changed = await edit("owner", itemId, 2, { ...HONEST, bullets: [HONEST.bullets[0]!, seg("A calm look."), HONEST.bullets[2]!] });
    expect(changed.status).toBe("ready");
    expect(await state(batchId)).toMatchObject({ read: 1, missed: 1, misses: [{ sentence: "For every day.", by: "RULES reviewer" }] });
  });

  test("only copy that passed by itself is drawn, and each text once", async () => {
    const { batchId, ids } = await fresh(HONEST);
    await writeItem({ teamId: world.teamId, itemId: ids[1]! }, writerOf(HONEST));
    await writeItem({ teamId: world.teamId, itemId: ids[2]! }, writerOf(LYING));
    await approve("owner", ids[2]!, 2, "Accepted with a reason");
    const draws = await Promise.all([code(draw(batchId, 2)), code(draw(batchId, 2))]);
    expect(draws.sort()).toEqual(["allowed", "invalid"]);
    const drawn = await admin(async (client) => (await client.query<{ item_id: string }>("select item_id from app.spot_checks where batch_id = $1", [batchId])).rows);
    expect(drawn.map((row) => row.item_id).sort()).toEqual([ids[0]!, ids[1]!].sort());
  });
});

describe("writing one part again", () => {
  const ask = (itemId: string, version: number, path: "title" | `bullets.${number}` | `description.${number}`) =>
    executeInTeam(operations.rewriteItem, as("reviewer"), world.slug, { itemId, version, path });

  test("replaces the part, keeps the rest and adds a version", async () => {
    const { itemId, job } = await fresh(LYING);
    await ask(itemId, 2, "description.1");
    expect((await item(itemId)).status).toBe("generating");
    expect(await code(approve("owner", itemId, 2, "Too early to say"))).toBe("conflict");
    const rewrite = { ...job, rewrite: { path: "description.1" as const, version: 2 } };
    expect(await writeItem(rewrite, writerOf(HONEST, "A calm shape."))).toBe("written");
    expect(await writeItem(rewrite, writerOf(HONEST, "Another one."))).toBe("skipped");
    const { draft, status } = await item(itemId);
    expect(status).toBe("ready");
    expect(draft).toMatchObject({ version: 3, author: "model" });
    expect(draft!.copy.description.map((part) => part.text)).toEqual(["Holds 300 ml.", "A calm shape."]);
    expect(draft!.copy.bullets).toEqual(LYING.bullets);
  });

  test("copy that was turned down and could not be written again is still turned down", async () => {
    const reject = (itemId: string) => executeInTeam(operations.rejectItem, as("reviewer"), world.slug, { itemId, version: 2, note: "Not like this" });
    const refused = await fresh(LYING);
    // Accepted first and turned down after that: the last word counts.
    await approve("owner", refused.itemId, 2, "Accepted with a reason");
    await reject(refused.itemId);
    await ask(refused.itemId, 2, "description.1");
    await giveUp(refused.job, "No other wording was found for this part.");
    expect(await item(refused.itemId)).toMatchObject({ status: "rejected", error: "No other wording was found for this part." });

    // Copy that was waiting for a decision waits for it again.
    const open = await fresh(LYING);
    await ask(open.itemId, 2, "description.1");
    await giveUp(open.job, "No other wording was found for this part.");
    expect((await item(open.itemId)).status).toBe("flagged");

    // And a new wording is new copy, whatever was said about the old one.
    const rewritten = await fresh(LYING);
    await reject(rewritten.itemId);
    await ask(rewritten.itemId, 2, "description.1");
    expect(await writeItem({ ...rewritten.job, rewrite: { path: "description.1" as const, version: 2 } }, writerOf(HONEST, "A calm shape."))).toBe("written");
    expect((await item(rewritten.itemId)).status).toBe("ready");
  });

  test("a slow answer to an old request does not land in a newer one", async () => {
    const { itemId, job } = await fresh(LYING);
    await ask(itemId, 2, "description.1");
    const first = { ...job, rewrite: { path: "description.1" as const, version: 2 } };
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    let asked = () => {};
    const started = new Promise<void>((resolve) => (asked = resolve));
    const slow = { ...writerOf(HONEST), rewrite: async () => (asked(), await waiting, { segment: { text: "Too late.", sources: [] } }) };
    const late = writeItem(first, slow);
    await started;
    expect(await writeItem(first, writerOf(HONEST, "A calm shape."))).toBe("written");
    await ask(itemId, 3, "title");
    answer();
    expect(await late).toBe("skipped");
    expect(await item(itemId)).toMatchObject({ status: "generating", draft: { version: 3 } });
  });

  test("when it fails, the copy that was there is still there", async () => {
    const { itemId, job } = await fresh(LYING);
    await ask(itemId, 2, "title");
    await giveUp(job, "The model did not answer.");
    expect(await item(itemId)).toMatchObject({ status: "flagged", error: "The model did not answer.", draft: { version: 2 } });
    await ask(itemId, 2, "title");
    expect(await writeItem({ ...job, rewrite: { path: "title", version: 2 } }, writerOf(HONEST, LYING.title.text))).toBe("skipped");
    expect((await item(itemId)).error).toMatch(/No other wording/);
  });

  test("a part that is not there, and a version nobody sees any more, are refused", async () => {
    const { itemId } = await fresh(HONEST);
    expect(await code(ask(itemId, 1, "bullets.9"))).toBe("invalid");
    await edit("owner", itemId, 1, HONEST);
    expect(await code(ask(itemId, 1, "title"))).toBe("conflict");
  });
});

test("products that miss something can be left out", async () => {
  const csv = `SKU,Name,Category,Material,Capacity,Description,Color\nFULL,Fen Mug,Drinkware,Cork,300 ml,,Sand\nTHIN,Fen Mug,Drinkware,,300 ml,,\n`;
  const { id: importId } = await executeInTeam(operations.uploadFile, as("owner"), world.slug, { filename: "two.csv", bytes: new Uint8Array(Buffer.from(csv)) });
  const mapping = { ...MAPPING, attributes: [3, 4, 6], currentTitle: null, currentDescription: null };
  await executeInTeam(operations.commitImport, as("owner"), world.slug, { importId, mapping });
  const report = await executeInTeam(operations.checkReadiness, as("reviewer"), world.slug, { rulesetId: world.rulesetId, importId });
  expect(report).toMatchObject({ total: 2, ready: 1, open: [{ sku: "THIN", met: 2, total: 4 }] });
  const { id: batchId } = await executeInTeam(operations.createBatch, as("owner"), world.slug, { kind: "write", rulesetId: world.rulesetId, importId, readyOnly: true });
  expect((await executeInTeam(operations.getBatch, as("owner"), world.slug, { batchId })).total).toBe(1);
  expect(await code(executeInTeam(operations.createBatch, as("owner"), world.slug, { kind: "check", rulesetId: world.rulesetId, importId }))).toBe("invalid");
});

test("the record is read page by page, newest first, without gaps", async () => {
  const seen: number[] = [];
  let before: number | null = null;
  do {
    const page: OutputOf<typeof operations.listRecord> = await executeInTeam(operations.listRecord, as("owner"), world.slug, { before });
    seen.push(...page.rows.map((row) => row.id));
    before = page.older;
  } while (before);
  const [total] = await admin(async (client) => (await client.query<{ value: string }>("select count(*) as value from app.audit_events where team_id = $1", [world.teamId])).rows);
  expect(seen).toHaveLength(Number(total!.value));
  expect(seen).toEqual([...new Set(seen)].sort((a, b) => b - a));
});
