import "server-only";
import { and, asc, count, desc, eq, exists, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { findChannel } from "@/core/channels";
import { feedProblem, googleFeed } from "@/core/csv/feed";
import { toCsv } from "@/core/csv/write";
import { aiWritten } from "@/core/origin";
import { readiness } from "@/core/readiness";
import { descriptionText } from "@/core/types";
import { enqueueQueued } from "../billing";
import { factsOf, itsRules, rulesFor } from "../checking";
import { usageOf } from "../credits";
import type { Tx } from "../db";
import { OperationError } from "../errors";
import { limitWithin } from "../limits";
import { enqueueDeliveries, enqueueWriting } from "../queue";
import { batches, deliveries, drafts, items, products, rulesets, rulesetVersions, type ItemStatus } from "../schema";
import { finishBatchIfDone } from "../writing";
import { EDITOR, EVERYONE, gone, teamOperation, uuid, type TeamContext } from "./core";
import { currentRules } from "./rulesets";

export const createBatch = teamOperation({
  name: "batches.create",
  roles: EDITOR,
  input: z.strictObject({
    /** Write new copy, or put the copy the shop already has through the check. */
    kind: z.enum(["write", "check"]),
    rulesetId: uuid,
    /** Only the products of this import; null for the whole catalog. */
    importId: uuid.nullable(),
    /** Leave out products that miss something the rule set needs. */
    readyOnly: z.boolean().default(false),
  }),
  run: async ({ tx, team, userId, audit }, input) => {
    await limitWithin(tx, "batch", team.id, 30, 3600, "This team has started 30 batches in the last hour. Wait a while before you start another.");
    const set = await currentRules(tx, team.id, input.rulesetId);
    const { channel } = rulesFor(set.rules);
    const found = await tx
      .select()
      .from(products)
      .where(
        and(
          eq(products.teamId, team.id),
          input.importId ? eq(products.importId, input.importId) : undefined,
          input.kind === "check" ? isNotNull(products.currentCopy) : undefined,
        ),
      )
      .orderBy(asc(products.sku));
    if (found.length === 0) {
      throw new OperationError(
        "invalid",
        input.kind === "check"
          ? "None of these products has copy to check. Import a file with a column for the current title or description."
          : "There are no products to write for. Import a file first.",
      );
    }
    const chosen = input.readyOnly ? found.filter((product) => readiness(factsOf(product), channel).missing.length === 0) : found;
    if (chosen.length === 0) throw new OperationError("invalid", "Every one of these products misses something this rule set needs.");

    const [batch] = await tx
      .insert(batches)
      .values({ teamId: team.id, kind: input.kind, rulesetId: set.id, rulesetVersion: set.version, total: chosen.length, createdBy: userId })
      .returning({ id: batches.id });
    const jobs: { teamId: string; itemId: string }[] = [];
    for (let start = 0; start < chosen.length; start += 500) {
      const added = await tx
        .insert(items)
        .values(
          chosen.slice(start, start + 500).map((product, offset) => ({
            teamId: team.id,
            batchId: batch!.id,
            productId: product.id,
            position: start + offset + 1,
          })),
        )
        .returning({ itemId: items.id });
      jobs.push(...added.map(({ itemId }) => ({ teamId: team.id, itemId })));
    }
    await enqueueWriting(tx, jobs);
    await audit("batch.started", batch!.id, { kind: input.kind, rules: set.name, version: set.version, products: chosen.length, leftOut: found.length - chosen.length });
    return { id: batch!.id };
  },
});

const channelName = (id: string) => findChannel(id)?.name ?? id;
const its = eq(rulesets.id, batches.rulesetId);
const columns = { batch: batches, rulesetName: rulesets.name, rules: rulesetVersions.rules };

function summary({ batch, rulesetName, rules }: { batch: typeof batches.$inferSelect; rulesetName: string; rules: typeof rulesetVersions.$inferSelect["rules"] }) {
  const { id, kind, status, pauseReason, total, createdAt, rulesetVersion } = batch;
  return { id, kind, status, pauseReason, total, createdAt, channel: channelName(rules.channel), rules: { name: rulesetName, version: rulesetVersion } };
}

export const listBatches = teamOperation({
  name: "batches.list",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team }) => {
    const found = await tx
      .select(columns)
      .from(batches)
      .innerJoin(rulesets, its)
      .innerJoin(rulesetVersions, itsRules)
      .where(eq(batches.teamId, team.id))
      .orderBy(desc(batches.createdAt))
      .limit(50);
    const counts = await countByStatus(tx, team.id, found.map((row) => row.batch.id));
    return found.map((row) => ({ ...summary(row), counts: counts.get(row.batch.id) ?? emptyCounts() }));
  },
});

export type Counts = Record<ItemStatus, number>;
const emptyCounts = (): Counts => ({ queued: 0, generating: 0, ready: 0, flagged: 0, approved: 0, rejected: 0, failed: 0 });

async function countByStatus(tx: TeamContext["tx"], teamId: string, ids: string[]): Promise<Map<string, Counts>> {
  const result = new Map<string, Counts>();
  if (ids.length === 0) return result;
  const rows = await tx
    .select({ batchId: items.batchId, status: items.status, value: count() })
    .from(items)
    .where(and(eq(items.teamId, teamId), inArray(items.batchId, ids)))
    .groupBy(items.batchId, items.status);
  for (const row of rows) {
    const counts = result.get(row.batchId) ?? emptyCounts();
    counts[row.status] = row.value;
    result.set(row.batchId, counts);
  }
  return result;
}

async function one({ tx, team }: TeamContext, batchId: string) {
  const [found] = await tx
    .select(columns)
    .from(batches)
    .innerJoin(rulesets, its)
    .innerJoin(rulesetVersions, itsRules)
    .where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
  if (!found) throw gone();
  return found;
}

export const getBatch = teamOperation({
  name: "batches.get",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const found = await one(context, batchId);
    const { tx, team } = context;
    const sent = await tx.select({ state: deliveries.state, value: count() }).from(deliveries).where(and(eq(deliveries.teamId, team.id), eq(deliveries.batchId, batchId))).groupBy(deliveries.state);
    const delivered = { waiting: 0, sent: 0, failed: 0, ...Object.fromEntries(sent.map((row) => [row.state, row.value])) };
    const { approveTogether } = team;
    return { ...summary(found), approveTogether, delivered, creditsLeft: (await usageOf(tx, team.id)).left, counts: (await countByStatus(context.tx, context.team.id, [batchId])).get(batchId) ?? emptyCounts() };
  },
});

export const exportBatch = teamOperation({
  name: "batches.export",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid, format: z.enum(["csv", "google"]).default("csv") }),
  run: async (context, { batchId, format }) => {
    const { tx, team, audit } = context;
    const { channel } = rulesFor((await one(context, batchId)).rules);
    const byModel = tx.select({ one: sql`1` }).from(drafts).where(and(eq(drafts.itemId, items.id), eq(drafts.author, "model")));
    const rows = await tx
      .select({ sku: products.sku, before: products.currentCopy, copy: drafts.copy, modelWrote: sql<boolean>`${exists(byModel)}` })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(and(eq(items.teamId, team.id), eq(items.batchId, batchId), eq(items.status, "approved")))
      .orderBy(asc(items.position));
    if (rows.length === 0) throw new OperationError("invalid", "Nothing is approved yet. Approve some copy first, then export.");
    await audit("batch.exported", batchId, { products: rows.length, format });

    const filename = `factseam-${channel.id}-${batchId.slice(0, 8)}`;
    const origin = (row: (typeof rows)[number]) => aiWritten(row.copy, row.modelWrote, row.before);
    if (format === "google") {
      const feed = rows.map((row) => ({ id: row.sku, title: row.copy.title.text, description: descriptionText(row.copy), ai: origin(row) }));
      const problem = feed.map(feedProblem).find(Boolean);
      if (problem) throw new OperationError("invalid", problem);
      return { filename: `${filename}-google.tsv`, type: "text/tab-separated-values", text: googleFeed(feed) };
    }
    const bullets = Array.from({ length: channel.bullets.max }, (_, index) => index);
    const text = toCsv([
      ["SKU", "Channel", "Title", ...bullets.map((index) => `Bullet ${index + 1}`), "Description", "Written by AI"],
      ...rows.map((row) => [
        row.sku,
        channel.name,
        row.copy.title.text,
        ...bullets.map((index) => row.copy.bullets[index]?.text ?? ""),
        descriptionText(row.copy),
        Object.entries(origin(row)).filter(([, ai]) => ai).map(([part]) => part).join(", ") || "no",
      ]),
    ]);
    return { filename: `${filename}.csv`, type: "text/csv", text };
  },
});

async function locked({ tx, team }: TeamContext, batchId: string) {
  const [found] = await tx.select().from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId))).for("update");
  if (!found) throw gone();
  return found;
}

export const pauseBatch = teamOperation({
  name: "batches.pause",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const { status } = await locked(context, batchId);
    if (status !== "running") throw new OperationError("conflict", "This batch is not running.");
    await context.tx.update(batches).set({ status: "paused", pauseReason: "person" }).where(eq(batches.id, batchId));
    await context.audit("batch.paused", batchId);
    return { status: "paused" as const };
  },
});

export const resumeBatch = teamOperation({
  name: "batches.resume",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const { tx, team } = context;
    const { status, kind } = await locked(context, batchId);
    if (status !== "paused") throw new OperationError("conflict", "This batch is not paused.");
    if (kind === "write" && (await usageOf(tx, team.id)).left <= 0) throw new OperationError("invalid", "This month’s credits are used up. The batch goes on by itself when there are new ones.");
    await tx.update(batches).set({ status: "running", pauseReason: null }).where(eq(batches.id, batchId));
    await enqueueQueued(tx, team.id, batchId);
    await finishBatchIfDone(tx, batchId);
    await context.audit("batch.resumed", batchId);
    return { status: "running" as const };
  },
});

/** Puts everything that failed back in line. Failing gave the credits back, so writing again costs them again. */
export async function writeFailedAgain(tx: Tx, teamId: string, batchId: string): Promise<number> {
  const again = await tx
    .update(items)
    .set({ status: "queued", error: null, updatedAt: sql`now()` })
    .where(and(eq(items.teamId, teamId), eq(items.batchId, batchId), eq(items.status, "failed")))
    .returning({ itemId: items.id });
  if (again.length === 0) return 0;
  await tx.update(batches).set({ status: "running", finishedAt: null }).where(and(eq(batches.teamId, teamId), eq(batches.id, batchId), ne(batches.status, "paused")));
  await enqueueWriting(tx, again.map(({ itemId }) => ({ teamId, itemId })));
  return again.length;
}

export const retryBatch = teamOperation({
  name: "batches.retry",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    await locked(context, batchId);
    const again = await writeFailedAgain(context.tx, context.team.id, batchId);
    if (again === 0) throw new OperationError("invalid", "Nothing in this batch has failed.");
    await context.audit("batch.retried", batchId, { products: again });
    return { again };
  },
});

/** Sends approved copy to the shop. What has arrived there already is not sent twice. */
export const deliverBatch = teamOperation({
  name: "batches.deliver",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const { tx, team, userId } = context;
    await locked(context, batchId);
    const approved = await tx
      .select({ itemId: items.id, draftId: drafts.id })
      .from(items)
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(and(eq(items.teamId, team.id), eq(items.batchId, batchId), eq(items.status, "approved")));
    if (approved.length === 0) throw new OperationError("invalid", "Nothing is approved yet. Approve some copy first.");
    const jobs: { teamId: string; draftId: string }[] = [];
    for (let start = 0; start < approved.length; start += 500) {
      const added = await tx
        .insert(deliveries)
        .values(approved.slice(start, start + 500).map((row) => ({ ...row, teamId: team.id, batchId, createdBy: userId })))
        .onConflictDoUpdate({ target: deliveries.draftId, set: { state: "waiting", error: null, updatedAt: sql`now()` }, setWhere: eq(deliveries.state, "failed") })
        .returning({ draftId: deliveries.draftId });
      jobs.push(...added.map(({ draftId }) => ({ teamId: team.id, draftId })));
    }
    if (jobs.length === 0) throw new OperationError("invalid", "All approved copy of this batch is in the shop already.");
    await enqueueDeliveries(tx, jobs);
    await context.audit("batch.delivered", batchId, { products: jobs.length });
    return { sending: jobs.length };
  },
});
