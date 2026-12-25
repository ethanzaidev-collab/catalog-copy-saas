import "server-only";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { isPaid, isRunning, PLANS, PLAN_IDS } from "@/core/plans";
import { usageOf } from "../credits";
import type { Tx } from "../db";
import { env } from "../env";
import { OperationError } from "../errors";
import { limitInTeam } from "../limits";
import { closeCheckout, createCustomer, openCheckout, paymentProblem, portal, readSubscription, setEnding, stripe, switchPlan } from "../payments";
import { enqueueBillingSync } from "../queue";
import { batches, credits, items, people, rulesets, subscriptions } from "../schema";
import { EVERYONE, OWNER, teamOperation, type TeamContext } from "./core";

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

async function mine({ tx, team }: TeamContext) {
  const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.teamId, team.id)).for("update");
  return row;
}

/** Two owners pressing at once would each open a checkout page, and a team could be deleted while one is being opened. */
export const lockBilling = (tx: Tx, teamId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`billing ${teamId}`}, 0))`);

/** Changes the plan of a running subscription, or gives back the address of a checkout page for a new one. */
export const choosePlan = teamOperation({
  name: "billing.choosePlan",
  roles: OWNER,
  // Only the name of a plan comes in. Prices and credits are ours.
  input: z.strictObject({ plan: z.enum(PLAN_IDS) }),
  run: async (context, { plan }): Promise<{ checkout: string | null }> => {
    const { tx, team, userId, audit } = context;
    const client = stripe();
    await lockBilling(tx, team.id);
    const row = await mine(context);
    try {
      if (row?.subscriptionId && isRunning(row.status)) {
        const current = await readSubscription(client, row.subscriptionId);
        if (current && isRunning(current.status)) {
          if (plan === "free") await setEnding(client, current.id, true);
          else if (plan === current.plan) await setEnding(client, current.id, false);
          else if (!isPaid(current.status)) throw new OperationError("invalid", "The last payment is still open. Settle it first, then change the plan.");
          else await switchPlan(client, current, plan);
          await enqueueBillingSync(tx, { subscriptionId: current.id });
          await audit("billing.planChosen", current.id, { plan: PLANS[plan].name });
          return { checkout: null };
        }
      }
      if (plan === "free") throw new OperationError("invalid", "This team is on the free plan already.");

      const [person] = await tx.select({ email: people.email }).from(people).where(eq(people.id, userId));
      const customerId = row?.customerId ?? (await createCustomer(client, team, person!.email));
      if (row?.checkoutId) await closeCheckout(client, row.checkoutId);
      const checkout = await openCheckout(client, { teamId: team.id, customerId, plan, success: usagePage(team.slug, "?paid=1"), cancel: usagePage(team.slug) });
      await tx
        .insert(subscriptions)
        .values({ teamId: team.id, customerId, checkoutId: checkout.id })
        .onConflictDoUpdate({ target: subscriptions.teamId, set: { customerId, checkoutId: checkout.id } });
      await audit("billing.checkoutOpened", checkout.id, { plan: PLANS[plan].name });
      return { checkout: checkout.url };
    } catch (error) {
      throw paymentProblem(error);
    }
  },
});

export const manageBilling = teamOperation({
  name: "billing.manage",
  roles: OWNER,
  input: z.strictObject({}),
  run: async (context) => {
    const row = await mine(context);
    if (!row?.customerId) throw new OperationError("invalid", "There is nothing to manage yet. Choose a plan first.");
    try {
      return { url: await portal(stripe(), row.customerId, usagePage(context.team.slug)) };
    } catch (error) {
      throw paymentProblem(error);
    }
  },
});

/** Asks the provider for the current state, for the case that its message has not arrived. */
export const refreshBilling = teamOperation({
  name: "billing.refresh",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team }) => {
    await limitInTeam(tx, "refresh", team.id, 20, 3600, "The payment provider was asked 20 times in this hour already. Try again later.");
    await enqueueBillingSync(tx, { teamId: team.id });
    return { asked: true as const };
  },
});
