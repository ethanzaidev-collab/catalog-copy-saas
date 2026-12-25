/**
 * Credits: one for each product and channel copy is written for. Charged when a worker takes the item, given
 * back when the item fails for good. The rows in app.credits say which item was paid for and in which period;
 * app.usage_periods holds the running count, and the database refuses a count above the allowance.
 */
import "server-only";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { currentPeriod, planInForce, type Plan } from "@/core/plans";
import type { Tx } from "./db";
import { credits, subscriptions, usagePeriods } from "./schema";

type Subscription = typeof subscriptions.$inferSelect;

export interface Usage {
  plan: Plan;
  allowance: number;
  used: number;
  left: number;
  periodStart: Date;
  periodEnd: Date;
  subscription: Subscription | undefined;
}

export async function usageOf(tx: Tx, teamId: string, now = new Date()): Promise<Usage> {
  const [subscription] = await tx.select().from(subscriptions).where(eq(subscriptions.teamId, teamId));
  const plan = planInForce(subscription);
  const period = currentPeriod(subscription, now);
  const [row] = await tx.select().from(usagePeriods).where(and(eq(usagePeriods.teamId, teamId), eq(usagePeriods.periodStart, period.start)));
  const allowance = Math.max(row?.allowance ?? 0, plan.credits);
  const used = row?.used ?? 0;
  return { plan, allowance, used, left: allowance - used, periodStart: period.start, periodEnd: period.end, subscription };
}

/**
 * Opens the period if it is new and lifts its allowance to what the plan gives now. It never lowers it: whoever
 * moves to a smaller plan keeps what was paid for until the period ends. Locks the row for this transaction.
 */
export async function openPeriod(tx: Tx, teamId: string, now = new Date()): Promise<Usage> {
  const usage = await usageOf(tx, teamId, now);
  const [row] = await tx
    .insert(usagePeriods)
    .values({ teamId, periodStart: usage.periodStart, allowance: usage.plan.credits })
    .onConflictDoUpdate({
      target: [usagePeriods.teamId, usagePeriods.periodStart],
      set: { allowance: sql`greatest(${usagePeriods.allowance}, excluded.allowance)` },
    })
    .returning();
  return { ...usage, allowance: row!.allowance, used: row!.used, left: row!.allowance - row!.used };
}

/**
 * One transaction per team at a time from here on. Without it, a worker that found the old period empty could
 * pause a batch a moment after a payment had let it go on.
 */
export async function lockCredits(tx: Tx, teamId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`credits ${teamId}`}, 0))`);
}

/** The caller holds the lock on the item, so one item is never charged by two workers at once. */
export async function charge(tx: Tx, teamId: string, itemId: string): Promise<"charged" | "already" | "empty"> {
  const [paid] = await tx.select({ itemId: credits.itemId }).from(credits).where(and(eq(credits.teamId, teamId), eq(credits.itemId, itemId), isNull(credits.returnedAt)));
  if (paid) return "already";
  await lockCredits(tx, teamId);
  const { periodStart } = await openPeriod(tx, teamId);
  const taken = await tx
    .update(usagePeriods)
    .set({ used: sql`${usagePeriods.used} + 1` })
    .where(and(eq(usagePeriods.teamId, teamId), eq(usagePeriods.periodStart, periodStart), lt(usagePeriods.used, usagePeriods.allowance)))
    .returning({ used: usagePeriods.used });
  if (taken.length === 0) return "empty";
  await tx
    .insert(credits)
    .values({ itemId, teamId, periodStart })
    .onConflictDoUpdate({ target: credits.itemId, set: { periodStart, chargedAt: sql`now()`, returnedAt: null } });
  return "charged";
}

export async function giveBack(tx: Tx, teamId: string, itemId: string): Promise<void> {
  const [returned] = await tx
    .update(credits)
    .set({ returnedAt: sql`now()` })
    .where(and(eq(credits.teamId, teamId), eq(credits.itemId, itemId), isNull(credits.returnedAt)))
    .returning({ periodStart: credits.periodStart });
  if (!returned) return;
  await tx
    .update(usagePeriods)
    .set({ used: sql`${usagePeriods.used} - 1` })
    .where(and(eq(usagePeriods.teamId, teamId), eq(usagePeriods.periodStart, returned.periodStart)));
}
