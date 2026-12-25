import "server-only";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { isPaid, isRunning, PLANS, PLAN_IDS } from "@/core/plans";
import { usageOf } from "../credits";
import type { Tx } from "../db";
import { env } from "../env";
import { OperationError } from "../errors";
import { limitWithin } from "../limits";
import { closeCheckout, createCustomer, openCheckout, patiently, paymentProblem, portal, readSubscription, setEnding, stripe, switchPlan } from "../payments";
import { enqueueBillingSync } from "../queue";
import { batches, credits, items, people, rulesets, subscriptions } from "../schema";
import { EVERYONE, OWNER, outside, teamOperation, type Again, type TeamContext } from "./core";

export const getUsage = teamOperation({
  name: "billing.usage",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team, role }) => {
    const { plan, allowance, used, left, periodStart, periodEnd, subscription } = await usageOf(tx, team.id);
    const byBatch = await tx
      .select({ id: batches.id, name: rulesets.name, kind: batches.kind, startedAt: batches.createdAt, credits: count() })
      .from(credits)
      .innerJoin(items, eq(items.id, credits.itemId))
      .innerJoin(batches, eq(batches.id, items.batchId))
      .innerJoin(rulesets, eq(rulesets.id, batches.rulesetId))
      .where(and(eq(credits.teamId, team.id), eq(credits.periodStart, periodStart), isNull(credits.returnedAt)))
      .groupBy(batches.id, rulesets.name)
      .orderBy(desc(batches.createdAt))
      .limit(20);
    const [stopped] = await tx.select({ value: count() }).from(batches).where(and(eq(batches.teamId, team.id), eq(batches.status, "paused"), eq(batches.pauseReason, "credits")));
    const running = subscription !== undefined && isRunning(subscription.status);
    return {
      plan: { id: plan.id, name: plan.name },
      plans: PLAN_IDS.map((id) => ({ id, name: PLANS[id].name, credits: PLANS[id].credits, price: PLANS[id].price })),
      allowance,
      used,
      left,
      periodStart,
      periodEnd,
      /** What has been bought, which is not in force while a payment is missing. */
      bought: running ? { id: subscription.plan, name: PLANS[subscription.plan].name } : null,
      paymentMissing: running && !isPaid(subscription.status),
      endsWithPeriod: running && subscription.endsWithPeriod,
      hasCustomer: Boolean(subscription?.customerId),
      byBatch,
      stoppedBatches: stopped!.value,
      standIn: env().payments.standIn !== undefined,
      mayChange: role === "owner",
    };
  },
});

const usagePage = (slug: string, query = "") => `${env().appUrl}/t/${encodeURIComponent(slug)}/usage${query}`;

/** How long a change of one team's billing may take at most before somebody else may begin one. */
const HELD_FOR = sql`date_trunc('milliseconds', now()) + interval '2 minutes'`;
/**
 * All calls to the provider for one change together, in milliseconds. Well under the two minutes above: a call
 * that is still under way when time is up has ended long before anybody else may begin. A test sets it lower.
 */
export const BILLING = { patience: 45_000 };

type Subscription = typeof subscriptions.$inferSelect;
export type Held = Subscription & { busyUntil: Date };

/**
 * Notes that this team's billing is being changed, and gives back what is known of it. Two owners pressing at
 * once would each open a checkout page, and a team could be deleted while one is being opened. A lock would
 * keep them apart only as long as its transaction lasts, and that ends before the provider is called.
 */
export async function hold({ tx, team }: Pick<TeamContext, "tx" | "team">): Promise<Held> {
  const [row] = await tx
    .insert(subscriptions)
    .values({ teamId: team.id, busyUntil: HELD_FOR })
    .onConflictDoUpdate({ target: subscriptions.teamId, set: { busyUntil: HELD_FOR }, setWhere: sql`${subscriptions.busyUntil} is null or ${subscriptions.busyUntil} < now()` })
    .returning();
  if (!row?.busyUntil) throw new OperationError("conflict", "The plan of this team is being changed at this moment. Try again in a minute or two.");
  return row as Held;
}

/** The note says until when, and no two say the same. Whoever finds another one there has been overtaken. */
const stillMine = (held: Held) => and(eq(subscriptions.teamId, held.teamId), eq(subscriptions.busyUntil, held.busyUntil));

/** Writes down what came of it, unless the two minutes are over and somebody else has begun. */
async function settle(tx: Tx, held: Held, set: Partial<Subscription>): Promise<void> {
  const written = await tx.update(subscriptions).set(set).where(stillMine(held)).returning({ teamId: subscriptions.teamId });
  if (written.length === 0) throw new OperationError("conflict", "This took so long that somebody else has changed the plan in the meantime. Look at the page again.");
}

/** After a call that failed. If this fails too, the note runs out by itself. */
export const letGo = (again: Again, held: Held): Promise<void> =>
  again(({ tx }) => tx.update(subscriptions).set({ busyUntil: null }).where(stillMine(held))).then(
    () => undefined,
    () => undefined,
  );

/** Changes the plan of a running subscription, or gives back the address of a checkout page for a new one. */
export const choosePlan = teamOperation({
  name: "billing.choosePlan",
  roles: OWNER,
  // Only the name of a plan comes in. Prices and credits are ours.
  input: z.strictObject({ plan: z.enum(PLAN_IDS) }),
  run: async (context, { plan }) => {
    const { tx, team, userId } = context;
    // Every one of these is several calls to the provider, and whoever signs in can be an owner of some team.
    await limitWithin(tx, "plan", userId, 20, 3600, "You have changed plans 20 times in this hour. Try again later.");
    const held = await hold(context);
    const [person] = await tx.select({ email: people.email }).from(people).where(eq(people.id, userId));

    return outside<{ checkout: string | null }>(async (again) => {
      const client = stripe();
      const { call, timeUp } = patiently(BILLING.patience);
      let opened: string | undefined;
      try {
        if (held.subscriptionId && isRunning(held.status)) {
          const current = await call(() => readSubscription(client, held.subscriptionId!));
          if (current && isRunning(current.status)) {
            if (plan === "free") await call(() => setEnding(client, current.id, true));
            else if (plan === current.plan) await call(() => setEnding(client, current.id, false));
            else if (!isPaid(current.status)) throw new OperationError("invalid", "The last payment is still open. Settle it first, then change the plan.");
            else await call(() => switchPlan(client, current, plan));
            return await again(async ({ tx, audit }) => {
              // What the plan is now is read back from the provider, like after any other news from there.
              await enqueueBillingSync(tx, { subscriptionId: current.id });
              await audit("billing.planChosen", current.id, { plan: PLANS[plan].name });
              await tx.update(subscriptions).set({ busyUntil: null }).where(stillMine(held));
              return { checkout: null };
            });
          }
        }
        if (plan === "free") throw new OperationError("invalid", "This team is on the free plan already.");

        let { customerId } = held;
        if (!customerId) {
          const created = await call(() => createCustomer(client, team, person!.email));
          // Written down before anything else is done with it: a customer we do not know of would stay at the
          // provider when the team is deleted, and a payment by one would count for nobody.
          await again(({ tx }) => settle(tx, held, { customerId: created }));
          customerId = created;
        }
        if (held.checkoutId) await call(() => closeCheckout(client, held.checkoutId!));
        const checkout = await call(() => openCheckout(client, { teamId: team.id, customerId, plan, success: usagePage(team.slug, "?paid=1"), cancel: usagePage(team.slug) }));
        opened = checkout.id;
        return await again(async ({ tx, audit }) => {
          await settle(tx, held, { checkoutId: checkout.id, busyUntil: null });
          await audit("billing.checkoutOpened", checkout.id, { plan: PLANS[plan].name });
          return { checkout: checkout.url };
        });
      } catch (error) {
        // Nobody was given the address of this page, and nobody should find it open later.
        if (opened) await closeCheckout(client, opened).catch(() => undefined);
        // After a time-out one call may still be on its way, so the note stays until it runs out.
        if (!timeUp.aborted) await letGo(again, held);
        throw paymentProblem(error);
      }
    });
  },
});

export const manageBilling = teamOperation({
  name: "billing.manage",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team, userId }) => {
    const [row] = await tx.select({ customerId: subscriptions.customerId }).from(subscriptions).where(eq(subscriptions.teamId, team.id));
    const customerId = row?.customerId;
    if (!customerId) throw new OperationError("invalid", "There is nothing to manage yet. Choose a plan first.");
    await limitWithin(tx, "portal", userId, 30, 3600, "You have opened the page for cards and invoices 30 times in this hour. Try again later.");
    return outside(async () => {
      try {
        return { url: await patiently(BILLING.patience).call(() => portal(stripe(), customerId, usagePage(team.slug))) };
      } catch (error) {
        throw paymentProblem(error);
      }
    });
  },
});

/** Asks the provider for the current state, for the case that its message has not arrived. */
export const refreshBilling = teamOperation({
  name: "billing.refresh",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team }) => {
    await limitWithin(tx, "refresh", team.id, 20, 3600, "The payment provider was asked 20 times in this hour already. Try again later.");
    await enqueueBillingSync(tx, { teamId: team.id });
    return { asked: true as const };
  },
});
