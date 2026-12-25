import "server-only";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { findChannel } from "@/core/channels";
import { checkCopy, cleanCopy } from "@/core/gate/check";
import type { Copy, ProductFacts, Report } from "@/core/types";
import { OperationError } from "../errors";
import { batches, decisions, drafts, items, people, products, type ItemStatus } from "../schema";
import { EVERYONE, gone, teamOperation, uuid, type TeamContext } from "./core";

const FILTERS = ["all", "flagged", "ready", "approved", "rejected", "failed"] as const;

export const listItems = teamOperation({
  name: "items.list",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid, status: z.enum(FILTERS).default("all") }),
  run: async ({ tx, team }, { batchId, status }) =>
    tx
      .select({ id: items.id, position: items.position, status: items.status, sku: products.sku, name: products.name })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .where(and(eq(items.teamId, team.id), eq(items.batchId, batchId), status === "all" ? undefined : eq(items.status, status)))
      .orderBy(asc(items.position))
      .limit(5000),
});

interface Loaded {
  item: typeof items.$inferSelect;
  batch: typeof batches.$inferSelect;
  facts: ProductFacts;
}

async function load({ tx, team }: TeamContext, itemId: string, lock = false): Promise<Loaded> {
  const mine = and(eq(items.teamId, team.id), eq(items.id, itemId));
  // Locked by itself: PostgreSQL wants a bare table name after "for update of", and Drizzle writes "app"."items".
  if (lock) await tx.select({ id: items.id }).from(items).where(mine).for("update");
  const [found] = await tx
    .select({ item: items, batch: batches, product: products })
    .from(items)
    .innerJoin(batches, eq(batches.id, items.batchId))
    .innerJoin(products, eq(products.id, items.productId))
    .where(mine);
  if (!found) throw gone();
  const { sku, name, category, fields } = found.product;
  return { item: found.item, batch: found.batch, facts: { sku, name, category, fields } };
}

function check(copy: Copy, { batch, facts }: Loaded): Report {
  const channel = findChannel(batch.channel);
  if (!channel) throw new OperationError("conflict", "The channel of this batch is no longer configured.");
  return checkCopy(copy, facts, channel, batch.voice);
}

export const getItem = teamOperation({
  name: "items.get",
  roles: EVERYONE,
  input: z.strictObject({ itemId: uuid }),
  run: async (context, { itemId }) => {
    const { tx, team } = context;
    const { item, batch, facts } = await load(context, itemId);
    const [draft] = await tx.select().from(drafts).where(and(eq(drafts.teamId, team.id), eq(drafts.itemId, itemId), eq(drafts.version, item.latestVersion)));
    const history = await tx
      .select({ id: decisions.id, action: decisions.action, note: decisions.note, at: decisions.createdAt, by: people.name })
      .from(decisions)
      .leftJoin(people, eq(people.id, decisions.userId))
      .where(and(eq(decisions.teamId, team.id), eq(decisions.itemId, itemId)))
      .orderBy(desc(decisions.createdAt));
    const neighbour = async (direction: "next" | "previous") => {
      const [found] = await tx
        .select({ id: items.id })
        .from(items)
        .where(
          and(
            eq(items.teamId, team.id),
            eq(items.batchId, item.batchId),
            direction === "next" ? gt(items.position, item.position) : lt(items.position, item.position),
          ),
        )
        .orderBy(direction === "next" ? asc(items.position) : desc(items.position))
        .limit(1);
      return found?.id ?? null;
    };
    const channel = findChannel(batch.channel);
    return {
      id: item.id,
      batchId: item.batchId,
      position: item.position,
      total: batch.total,
      status: item.status,
      error: item.error,
      facts,
      channel: channel ? { name: channel.name, title: channel.title, bullets: channel.bullets, description: channel.description } : null,
      draft: draft ? { version: draft.version, copy: draft.copy, report: draft.report, author: draft.author, model: draft.model } : null,
      history,
      next: await neighbour("next"),
      previous: await neighbour("previous"),
    };
  },
});

const version = z.int().min(1);
const note = z.string().max(500, "A note can have at most 500 characters.").transform((text) => text.trim());
const OPEN: ItemStatus[] = ["ready", "flagged", "rejected"];

async function latest(context: TeamContext, loaded: Loaded, seen: number) {
  if (loaded.item.latestVersion !== seen) {
    throw new OperationError("conflict", "Somebody changed this copy while you were reading it. Reload to see the current version.");
  }
  const [draft] = await context.tx
    .select()
    .from(drafts)
    .where(and(eq(drafts.teamId, context.team.id), eq(drafts.itemId, loaded.item.id), eq(drafts.version, seen)));
  if (!draft) throw gone();
  return draft;
}

export const approveItem = teamOperation({
  name: "items.approve",
  roles: EVERYONE,
  input: z.strictObject({ itemId: uuid, version, note: note.default("") }),
  run: async (context, input) => {
    const loaded = await load(context, input.itemId, true);
    const draft = await latest(context, loaded, input.version);
    if (!OPEN.includes(loaded.item.status)) throw new OperationError("conflict", "This copy is not waiting for a decision.");

    // Checked again here, against the product as it is now, not as it was when the copy was written.
    const report = check(draft.copy, loaded);
    if (report.limits.length > 0) {
      throw new OperationError("invalid", `${report.limits[0]!.message} Edit the copy first: channel limits cannot be overruled.`);
    }
    if (report.unsupported > 0 && input.note.length < 5) {
      throw new OperationError("invalid", "This copy says something the product data does not back. Fix it, or write down why it is true.");
    }
    await context.tx.update(items).set({ status: "approved", updatedAt: sql`now()` }).where(eq(items.id, loaded.item.id));
    await context.tx.insert(decisions).values({
      teamId: context.team.id,
      itemId: loaded.item.id,
      draftId: draft.id,
      action: "approved",
      userId: context.userId,
      note: input.note || null,
    });
    await context.audit("copy.approved", loaded.item.id, { sku: loaded.facts.sku, version: draft.version, overruled: report.unsupported });
    return { status: "approved" as const };
  },
});

export const approveReady = teamOperation({
  name: "items.approveReady",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const { tx, team, userId } = context;
    const [batch] = await tx.select().from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
    if (!batch) throw gone();
    const channel = findChannel(batch.channel);
    if (!channel) throw new OperationError("conflict", "The channel of this batch is no longer configured.");
    const ready = and(eq(items.teamId, team.id), eq(items.batchId, batchId), eq(items.status, "ready"));
    await tx.select({ id: items.id }).from(items).where(ready).orderBy(items.id).for("update");
    const waiting = await tx
      .select({ itemId: items.id, draftId: drafts.id, copy: drafts.copy, product: products })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(ready);

    // Same rule as for one: a draft whose product changed since is held back for a person.
    const approved: { itemId: string; draftId: string }[] = [];
    const held: string[] = [];
    for (const { itemId, draftId, copy, product } of waiting) {
      if (checkCopy(copy, product, channel, batch.voice).clean) approved.push({ itemId, draftId });
      else held.push(itemId);
    }
    const setStatus = async (ids: string[], status: ItemStatus) => {
      for (let start = 0; start < ids.length; start += 500) {
        const part = ids.slice(start, start + 500);
        await tx.update(items).set({ status, updatedAt: sql`now()` }).where(and(eq(items.teamId, team.id), sql`${items.id} = any(${sql.param(part)}::uuid[])`));
      }
    };
    await setStatus(approved.map((row) => row.itemId), "approved");
    await setStatus(held, "flagged");
    for (let start = 0; start < approved.length; start += 500) {
      await tx.insert(decisions).values(
        approved.slice(start, start + 500).map((row) => ({ teamId: team.id, ...row, action: "approved" as const, userId, note: "Approved together with all copy that passed every check" })),
      );
    }
    await context.audit("copy.approvedTogether", batchId, { approved: approved.length, held: held.length });
    return { approved: approved.length, held: held.length };
  },
});

const segment = z.strictObject({
  text: z.string().max(5000, "This text is too long."),
  sources: z.array(z.string().max(20)).max(100).default([]),
});

export const editItem = teamOperation({
  name: "items.edit",
  roles: EVERYONE,
  input: z.strictObject({
    itemId: uuid,
    version,
    copy: z.strictObject({ title: segment, bullets: z.array(segment).max(20), description: z.array(segment).max(60) }),
  }),
  run: async (context, input) => {
    const loaded = await load(context, input.itemId, true);
    await latest(context, loaded, input.version);
    if (!OPEN.includes(loaded.item.status) && loaded.item.status !== "approved") {
      throw new OperationError("conflict", "This copy is still being written. Wait until it is finished.");
    }
    const copy = cleanCopy(input.copy);
    const report = check(copy, loaded);
    const status: ItemStatus = report.clean ? "ready" : "flagged";
    const next = loaded.item.latestVersion + 1;
    const [draft] = await context.tx
      .insert(drafts)
      .values({ teamId: context.team.id, itemId: loaded.item.id, version: next, copy, report, author: "person", createdBy: context.userId })
      .returning({ id: drafts.id });
    await context.tx.update(items).set({ status, latestVersion: next, updatedAt: sql`now()` }).where(eq(items.id, loaded.item.id));
    await context.tx.insert(decisions).values({
      teamId: context.team.id,
      itemId: loaded.item.id,
      draftId: draft!.id,
      action: "edited",
      userId: context.userId,
    });
    await context.audit("copy.edited", loaded.item.id, { sku: loaded.facts.sku, version: next, clean: report.clean });
    return { version: next, status };
  },
});

export const rejectItem = teamOperation({
  name: "items.reject",
  roles: EVERYONE,
  input: z.strictObject({ itemId: uuid, version, note: note.default("") }),
  run: async (context, input) => {
    const loaded = await load(context, input.itemId, true);
    const draft = await latest(context, loaded, input.version);
    if (!OPEN.includes(loaded.item.status) && loaded.item.status !== "approved") {
      throw new OperationError("conflict", "This copy is not waiting for a decision.");
    }
    await context.tx.update(items).set({ status: "rejected", updatedAt: sql`now()` }).where(eq(items.id, loaded.item.id));
    await context.tx.insert(decisions).values({
      teamId: context.team.id,
      itemId: loaded.item.id,
      draftId: draft.id,
      action: "rejected",
      userId: context.userId,
      note: input.note || null,
    });
    await context.audit("copy.rejected", loaded.item.id, { sku: loaded.facts.sku, version: draft.version });
    return { status: "rejected" as const };
  },
});
