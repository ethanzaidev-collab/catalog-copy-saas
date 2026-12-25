/** The path of a product from the file to the export, and what happens when a step is repeated, raced or fails. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Copy } from "@/core/types";
import { closeDatabase, withScope } from "@/server/db";
import { OperationError } from "@/server/errors";
import { limit } from "@/server/limits";
import { operations } from "@/server/operations";
import { UPLOADS_KEPT } from "@/server/operations/catalog";
import { executeAsPerson, executeInTeam } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { items } from "@/server/schema";
import { finishBatchIfDone, giveUp, writeItem } from "@/server/writing";
import { admin, buildWorld, csvFor, HONEST, itemsOf, LYING, MAPPING, person, PLAIN_MAPPING, startBatch, writerOf, type World } from "../support/world";

let world: World;
beforeAll(async () => {
  world = await buildWorld("FLOW");
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const owner = () => world.people.owner;
const item = (itemId: string) => executeInTeam(operations.getItem, owner(), world.slug, { itemId });
const batch = (batchId: string) => executeInTeam(operations.getBatch, owner(), world.slug, { batchId });
const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const upload = (bytes: Buffer, filename = "a.csv") => executeInTeam(operations.uploadFile, owner(), world.slug, { filename, bytes: new Uint8Array(bytes) });

describe("import", () => {
  test("the same file twice updates the products and adds none", async () => {
    const count = async () => (await executeInTeam(operations.listProducts, owner(), world.slug, {})).total;
    const before = await count();
    const { id } = await upload(csvFor("FLOW"));
    await executeInTeam(operations.commitImport, owner(), world.slug, { importId: id, mapping: MAPPING });
    expect(await count()).toBe(before);
    expect(await code(executeInTeam(operations.commitImport, owner(), world.slug, { importId: id, mapping: MAPPING }))).toBe("conflict");
  });

  test("the uploaded text is gone once the import is finished", async () => {
    const rows = await admin(async (client) => (await client.query("select 1 from app.imports where status = 'done' and raw_text is not null")).rowCount);
    expect(rows).toBe(0);
  });

  test("two people importing one file at once: one wins, the other is told", async () => {
    const { id } = await upload(csvFor("RACE"));
    const both = await Promise.all([0, 1].map(() => code(executeInTeam(operations.commitImport, owner(), world.slug, { importId: id, mapping: MAPPING }))));
    expect(both.sort()).toEqual(["allowed", "conflict"]);
  });

  test("of the files that were uploaded and never imported, only the newest few are kept", async () => {
    const team = await executeAsPerson(operations.createTeam, owner(), { personName: "FLOW owner", teamName: "Many uploads" });
    const put = async (name: string) => (await executeInTeam(operations.uploadFile, owner(), team.slug, { filename: name, bytes: new Uint8Array(csvFor("KEPT")) })).id;
    const first = await put("first.csv");
    await executeInTeam(operations.commitImport, owner(), team.slug, { importId: first, mapping: MAPPING });
    const ids: string[] = [];
    for (let n = 0; n < UPLOADS_KEPT + 2; n++) ids.push(await put(`${n}.csv`));
    const left = await admin(
      async (client) => (await client.query<{ id: string; status: string }>("select i.id, i.status from app.imports i join app.teams t on t.id = i.team_id where t.slug = $1", [team.slug])).rows,
    );
    expect(left.filter((row) => row.status === "mapping").map((row) => row.id).sort()).toEqual(ids.slice(-UPLOADS_KEPT).sort());
    // What was imported stays, and so does what another team has lying around.
    expect(left.filter((row) => row.status === "done").map((row) => row.id)).toEqual([first]);
    expect(await code(executeInTeam(operations.getImport, owner(), world.slug, { importId: world.openImportId }))).toBe("allowed");
    expect(await code(executeInTeam(operations.getImport, owner(), team.slug, { importId: ids[0]! }))).toBe("not_found");
    expect(await code(executeInTeam(operations.getImport, owner(), team.slug, { importId: ids.at(-1)! }))).toBe("allowed");
  });

  test("uploading has an end", async () => {
    const team = await executeAsPerson(operations.createTeam, owner(), { personName: "FLOW owner", teamName: "Too many uploads" });
    const put = () => executeInTeam(operations.uploadFile, owner(), team.slug, { filename: "a.csv", bytes: new Uint8Array(csvFor("END")) });
    for (let n = 0; n < 30; n++) await put();
    expect(await put().catch((error: Error) => error.message)).toMatch(/30 files in the last hour/);
    expect(await code(upload(csvFor("FLOW")))).toBe("allowed");
  });

  test("a search term is a text to look for, not a pattern", async () => {
    expect((await executeInTeam(operations.listProducts, owner(), world.slug, { search: "%" })).total).toBe(0);
    expect((await executeInTeam(operations.listProducts, owner(), world.slug, { search: "flow-1" })).total).toBe(1);
  });
});

describe("writing", () => {
  test("a job that runs twice writes once", async () => {
    const batchId = await startBatch(world.slug, owner(), null);
    const [itemId] = await itemsOf(batchId);
    const job = { teamId: world.teamId, itemId: itemId! };
    expect(await writeItem(job, writerOf(HONEST))).toBe("written");
    expect(await writeItem(job, writerOf(HONEST))).toBe("skipped");
    expect((await item(itemId!)).draft?.version).toBe(1);
  });

  test("a job that runs twice at the same time writes once", async () => {
    const batchId = await startBatch(world.slug, owner(), null);
    const [itemId] = await itemsOf(batchId);
    const job = { teamId: world.teamId, itemId: itemId! };
    const outcomes = await Promise.all([writeItem(job, writerOf(HONEST)), writeItem(job, writerOf(HONEST))]);
    expect(outcomes.sort()).toEqual(["skipped", "written"]);
    expect((await item(itemId!)).draft?.version).toBe(1);
  });

  test("the last two items finishing at the same moment still finish the batch", async () => {
    const batchId = await startBatch(world.slug, owner(), null);
    const [first, ...others] = await itemsOf(batchId);
    const last = others.pop()!;
    for (const itemId of others) await writeItem({ teamId: world.teamId, itemId }, writerOf(HONEST));
    // Each has stored its own item and cannot see the other's yet when it asks whether the batch is done.
    let stored = 0;
    let open = () => {};
    const both = new Promise<void>((resolve) => (open = resolve));
    const finish = (itemId: string) =>
      withScope({ teamId: world.teamId }, async (tx) => {
        await tx.update(items).set({ status: "ready" }).where(eq(items.id, itemId));
        if (++stored === 2) open();
        await both;
        await finishBatchIfDone(tx, batchId);
      });
    await Promise.all([finish(first!), finish(last)]);
    expect((await batch(batchId)).status).toBe("finished");
  });

  test("one item that fails for good does not stop the rest", async () => {
    const batchId = await startBatch(world.slug, owner(), null);
    const [first, ...rest] = await itemsOf(batchId);
    const broken = { ...writerOf(HONEST), write: async () => Promise.reject(new Error("model is down")) };
    await expect(writeItem({ teamId: world.teamId, itemId: first! }, broken)).rejects.toThrow("model is down");
    await giveUp({ teamId: world.teamId, itemId: first! }, "The model did not answer.");
    for (const itemId of rest) await writeItem({ teamId: world.teamId, itemId }, writerOf(HONEST));
    const { status, counts } = await batch(batchId);
    expect(status).toBe("finished");
    expect(counts).toMatchObject({ failed: 1, ready: rest.length });
    expect((await item(first!)).error).toBe("The model did not answer.");
  });

  test("a job for another team's item finds nothing", async () => {
    const other = await buildWorld("ELSE");
    const batchId = await startBatch(other.slug, other.people.owner, other.importId);
    const [itemId] = await itemsOf(batchId);
    expect(await writeItem({ teamId: world.teamId, itemId: itemId! }, writerOf(HONEST))).toBe("skipped");
  });

  test("both attempts are kept, so a rewrite can be compared with what it replaced", async () => {
    const versions = await admin(
      async (client) => (await client.query<{ version: number }>("select version from app.drafts where item_id = $1 order by 1", [world.flaggedItem])).rows,
    );
    expect(versions.map((row) => row.version)).toEqual([1, 2]);
  });
});

describe("review", () => {
  const fresh = async (copy: Copy): Promise<string> => {
    const batchId = await startBatch(world.slug, owner(), null);
    const [itemId] = await itemsOf(batchId);
    await writeItem({ teamId: world.teamId, itemId: itemId! }, writerOf(copy));
    return itemId!;
  };
  const approve = (itemId: string, version: number, note = "") => executeInTeam(operations.approveItem, owner(), world.slug, { itemId, version, note });
  const edit = (itemId: string, version: number, copy: Copy) => executeInTeam(operations.editItem, owner(), world.slug, { itemId, version, copy });

  test("unsupported copy needs a reason, and the reason is kept with the name", async () => {
    const itemId = await fresh(LYING);
    expect((await item(itemId)).status).toBe("flagged");
    expect(await code(approve(itemId, 2))).toBe("invalid");
    await approve(itemId, 2, "The supplier confirmed it");
    const { status, history } = await item(itemId);
    expect(status).toBe("approved");
    expect(history[0]).toMatchObject({ action: "approved", note: "The supplier confirmed it", by: "FLOW owner" });
  });

  test("a channel limit cannot be overruled with a reason", async () => {
    const itemId = await fresh(HONEST);
    const long: Copy = { ...HONEST, title: { text: "Mug ".repeat(30).trim(), sources: [] } };
    expect((await edit(itemId, 1, long)).status).toBe("flagged");
    expect(await code(approve(itemId, 2, "I really want this title"))).toBe("invalid");
  });

  test("an edit goes through the same check as the model's copy", async () => {
    const itemId = await fresh(HONEST);
    expect((await edit(itemId, 1, LYING)).status).toBe("flagged");
    expect((await edit(itemId, 2, HONEST)).status).toBe("ready");
  });

  test("nobody approves a version they have not seen", async () => {
    const itemId = await fresh(HONEST);
    await edit(itemId, 1, HONEST);
    expect(await code(approve(itemId, 1))).toBe("conflict");
    expect(await code(edit(itemId, 1, HONEST))).toBe("conflict");
  });

  test("approving twice at once is recorded once", async () => {
    const itemId = await fresh(HONEST);
    expect((await Promise.all([code(approve(itemId, 1)), code(approve(itemId, 1))])).sort()).toEqual(["allowed", "conflict"]);
    expect((await item(itemId)).history).toHaveLength(1);
  });

  test("copy is checked against the product as it is now", async () => {
    const itemId = await fresh(HONEST);
    const changed = Buffer.from(csvFor("FLOW").toString().replaceAll("300 ml", "250 ml"));
    const { id } = await upload(changed);
    await executeInTeam(operations.commitImport, owner(), world.slug, { importId: id, mapping: MAPPING });
    expect(await code(approve(itemId, 1))).toBe("invalid");
    const { batchId } = await item(itemId);
    expect(await executeInTeam(operations.approveReady, owner(), world.slug, { batchId })).toEqual({ approved: 0, held: 1, own: 0 });
    const { id: back } = await upload(csvFor("FLOW"));
    await executeInTeam(operations.commitImport, owner(), world.slug, { importId: back, mapping: MAPPING });
    await approve(itemId, 1);
  });
});

describe("export", () => {
  test("holds approved copy only, and cells that look like formulas are defused", async () => {
    const bytes = Buffer.from("SKU,Name,Category,Material,Capacity,Description\n=1+1,Mug,Drinkware,Cork,300 ml,\n@b,Mug,Drinkware,Cork,300 ml,\n");
    const { id: importId } = await upload(bytes);
    await executeInTeam(operations.commitImport, owner(), world.slug, { importId, mapping: PLAIN_MAPPING });
    const batchId = await startBatch(world.slug, owner(), importId);
    const [first, second] = await itemsOf(batchId);
    await writeItem({ teamId: world.teamId, itemId: first! }, writerOf(HONEST));
    await writeItem({ teamId: world.teamId, itemId: second! }, writerOf(LYING));
    expect(await code(executeInTeam(operations.exportBatch, owner(), world.slug, { batchId }))).toBe("invalid");
    await executeInTeam(operations.approveReady, owner(), world.slug, { batchId });
    const { text: csv } = await executeInTeam(operations.exportBatch, owner(), world.slug, { batchId });
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^"'=1\+1","Own storefront","Mug"/);
    expect(csv).not.toContain("waterproof");
  });
});

describe("teams", () => {
  test("two teams with one name get two addresses", async () => {
    const make = async () => executeAsPerson(operations.createTeam, await person("p"), { personName: "P", teamName: "Same Name & Co" });
    const [one, two] = [await make(), await make()];
    expect(one.slug).toBe("same-name-co");
    expect(two.slug).toMatch(/^same-name-co-[0-9a-f]{6}$/);
  });

  test.each(["日本", "---", "Ünïcode Größe", "a".repeat(80)])("a team can be called %s", async (teamName) => {
    const { slug } = await executeAsPerson(operations.createTeam, await person("p"), { personName: "P", teamName });
    expect(slug).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
  });
});

describe("limits", () => {
  test("count across parallel requests", async () => {
    const outcomes = await Promise.all(Array.from({ length: 12 }, () => code(limit("test", "same key", 5, 3600, "Too many."))));
    expect(outcomes.filter((outcome) => outcome === "allowed")).toHaveLength(5);
    expect(outcomes.filter((outcome) => outcome === "limited")).toHaveLength(7);
    expect(await code(limit("test", "other key", 5, 3600, "Too many."))).toBe("allowed");
  });
});
