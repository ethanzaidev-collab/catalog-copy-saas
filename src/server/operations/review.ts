import "server-only";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { checkCopy, cleanCopy } from "@/core/gate/check";
import { COPY_LIMITS } from "@/core/csv/current";
import { segmentsOf, type Copy, type Report } from "@/core/types";
import { breathe, factsOf, hold, itsRules, objectionsTo, outcome, rulesFor, type Rules } from "../checking";
import { OperationError } from "../errors";
import { limitWithin } from "../limits";
import { enqueueWriting } from "../queue";
import { batches, decisions, drafts, items, people, products, rulesets, rulesetVersions, type ItemStatus } from "../schema";
import { EDITOR, EVERYONE, gone, teamOperation, uuid, type TeamContext } from "./core";

const FILTERS = ["all", "flagged", "ready", "approved", "rejected", "failed", "queued"] as const;

export const listItems = teamOperation({
  name: "items.list",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid, status: z.enum(FILTERS).default("all") }),
  run: async ({ tx, team }, { batchId, status }) =>
    tx
      .select({
        id: items.id,
        position: items.position,
        status: items.status,
        findings: items.findings,
        sku: products.sku,
        name: products.name,
        title: sql<string | null>`${drafts.copy} -> 'title' ->> 'text'`,
      })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .leftJoin(drafts, and(eq(drafts.teamId, items.teamId), eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(and(eq(items.teamId, team.id), eq(items.batchId, batchId), status === "all" ? undefined : eq(items.status, status)))
      .orderBy(asc(items.position))
      .limit(5000),
});

interface Loaded {
  item: typeof items.$inferSelect;
  batch: typeof batches.$inferSelect;
  product: typeof products.$inferSelect;
  rules: Rules;
  rulesName: string;
}
type Draft = typeof drafts.$inferSelect;

async function load({ tx, team }: TeamContext, itemId: string, lock = false): Promise<Loaded> {
  const mine = and(eq(items.teamId, team.id), eq(items.id, itemId));
  // Locked by itself: PostgreSQL wants a bare table name after "for update of", and Drizzle writes "app"."items".
  if (lock) await tx.select({ id: items.id }).from(items).where(mine).for("update");
  const [found] = await tx
    .select({ item: items, batch: batches, product: products, rules: rulesetVersions.rules, rulesName: rulesets.name })
    .from(items)
    .innerJoin(batches, eq(batches.id, items.batchId))
    .innerJoin(rulesetVersions, itsRules)
    .innerJoin(rulesets, eq(rulesets.id, batches.rulesetId))
    .innerJoin(products, eq(products.id, items.productId))
    .where(mine);
  if (!found) throw gone();
  return { ...found, rules: rulesFor(found.rules) };
}

/** Against the product as it is now, not as it was when the copy was written. */
async function check({ tx, team }: TeamContext, { item, product, rules }: Loaded, draft: Pick<Draft, "copy" | "report" | "createdAt">): Promise<Report> {
  return hold(draft, product, rules, (await objectionsTo(tx, team.id, [item.id])).get(item.id));
}

/**
 * The items whose last edit by a person was this person's own, in a team that wants a second pair of eyes.
 * A rewrite by a model does not count as that second pair, so asking for one does not clear the way.
 */
async function ownEdits({ tx, team, userId }: TeamContext, itemIds: string[]): Promise<Set<string>> {
  const own = new Set<string>();
  if (!team.secondPerson) return own;
  for (let start = 0; start < itemIds.length; start += 1000) {
    const last = await tx
      .selectDistinctOn([drafts.itemId], { itemId: drafts.itemId, by: drafts.createdBy })
      .from(drafts)
      .where(and(eq(drafts.teamId, team.id), eq(drafts.author, "person"), inArray(drafts.itemId, itemIds.slice(start, start + 1000))))
      .orderBy(drafts.itemId, desc(drafts.version));
    for (const { itemId, by } of last) if (by === userId) own.add(itemId);
  }
  return own;
}

export const getItem = teamOperation({
  name: "items.get",
  roles: EVERYONE,
  input: z.strictObject({ itemId: uuid }),
  run: async (context, { itemId }) => {
    const { tx, team, role } = context;
    const loaded = await load(context, itemId);
    const { item, batch, product, rules } = loaded;
    const versions = await tx
      .select({ draft: drafts, by: people.name })
      .from(drafts)
      .leftJoin(people, eq(people.id, drafts.createdBy))
      .where(and(eq(drafts.teamId, team.id), eq(drafts.itemId, itemId)))
      .orderBy(desc(drafts.version))
      .limit(50);
    const draft = versions.find((row) => row.draft.version === item.latestVersion)?.draft;
    const history = await tx
      .select({ id: decisions.id, action: decisions.action, note: decisions.note, at: decisions.createdAt, by: people.name })
      .from(decisions)
      .leftJoin(people, eq(people.id, decisions.userId))
      .where(and(eq(decisions.teamId, team.id), eq(decisions.itemId, itemId)))
      .orderBy(desc(decisions.createdAt));
    const names = new Map((await tx.select({ id: people.id, name: people.name }).from(people)).map((person) => [person.id, person.name]));

    const neighbour = async (direction: "next" | "previous", status?: ItemStatus) => {
      const [found] = await tx
        .select({ id: items.id })
        .from(items)
        .where(
          and(
            eq(items.teamId, team.id),
            eq(items.batchId, item.batchId),
            status ? eq(items.status, status) : undefined,
            direction === "next" ? gt(items.position, item.position) : lt(items.position, item.position),
          ),
        )
        .orderBy(direction === "next" ? asc(items.position) : desc(items.position))
        .limit(1);
      return found?.id ?? null;
    };
    const next = await neighbour("next");

    const facts = factsOf(product);
    const before = batch.kind === "write" ? product.currentCopy : item.latestVersion > 1 ? versions.find((row) => row.draft.version === 1)?.draft.copy : undefined;
    const { name, title, bullets, description } = rules.channel;
    return {
      id: item.id,
      productId: item.productId,
      batchId: item.batchId,
      kind: batch.kind,
      rulesName: loaded.rulesName,
      position: item.position,
      total: batch.total,
      status: item.status,
      error: item.error,
      facts,
      confirmed: product.confirmed
        .filter((fact) => facts.fields.some((field) => field.id === fact.id))
        .map(({ by, ...fact }) => ({ ...fact, by: names.get(by) ?? "a former member" })),
      channel: { name, title, bullets, description },
      draft: draft ? { version: draft.version, copy: draft.copy, report: await check(context, loaded, draft), author: draft.author, model: draft.model } : null,
      /** The copy the shop shows today, put through the same check. */
      before: before ? { copy: before, report: checkCopy(before, facts, rules.channel, rules.voice) } : null,
      versions: versions.map(({ draft: { version, author, model, createdAt, copy }, by }) => ({ version, author, model, by, at: createdAt, copy })),
      history,
      mayChangeData: EDITOR.includes(role),
      /** Set when this team wants a second person, and the reader is the last person who edited this. */
      needsSomebodyElse: (await ownEdits(context, [itemId])).has(itemId),
      next,
      previous: await neighbour("previous"),
      /** Where to go after a decision: the next one in the same state, or simply the next one. */
      onward: (await neighbour("next", item.status)) ?? next,
    };
  },
});

const version = z.int().min(1);
const note = z.string().max(500, "A note can have at most 500 characters.").transform((text) => text.trim());
const OPEN: ItemStatus[] = ["ready", "flagged", "rejected"];

async function latest(context: TeamContext, loaded: Loaded, seen: number): Promise<Draft> {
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
    if ((await ownEdits(context, [input.itemId])).size > 0) throw new OperationError("invalid", "You made the last edit. In this team somebody else has to approve it.");

    const report = await check(context, loaded, draft);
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
    await context.audit("copy.approved", loaded.item.id, { sku: loaded.product.sku, version: draft.version, overruled: report.unsupported, ...(input.note ? { note: input.note } : {}) });
    return { status: "approved" as const };
  },
});

export const approveReady = teamOperation({
  name: "items.approveReady",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid }),
  run: async (context, { batchId }) => {
    const { tx, team, userId } = context;
    const [found] = await tx
      .select({ rules: rulesetVersions.rules })
      .from(batches)
      .innerJoin(rulesetVersions, itsRules)
      .where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
    if (!found) throw gone();
    if (!team.approveTogether) throw new OperationError("invalid", "This team approves copy one by one. An owner can change that under Rules.");
    const rules = rulesFor(found.rules);
    const ready = and(eq(items.teamId, team.id), eq(items.batchId, batchId), eq(items.status, "ready"));
    await tx.select({ id: items.id }).from(items).where(ready).orderBy(items.id).for("update");
    const waiting = await tx
      .select({ itemId: items.id, draft: drafts, product: products })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .where(ready);
    const ids = waiting.map((row) => row.itemId);
    const objections = await objectionsTo(tx, team.id, ids);
    const mine = await ownEdits(context, ids);

    // Same rules as for one: a draft whose product changed since is held back, and nobody approves their own edit.
    const approved: { itemId: string; draftId: string }[] = [];
    let held = 0;
    let own = 0;
    for (const [index, { itemId, draft, product }] of waiting.entries()) {
      if (index % 25 === 24) await breathe();
      const report = hold(draft, product, rules, objections.get(itemId));
      if (!report.clean) {
        await tx.update(items).set({ ...outcome(draft.copy, report), updatedAt: sql`now()` }).where(and(eq(items.teamId, team.id), eq(items.id, itemId)));
        held++;
      } else if (mine.has(itemId)) own++;
      else approved.push({ itemId, draftId: draft.id });
    }
    for (let start = 0; start < approved.length; start += 500) {
      const part = approved.slice(start, start + 500);
      await tx
        .update(items)
        .set({ status: "approved", updatedAt: sql`now()` })
        .where(and(eq(items.teamId, team.id), sql`${items.id} = any(${sql.param(part.map((row) => row.itemId))}::uuid[])`));
      await tx
        .insert(decisions)
        .values(part.map((row) => ({ teamId: team.id, ...row, action: "approved" as const, userId, note: "Approved together with all copy that passed every check" })));
    }
    await context.audit("copy.approvedTogether", batchId, { approved: approved.length, held, own });
    return { approved: approved.length, held, own };
  },
});

const segment = z.strictObject({ text: z.string().max(5000, "This text is too long."), sources: z.array(z.string().max(20)).max(50).default([]) });

export const editItem = teamOperation({
  name: "items.edit",
  roles: EVERYONE,
  input: z.strictObject({
    itemId: uuid,
    version,
    copy: z.strictObject({ title: segment, bullets: z.array(segment).max(COPY_LIMITS.bullets), description: z.array(segment).max(COPY_LIMITS.sentences) }),
  }),
  run: async (context, input) => {
    const loaded = await load(context, input.itemId, true);
    const previous = await latest(context, loaded, input.version);
    if (!OPEN.includes(loaded.item.status) && loaded.item.status !== "approved") {
      throw new OperationError("conflict", "This copy is still being written. Wait until it is finished.");
    }
    const copy: Copy = cleanCopy(input.copy);
    const { product, item } = loaded;
    // The old report comes along for its objections: they stay with every sentence the edit left alone.
    const report = await check(context, loaded, { copy, report: previous.report, createdAt: new Date() });
    const found = outcome(copy, report);
    const next = item.latestVersion + 1;
    const [draft] = await context.tx
      .insert(drafts)
      .values({ teamId: context.team.id, itemId: item.id, version: next, copy, report, author: "person", createdBy: context.userId })
      .returning({ id: drafts.id });
    await context.tx.update(items).set({ ...found, latestVersion: next, error: null, updatedAt: sql`now()` }).where(eq(items.id, item.id));
    await context.tx.insert(decisions).values({ teamId: context.team.id, itemId: item.id, draftId: draft!.id, action: "edited", userId: context.userId });
    await context.audit("copy.edited", item.id, { sku: product.sku, version: next, clean: report.clean });
    return { version: next, status: found.status };
  },
});

/** One part is written again in the background; the rest stays as it is. */
export const rewriteItem = teamOperation({
  name: "items.rewrite",
  roles: EVERYONE,
  input: z.strictObject({ itemId: uuid, version, path: z.templateLiteral([z.enum(["bullets", "description"]), ".", z.int().min(0).max(99)]).or(z.literal("title")) }),
  run: async (context, { itemId, version: seen, path }) => {
    const { tx, team } = context;
    const loaded = await load(context, itemId, true);
    const draft = await latest(context, loaded, seen);
    if (!OPEN.includes(loaded.item.status)) throw new OperationError("conflict", "This copy is not waiting for a decision.");
    if (!segmentsOf(draft.copy).some((part) => part.path === path)) throw new OperationError("invalid", "This part of the copy does not exist any more.");
    // Rewriting is not charged, so it needs an end somewhere.
    await limitWithin(tx, "rewrite", team.id, 200, 3600, "This team has asked for 200 rewrites in the last hour. Edit by hand, or wait a while.");
    await tx.update(items).set({ status: "generating", error: null, updatedAt: sql`now()` }).where(eq(items.id, itemId));
    await enqueueWriting(tx, [{ teamId: team.id, itemId, rewrite: { path, version: seen } }]);
    await context.audit("copy.rewriteAsked", itemId, { sku: loaded.product.sku, version: seen, part: path });
    return { status: "generating" as const };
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
    await context.audit("copy.rejected", loaded.item.id, { sku: loaded.product.sku, version: draft.version, ...(input.note ? { note: input.note } : {}) });
    return { status: "rejected" as const };
  },
});
