/** What the worker does for one job. Safe to run twice: the second run finds the item already done and stops. */
import "server-only";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { checkCopy, cleanCopy } from "@/core/gate/check";
import { produce, produceRewrite } from "@/core/writer/produce";
import type { SecondReader, Writer } from "@/core/writer/types";
import { factsOf, hold, itsRules, objectionsTo, outcome, recheck, rulesFor, type Rules } from "./checking";
import { withScope, type Tx } from "./db";
import type { RecheckJob, WriteCopyJob } from "./queues";
import { auditEvents, batches, drafts, items, products, rulesetVersions } from "./schema";

const UNFINISHED = ["queued", "generating"] as const;

/** Locks the batch row, so that two items finishing at once cannot each think the other is still open. */
async function finishBatchIfDone(tx: Tx, batchId: string): Promise<void> {
  await tx.select({ id: batches.id }).from(batches).where(eq(batches.id, batchId)).for("update");
  await tx
    .update(batches)
    .set({ status: "finished", finishedAt: sql`now()` })
    .where(
      and(
        eq(batches.id, batchId),
        eq(batches.status, "running"),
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

export async function writeItem(job: WriteCopyJob, writer: Writer, reader?: SecondReader): Promise<"written" | "skipped"> {
  if (job.rewrite) return rewritePart(job, job.rewrite, writer, reader);
  const { teamId, itemId } = job;
  const work = await withScope({ teamId }, async (tx) => {
    const claimed = await tx
      .update(items)
      .set({ status: "generating", updatedAt: sql`now()` })
      .where(and(eq(items.teamId, teamId), eq(items.id, itemId), eq(items.latestVersion, 0), inArray(items.status, [...UNFINISHED])))
      .returning({ id: items.id });
    return claimed[0] ? workFor(tx, teamId, itemId) : undefined;
  });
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
  return save(teamId, itemId, 0, written.map((draft) => ({ ...draft, author: "model", model: writer.model })));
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
  return save(teamId, itemId, version, [{ ...result, author: "model", model: writer.model }]);
}

/** The last retry failed. A new item is marked as failed; one that already had copy goes back to the copy it had. */
export async function giveUp({ teamId, itemId }: WriteCopyJob, reason: string): Promise<void> {
  await withScope({ teamId }, async (tx) => {
    const [item] = await tx.select().from(items).where(and(eq(items.teamId, teamId), eq(items.id, itemId))).for("update");
    if (!item || !(UNFINISHED as readonly string[]).includes(item.status)) return;
    let next: { status: "failed" | "ready" | "flagged"; findings: string[] } = { status: "failed", findings: [] };
    if (item.latestVersion > 0) {
      const work = await workFor(tx, teamId, itemId);
      const draft = await lastDraft(tx, teamId, itemId, item.latestVersion);
      const people = (await objectionsTo(tx, teamId, [itemId])).get(itemId);
      next = outcome(draft!.copy, hold(draft!, work!.product, rulesFor(work!.rules), people));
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
