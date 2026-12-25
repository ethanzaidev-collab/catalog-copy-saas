/**
 * What the provider tells us and what follows from it. A webhook is only a hint that something changed: the
 * state is always read back from the provider, so it does not matter whether hints come twice, late or in the
 * wrong order.
 */
import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { isRunning } from "@/core/plans";
import { lockCredits, openPeriod, usageOf } from "./credits";
import { withScope, type Tx } from "./db";
import { env } from "./env";
import { checkoutResult, readNotice, readSubscription, stripe, type Billed } from "./payments";
import { enqueueBillingSync, enqueueWriting } from "./queue";
import { auditEvents, batches, items, paymentEvents, subscriptions, teams } from "./schema";

/** Answers the provider at once; the work is done by the worker. */
export async function receiveNotice(body: string, signature: string | null): Promise<{ status: 200 | 400; message: string }> {
  let notice;
  try {
    notice = readNotice(stripe(), body, signature ?? "", env().payments.webhookSecret);
  } catch {
    // Says no more than this: whoever forges a signature learns nothing about why it failed.
    return { status: 400, message: "The signature is not valid." };
  }
  if (notice.livemode) return { status: 400, message: "Live mode is not supported." };
  await withScope({}, async (tx) => {
    const [fresh] = await tx
      .insert(paymentEvents)
      .values({ id: notice.id, type: notice.type.slice(0, 200), objectId: notice.subscriptionId ?? null })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (!fresh) return;
    if (notice.subscriptionId) await enqueueBillingSync(tx, { subscriptionId: notice.subscriptionId, eventId: notice.id });
    else await tx.update(paymentEvents).set({ processedAt: sql`now()`, outcome: "nothing to do" }).where(eq(paymentEvents.id, notice.id));
  });
  return { status: 200, message: "ok" };
}

const TEAM_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Reads the subscription from the provider and stores it. One at a time per subscription, so an old answer cannot
 * overwrite a newer one. The lock has to last from the question to the stored answer, so this is the one place
 * where a transaction waits for the provider. It runs in the worker, which has connections of its own and takes
 * one such job at a time; nothing a person waits for is behind it.
 */
export async function syncSubscription(subscriptionId: string, eventId?: string): Promise<string> {
  return withScope({}, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`subscription ${subscriptionId}`}, 0))`);
    const billed = await readSubscription(stripe(), subscriptionId);
    const outcome = billed ? await store(tx, billed) : "the provider does not know this subscription";
    if (eventId) await tx.update(paymentEvents).set({ processedAt: sql`now()`, outcome }).where(eq(paymentEvents.id, eventId));
    return outcome;
  });
}

async function store(tx: Tx, billed: Billed): Promise<string> {
  const { teamId } = billed;
  if (!teamId || !TEAM_ID.test(teamId)) return "not a subscription of this app";
  if (!billed.plan) return "its price belongs to no plan";
  await tx.execute(sql`select set_config('app.team_id', ${teamId}, true)`);
  await lockCredits(tx, teamId);
  const [team] = await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId));
  if (!team) return "the team no longer exists";
  const [before] = await tx.select().from(subscriptions).where(eq(subscriptions.teamId, teamId)).for("update");
  // The team is named in the subscription's metadata, the customer in our own record. Both have to agree.
  if (before?.customerId !== billed.customerId) return "it belongs to another customer than this team's";
  if (before.subscriptionId && before.subscriptionId !== billed.id && isRunning(before.status)) {
    return isRunning(billed.status) ? "the team already has a running subscription" : "an older subscription of this team";
  }

  const next = {
    plan: billed.plan,
    status: billed.status,
    subscriptionId: billed.id,
    periodStart: billed.periodStart,
    periodEnd: billed.periodEnd,
    endsWithPeriod: billed.endsWithPeriod,
  };
  await tx.update(subscriptions).set({ ...next, syncedAt: sql`now()` }).where(eq(subscriptions.teamId, teamId));
  const shown = ({ plan, status, endsWithPeriod }: Pick<typeof next, "plan" | "status" | "endsWithPeriod">) => ({ plan, status, endsWithPeriod });
  const [was, is] = [shown(before), shown(next)];
  if (JSON.stringify(was) !== JSON.stringify(is)) {
    await tx.insert(auditEvents).values({ teamId, actorId: null, action: "billing.changed", target: billed.id, detail: { before: was, after: is } });
  }
  await openPeriod(tx, teamId);
  const resumed = await resumeForCredits(tx, teamId);
  return `stored: ${billed.plan}, ${billed.status}${resumed > 0 ? `, ${resumed === 1 ? "1 batch goes" : `${resumed} batches go`} on` : ""}`;
}

/** For a team that came back from the checkout page before the webhook did, or whose webhook never came. */
export async function syncTeam(teamId: string): Promise<string> {
  const ids = await withScope({ teamId }, async (tx) => {
    const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.teamId, teamId));
    return row;
  });
  const fromCheckout = ids?.checkoutId ? await checkoutResult(stripe(), ids.checkoutId) : undefined;
  const id = fromCheckout ?? ids?.subscriptionId;
  return id ? syncSubscription(id) : "nothing to look up";
}

/** Lets batches go on that had stopped because the credits were used up. Returns how many. */
export async function resumeForCredits(tx: Tx, teamId: string): Promise<number> {
  if ((await usageOf(tx, teamId)).left <= 0) return 0;
  const waiting = await tx
    .update(batches)
    .set({ status: "running", pauseReason: null })
    .where(and(eq(batches.teamId, teamId), eq(batches.status, "paused"), eq(batches.pauseReason, "credits")))
    .returning({ id: batches.id });
  for (const { id } of waiting) await enqueueQueued(tx, teamId, id);
  return waiting.length;
}

/** Jobs of a paused batch are used up while it waits, so going on means new ones. An item that is done ignores its job. */
export async function enqueueQueued(tx: Tx, teamId: string, batchId: string): Promise<void> {
  const queued = await tx
    .select({ itemId: items.id })
    .from(items)
    .where(and(eq(items.teamId, teamId), eq(items.batchId, batchId), eq(items.status, "queued")))
    .orderBy(asc(items.position));
  await enqueueWriting(tx, queued.map(({ itemId }) => ({ teamId, itemId })));
}
