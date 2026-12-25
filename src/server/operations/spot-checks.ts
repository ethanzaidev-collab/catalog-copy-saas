import "server-only";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, notExists, sql } from "drizzle-orm";
import { z } from "zod";
import { cleanText } from "@/core/gate/text";
import { upperBound } from "@/core/sampling";
import { segmentsOf } from "@/core/types";
import type { Tx } from "../db";
import { factsOf, hold, itsRules, rulesFor } from "../checking";
import { OperationError } from "../errors";
import { batches, decisions, drafts, items, people, products, rulesetVersions, spotChecks } from "../schema";
import { EVERYONE, gone, line, teamOperation, uuid } from "./core";

/** Copy that passed by itself: nobody had to accept a mark on it, and its wording has not been drawn before. */
const passed = (tx: Tx, teamId: string, batchId: string) =>
  and(
    eq(items.teamId, teamId),
    eq(items.batchId, batchId),
    inArray(items.status, ["ready", "approved"]),
    sql`(${drafts.report} ->> 'clean')::boolean`,
    notExists(tx.select({ one: sql`1` }).from(spotChecks).where(eq(spotChecks.draftId, drafts.id))),
  );
const latestDraft = and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion));

export const getSpotChecks = teamOperation({
  name: "spotChecks.get",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid }),
  run: async ({ tx, team }, { batchId }) => {
    const [batch] = await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId)));
    if (!batch) throw gone();
    const mine = and(eq(spotChecks.teamId, team.id), eq(spotChecks.batchId, batchId));
    const [tally] = await tx
      .select({ drawn: count(), read: count(spotChecks.result), missed: count(sql`case when ${spotChecks.result} = 'missed' then 1 end`) })
      .from(spotChecks)
      .where(mine);
    const [left] = await tx.select({ value: count() }).from(items).innerJoin(drafts, latestDraft).where(passed(tx, team.id, batchId));
    const [next] = await tx
      .select({ id: spotChecks.id, itemId: spotChecks.itemId, product: products, draft: drafts, rules: rulesetVersions.rules })
      .from(spotChecks)
      .innerJoin(batches, eq(batches.id, spotChecks.batchId))
      .innerJoin(rulesetVersions, itsRules)
      .innerJoin(items, eq(items.id, spotChecks.itemId))
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(drafts, eq(drafts.id, spotChecks.draftId))
      .where(and(mine, isNull(spotChecks.result)))
      .orderBy(asc(spotChecks.drawnAt), asc(spotChecks.id))
      .limit(1);
    const misses = await tx
      .select({ id: spotChecks.id, itemId: spotChecks.itemId, name: products.name, sentence: spotChecks.sentence, reason: spotChecks.reason, by: people.name })
      .from(spotChecks)
      .innerJoin(items, eq(items.id, spotChecks.itemId))
      .innerJoin(products, eq(products.id, items.productId))
      .leftJoin(people, eq(people.id, spotChecks.checkedBy))
      .where(and(mine, eq(spotChecks.result, "missed"), isNotNull(spotChecks.checkedAt)))
      .orderBy(desc(spotChecks.checkedAt));
    const { drawn, read, missed } = tally!;
    return {
      drawn,
      read,
      missed,
      left: left!.value,
      /** The highest share that is still plausible after this many, or null when nothing was read. */
      plausible: read > 0 ? upperBound(missed, read) : null,
      next: next ? { id: next.id, itemId: next.itemId, facts: factsOf(next.product), copy: next.draft.copy, report: hold(next.draft, next.product, rulesFor(next.rules)) } : null,
      misses,
    };
  },
});

export const drawSpotChecks = teamOperation({
  name: "spotChecks.draw",
  roles: EVERYONE,
  input: z.strictObject({ batchId: uuid, count: z.int().min(1).max(200, "Draw at most 200 at a time.") }),
  run: async ({ tx, team, userId, audit }, { batchId, count: wanted }) => {
    // Locked, so that two people who draw at once do not draw the same copy.
    const [batch] = await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.teamId, team.id), eq(batches.id, batchId))).for("update");
    if (!batch) throw gone();
    const chosen = await tx
      .select({ itemId: items.id, draftId: drafts.id })
      .from(items)
      .innerJoin(drafts, latestDraft)
      .where(passed(tx, team.id, batchId))
      .orderBy(sql`random()`)
      .limit(wanted);
    if (chosen.length === 0) throw new OperationError("invalid", "There is no more copy in this batch that passed the check and was not read yet.");
    await tx.insert(spotChecks).values(chosen.map((row) => ({ ...row, teamId: team.id, batchId, drawnBy: userId })));
    await audit("spot.drawn", batchId, { count: chosen.length });
    return { drawn: chosen.length };
  },
});

export const answerSpotCheck = teamOperation({
  name: "spotChecks.answer",
  roles: EVERYONE,
  input: z.discriminatedUnion("result", [
    z.strictObject({ checkId: uuid, result: z.literal("fine") }),
    z.strictObject({ checkId: uuid, result: z.literal("missed"), sentence: z.string().transform(cleanText), reason: line("what is wrong with it", 200) }),
  ]),
  run: async ({ tx, team, userId, audit }, input) => {
    const [found] = await tx.select().from(spotChecks).where(and(eq(spotChecks.teamId, team.id), eq(spotChecks.id, input.checkId))).for("update");
    if (!found) throw gone();
    if (found.result) throw new OperationError("conflict", "Somebody has already read this one.");
    const [draft] = await tx.select().from(drafts).where(and(eq(drafts.teamId, team.id), eq(drafts.id, found.draftId)));
    const done = { checkedBy: userId, checkedAt: new Date() };
    if (input.result === "fine") {
      await tx.update(spotChecks).set({ ...done, result: "fine" }).where(eq(spotChecks.id, found.id));
      return { reopened: false };
    }
    if (!segmentsOf(draft!.copy).some(({ segment }) => segment.text === input.sentence)) throw new OperationError("invalid", "Choose the sentence that is wrong.");
    await tx.update(spotChecks).set({ ...done, result: "missed", sentence: input.sentence, reason: input.reason }).where(eq(spotChecks.id, found.id));

    // Back to review, if this wording is still the current one.
    const [item] = await tx
      .update(items)
      .set({ status: "flagged", findings: [input.sentence], updatedAt: sql`now()` })
      .where(and(eq(items.teamId, team.id), eq(items.id, found.itemId), eq(items.latestVersion, draft!.version), inArray(items.status, ["ready", "approved"])))
      .returning({ id: items.id });
    if (item) {
      await tx.insert(decisions).values({ teamId: team.id, itemId: found.itemId, draftId: found.draftId, action: "reopened", userId, note: `Spot check: ${input.reason}` });
    }
    await audit("spot.missed", found.itemId, { sentence: input.sentence, reason: input.reason });
    return { reopened: Boolean(item) };
  },
});
