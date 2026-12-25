/** What the worker does for one job. Safe to run twice: the second run finds the item already done and stops. */
import "server-only";
import { and, desc, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import { checkCopy, cleanCopy } from "@/core/gate/check";
import { produce, produceRewrite, type Draft } from "@/core/writer/produce";
import type { SecondReader, Writer } from "@/core/writer/types";
import { charge, giveBack } from "./credits";
import { factsOf, hold, itsRules, objectionsTo, outcome, recheck, rulesFor, type Rules } from "./checking";
import { withScope, type Tx } from "./db";
import type { RecheckJob, WriteCopyJob } from "./queues";
import { auditEvents, batches, decisions, drafts, items, products, rulesetVersions } from "./schema";

const UNFINISHED = ["queued", "generating"] as const;

/** Locks the batch row, so that two items finishing at once cannot each think the other is still open. */
export async function finishBatchIfDone(tx: Tx, batchId: string): Promise<void> {
  await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, batchId)).for("update");
  await tx
    .update(batches)
    .set({ status: "finished", pauseReason: null, finishedAt: sql`now()` })
    .where(
      and(
        eq(batches.id, batchId),
        // Paused too: what was being written when somebody pressed pause may have been the last of it.
        ne(batches.status, "finished"),
        notExists(tx.select({ one: sql`1` }).from(items).where(and(eq(items.batchId, batchId), inArray(items.status, [...UNFINISHED])))),
      ),
    );
}

async function workFor(tx: Tx, teamId: string, itemId: string) {
  const [found] = await tx
    .select({ item: items, batch: batches, product: products, rules: rulesetVersions.rules })
    .from(items)
    .innerJoin(batches, eq(batches.id, items.batchId))
    .innerJoin(rulesetVersions, itsRules)
    .innerJoin(products, eq(products.id, items.productId))
    .where(and(eq(items.teamId, teamId), eq(items.id, itemId)));
  return found;
}

const byModel = ({ copy, report, tokens }: Draft, writer: Writer): NewDraft => ({
  copy,
  report,
  author: "model",
  model: writer.model,
  tokensIn: tokens?.input ?? null,
  tokensOut: tokens?.output ?? null,
});

type NewDraft = Omit<typeof drafts.$inferInsert, "teamId" | "itemId" | "version">;

/** Adds the drafts and sets the status, unless somebody else has finished the item in the meantime. */
async function save(teamId: string, itemId: string, seen: number, written: NewDraft[]): Promise<"written" | "skipped"> {
  return withScope({ teamId }, async (tx) => {
    const [item] = await tx.select().from(items).where(and(eq(items.teamId, teamId), eq(items.id, itemId))).for("update");
    if (!item || item.status !== "generating" || item.latestVersion !== seen) return "skipped";
    await tx.insert(drafts).values(written.map((draft, index) => ({ ...draft, teamId, itemId, version: seen + index + 1 })));
    const last = written.at(-1)!;
    await tx
      .update(items)
      .set({ ...outcome(last.copy, last.report), latestVersion: seen + written.length, error: null, updatedAt: sql`now()` })
      .where(eq(items.id, itemId));
    await finishBatchIfDone(tx, item.batchId);
    return "written";
  });
}

/**
 * Takes an item for writing and pays for it, or finds out why not. A batch that is paused leaves its items where
 * they are; the first item that finds no credits left pauses the batch.
 */
async function claim(tx: Tx, teamId: string, itemId: string) {
  const [item] = await tx.select().from(items).where(and(eq(items.teamId, teamId), eq(items.id, itemId))).for("update");
  if (!item || item.latestVersion > 0 || !(UNFINISHED as readonly string[]).includes(item.status)) return undefined;
  const work = await workFor(tx, teamId, itemId);
  if (!work) return undefined;
  const set = (status: "queued" | "generating") => tx.update(items).set({ status, updatedAt: sql`now()` }).where(eq(items.id, itemId));
  if (work.batch.status !== "running") {
    await set("queued");
    return undefined;
  }
  // Checking the shop's own copy asks no model, so it costs nothing.
  if (work.batch.kind === "write" && (await charge(tx, teamId, itemId)) === "empty") {
    await set("queued");
    await tx.update(batches).set({ status: "paused", pauseReason: "credits" }).where(and(eq(batches.id, item.batchId), eq(batches.status, "running")));
    return undefined;
  }
  await set("generating");
  return work;
}

export async function writeItem(job: WriteCopyJob, writer: Writer, reader?: SecondReader): Promise<"written" | "skipped"> {
  if (job.rewrite) return rewritePart(job, job.rewrite, writer, reader);
  const { teamId, itemId } = job;
  const work = await withScope({ teamId }, (tx) => claim(tx, teamId, itemId));
  if (!work) return "skipped";
  const rules = rulesFor(work.rules);
  const facts = factsOf(work.product);

  if (work.batch.kind === "check") {
    const { currentCopy } = work.product;
    if (!currentCopy) {
      await giveUp(job, "The shop’s file no longer has copy for this product.");
      return "skipped";
    }
    const copy = cleanCopy(currentCopy);
    return save(teamId, itemId, 0, [{ copy, report: checkCopy(copy, facts, rules.channel, rules.voice), author: "file" }]);
  }
  // No transaction is open while the model works.
  const written = await produce(writer, { facts, ...rules, reader });
  return save(teamId, itemId, 0, written.map((draft) => byModel(draft, writer)));
}

async function lastDraft(tx: Tx, teamId: string, itemId: string, version: number) {
  const [draft] = await tx.select().from(drafts).where(and(eq(drafts.teamId, teamId), eq(drafts.itemId, itemId), eq(drafts.version, version)));
  return draft;
}

async function rewritePart({ teamId, itemId }: WriteCopyJob, { path, version }: NonNullable<WriteCopyJob["rewrite"]>, writer: Writer, reader?: SecondReader) {
  const work = await withScope({ teamId }, async (tx) => {
    const found = await workFor(tx, teamId, itemId);
    if (!found || found.item.status !== "generating" || found.item.latestVersion !== version) return undefined;
    const draft = await lastDraft(tx, teamId, itemId, version);
    const people = (await objectionsTo(tx, teamId, [itemId])).get(itemId);
    return draft && { ...found, copy: draft.copy, report: hold(draft, found.product, rulesFor(found.rules), people) };
  });
  if (!work) return "skipped";
  const rules: Rules = rulesFor(work.rules);
  const result = await produceRewrite(writer, { facts: factsOf(work.product), ...rules, reader }, work, path);
  if (!result) {
    await giveUp({ teamId, itemId }, "No other wording was found for this part. Edit it by hand, or remove it.");
    return "skipped";
  }
  return save(teamId, itemId, version, [byModel(result, writer)]);
}

/** The last retry failed. A new item is marked as failed and its credit given back; one that already had copy goes back to where it was. */
export async function giveUp({ teamId, itemId }: WriteCopyJob, reason: string): Promise<void> {
  await withScope({ teamId }, async (tx) => {
    const [item] = await tx.select().from(items).where(and(eq(items.teamId, teamId), eq(items.id, itemId))).for("update");
    if (!item || !(UNFINISHED as readonly string[]).includes(item.status)) return;
    let next: { status: "failed" | "ready" | "flagged" | "rejected"; findings: string[] } = { status: "failed", findings: [] };
    if (item.latestVersion === 0) await giveBack(tx, teamId, itemId);
    else {
      const work = await workFor(tx, teamId, itemId);
      const draft = await lastDraft(tx, teamId, itemId, item.latestVersion);
      const people = (await objectionsTo(tx, teamId, [itemId])).get(itemId);
      next = outcome(draft!.copy, hold(draft!, work!.product, rulesFor(work!.rules), people));
      // A rewrite can also be asked for copy that was turned down. If nothing came of it, it is still turned down:
      // what an item was before is kept nowhere but in the decisions, and the last one about this draft says so.
      const [last] = await tx
        .select({ action: decisions.action })
        .from(decisions)
        .where(and(eq(decisions.teamId, teamId), eq(decisions.itemId, itemId), eq(decisions.draftId, draft!.id)))
        .orderBy(desc(decisions.createdAt))
        .limit(1);
      if (last?.action === "rejected") next = { ...next, status: "rejected" };
    }
    await tx.update(items).set({ ...next, error: reason, updatedAt: sql`now()` }).where(eq(items.id, itemId));
    await finishBatchIfDone(tx, item.batchId);
  });
}

/** After an import: hold open and approved copy of those products against the new data. */
export async function recheckImport({ teamId, importId, userId }: RecheckJob): Promise<void> {
  await withScope({ teamId, userId }, async (tx) => {
    const result = await recheck(tx, teamId, userId, eq(products.importId, importId));
    if (result.changed > 0) await tx.insert(auditEvents).values({ teamId, actorId: null, action: "copy.rechecked", target: importId, detail: result });
  });
}
