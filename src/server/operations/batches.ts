import "server-only";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { CHANNELS, findChannel } from "@/core/channels";
import { toCsv } from "@/core/csv/write";
import { cleanText } from "@/core/gate/text";
import { descriptionText } from "@/core/types";
import { OperationError } from "../errors";
import { enqueueWriting } from "../queue";
import { batches, drafts, items, products, type ItemStatus } from "../schema";
import { EDITOR, EVERYONE, gone, teamOperation, uuid, type TeamContext } from "./core";

const voice = z.strictObject({
  tone: z.enum(["plain", "warm", "crisp"]),
  avoid: z
    .array(z.string().transform(cleanText).pipe(z.string().min(1).max(60, "A word to avoid can have at most 60 characters.")))
    .max(50, "List at most 50 words to avoid."),
  sample: z.string().max(2000, "The sample can have at most 2,000 characters.").transform(cleanText),
});

export const createBatch = teamOperation({
  name: "batches.create",
  roles: EDITOR,
  input: z.strictObject({
    channel: z.string().refine((id) => findChannel(id) !== undefined, "Choose a channel."),
    voice,
    /** Only the products of this import; null for the whole catalog. */
    importId: uuid.nullable(),
  }),
  run: async ({ tx, team, userId, audit }, input) => {
    const chosen = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.teamId, team.id), input.importId ? eq(products.importId, input.importId) : undefined))
      .orderBy(asc(products.sku));
    if (chosen.length === 0) throw new OperationError("invalid", "There are no products to write for. Import a file first.");

    const [batch] = await tx
      .insert(batches)
      .values({ teamId: team.id, channel: input.channel, voice: input.voice, total: chosen.length, createdBy: userId })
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
    await audit("batch.started", batch!.id, { channel: input.channel, products: chosen.length });
    return { id: batch!.id };
  },
});

export const listBatches = teamOperation({
  name: "batches.list",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team }) => {
    const found = await tx.select().from(batches).where(eq(batches.teamId, team.id)).orderBy(desc(batches.createdAt)).limit(50);
    const counts = await countByStatus(tx, team.id, found.map((batch) => batch.id));
    return found.map(({ id, channel, status, total, createdAt }) => ({
      id,
      channel: channelName(channel),
      status,
      total,
      createdAt,
      counts: counts.get(id) ?? emptyCounts(),
    }));
  },
});

const channelName = (id: string) => CHANNELS.find((channel) => channel.id === id)?.name ?? id;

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

export const getBatch = teamOperation({
  name: "batches.get",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid }),
  run: async ({ tx, team }, { batchId }) => {
    const [batch] = await tx.select().from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
    if (!batch) throw gone();
    const counts = (await countByStatus(tx, team.id, [batchId])).get(batchId) ?? emptyCounts();
    return { id: batch.id, channel: channelName(batch.channel), status: batch.status, total: batch.total, createdAt: batch.createdAt, counts };
  },
});

export const exportBatch = teamOperation({
  name: "batches.export",
  roles: EDITOR,
  input: z.strictObject({ batchId: uuid }),
  run: async ({ tx, team, audit }, { batchId }) => {
    const [batch] = await tx.select().from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
    if (!batch) throw gone();
    const channel = findChannel(batch.channel);
    if (!channel) throw new OperationError("conflict", "The channel of this batch is no longer configured.");
    const rows = await tx
      .select({ sku: products.sku, copy: drafts.copy })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(and(eq(items.teamId, team.id), eq(items.batchId, batchId), eq(items.status, "approved")))
      .orderBy(asc(items.position));
    if (rows.length === 0) throw new OperationError("invalid", "Nothing is approved yet. Approve some copy first, then export.");

    const bullets = Array.from({ length: channel.bullets.max }, (_, index) => index);
    const csv = toCsv([
      ["SKU", "Channel", "Title", ...bullets.map((index) => `Bullet ${index + 1}`), "Description"],
      ...rows.map(({ sku, copy }) => [
        sku,
        channel.name,
        copy.title.text,
        ...bullets.map((index) => copy.bullets[index]?.text ?? ""),
        descriptionText(copy),
      ]),
    ]);
    await audit("batch.exported", batchId, { products: rows.length });
    return { filename: `factseam-${channel.id}-${batchId.slice(0, 8)}.csv`, csv };
  },
});
