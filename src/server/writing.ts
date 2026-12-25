/** What the worker does for one job. Safe to run twice: the second run finds the item already done and stops. */
import "server-only";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { findChannel } from "@/core/channels";
import { produce } from "@/core/writer/produce";
import type { Writer } from "@/core/writer/types";
import { withScope, type Tx } from "./db";
import type { WriteCopyJob } from "./queues";
import { batches, drafts, items, products } from "./schema";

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

export async function writeItem({ teamId, itemId }: WriteCopyJob, writer: Writer): Promise<"written" | "skipped"> {
  const work = await withScope({ teamId }, async (tx) => {
    const claimed = await tx
      .update(items)
      .set({ status: "generating", updatedAt: sql`now()` })
      .where(and(eq(items.teamId, teamId), eq(items.id, itemId), inArray(items.status, [...UNFINISHED])))
      .returning({ batchId: items.batchId, productId: items.productId });
    if (!claimed[0]) return undefined;
    const [batch] = await tx.select().from(batches).where(eq(batches.id, claimed[0].batchId));
    const [product] = await tx.select().from(products).where(eq(products.id, claimed[0].productId));
    return batch && product ? { batch, product } : undefined;
  });
  if (!work) return "skipped";

  const channel = findChannel(work.batch.channel);
  if (!channel) throw new Error(`unknown channel ${work.batch.channel}`);
  // No transaction is open while the model works.
  const written = await produce(writer, work.product, channel, work.batch.voice);

  return withScope({ teamId }, async (tx) => {
    const [item] = await tx.select().from(items).where(and(eq(items.teamId, teamId), eq(items.id, itemId))).for("update");
    if (!item || item.status !== "generating") return "skipped";
    await tx.insert(drafts).values(
      written.map(({ copy, report }, index) => ({
        teamId,
        itemId,
        version: item.latestVersion + index + 1,
        copy,
        report,
        author: "model" as const,
        model: writer.model,
      })),
    );
    await tx
      .update(items)
      .set({
        status: written.at(-1)!.report.clean ? "ready" : "flagged",
        latestVersion: item.latestVersion + written.length,
        error: null,
        updatedAt: sql`now()`,
      })
      .where(eq(items.id, itemId));
    await finishBatchIfDone(tx, item.batchId);
    return "written";
  });
}

/** The last retry failed. The item is marked, and the rest of the batch goes on. */
export async function giveUp({ teamId, itemId }: WriteCopyJob, reason: string): Promise<void> {
  await withScope({ teamId }, async (tx) => {
    const [item] = await tx
      .update(items)
      .set({ status: "failed", error: reason, updatedAt: sql`now()` })
      .where(and(eq(items.teamId, teamId), eq(items.id, itemId), inArray(items.status, [...UNFINISHED])))
      .returning({ batchId: items.batchId });
    if (item) await finishBatchIfDone(tx, item.batchId);
  });
}
