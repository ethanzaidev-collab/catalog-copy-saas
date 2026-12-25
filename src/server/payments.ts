/**
 * The payment provider, in test mode only (src/server/env.ts refuses anything else). Without a key the same
 * calls go to the stand-in on this machine, which speaks the part of Stripe's API that is used here.
 * Written from docs.stripe.com, API version 2026-12-16.endive (read 2026-12-25).
 */
import "server-only";
import { createHash } from "node:crypto";
import Stripe from "stripe";
import { planByLookupKey, PLANS, type Plan, type PlanId } from "@/core/plans";
import { env, type PaymentSetting } from "./env";
import { OperationError } from "./errors";

export function buildStripe({ secretKey, standIn }: Pick<PaymentSetting, "secretKey" | "standIn">): Stripe {
  return new Stripe(secretKey, {
    ...(standIn ? { host: standIn.hostname, port: Number(standIn.port || 80), protocol: "http" as const } : {}),
    maxNetworkRetries: 2,
    timeout: 10_000,
    telemetry: false,
  });
}

const holder = globalThis as unknown as { factseamStripe?: Stripe };
export function stripe(): Stripe {
  holder.factseamStripe ??= buildStripe(env().payments);
  return holder.factseamStripe;
}

/**
 * For calls that a person is waiting for: one time limit for all of them together. When time is up, the answer
 * that is still awaited is no longer waited for, and no further call is started. That one call may still arrive
 * at the provider, which is why `timeUp` is there to ask.
 */
export function patiently(milliseconds: number): { timeUp: AbortSignal; call: <T>(work: () => Promise<T>) => Promise<T> } {
  const timeUp = AbortSignal.timeout(milliseconds);
  const late = new Promise<never>((_, reject) => timeUp.addEventListener("abort", () => reject(timeUp.reason as Error), { once: true }));
  // Mostly nobody is waiting when it fires.
  late.catch(() => undefined);
  return {
    timeUp,
    call: async (work) => {
      timeUp.throwIfAborted();
      const answer = work();
      // Left behind when time is up; what it says then interests nobody.
      answer.catch(() => undefined);
      return Promise.race([answer, late]);
    },
  };
}

const isGone = (error: unknown) => error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing";

/** What went wrong, in words for the person at the screen. Card errors come with a message made for that. */
export function paymentProblem(error: unknown): OperationError {
  if (error instanceof OperationError) return error;
  // The library puts a request id in front of `message`; the provider's own words are in `raw`.
  if (error instanceof Stripe.errors.StripeCardError) {
    const said = (error.raw as { message?: unknown } | undefined)?.message;
    return new OperationError("invalid", `The payment did not go through: ${typeof said === "string" ? said : "the card was not accepted."} Your plan is unchanged.`);
  }
  console.error("payment provider:", error instanceof Error ? error.message : error);
  return new OperationError("conflict", "The payment provider did not answer as expected. Nothing was changed. Try again in a minute.");
}

export async function priceOf(client: Stripe, plan: PlanId): Promise<string> {
  const { lookupKey } = PLANS[plan];
  if (!lookupKey) throw new Error(`the plan ${plan} is not for sale`);
  const { data } = await client.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  if (!data[0]) throw new Error(`no price with the lookup key ${lookupKey}. Run \`npm run payments:setup\`.`);
  return data[0].id;
}

/** Used once, by scripts/payments-setup.ts. */
export async function createPrice(client: Stripe, { name, price, lookupKey }: Plan): Promise<string> {
  const created = await client.prices.create({
    currency: "usd",
    unit_amount: price,
    recurring: { interval: "month" },
    lookup_key: lookupKey!,
    product_data: { name: `Factseam ${name}` },
  });
  return created.id;
}

/** The key makes a repeated call return the customer that is already there instead of making a second one. */
export async function createCustomer(client: Stripe, team: { id: string; name: string }, email: string): Promise<string> {
  // The provider refuses a key it has seen with other content, so whoever asks is part of it.
  const asked = createHash("sha256").update(JSON.stringify([team.name, email])).digest("hex").slice(0, 16);
  const customer = await client.customers.create({ name: team.name, email, metadata: { team_id: team.id } }, { idempotencyKey: `customer-${team.id}-${asked}` });
  return customer.id;
}

export async function openCheckout(client: Stripe, input: { teamId: string; customerId: string; plan: PlanId; success: string; cancel: string }): Promise<{ id: string; url: string }> {
  const session = await client.checkout.sessions.create({
    mode: "subscription",
    customer: input.customerId,
    client_reference_id: input.teamId,
    line_items: [{ price: await priceOf(client, input.plan), quantity: 1 }],
    subscription_data: { metadata: { team_id: input.teamId } },
    success_url: input.success,
    cancel_url: input.cancel,
  });
  if (!session.url) throw new Error("the checkout session has no address");
  return { id: session.id, url: session.url };
}

/** An older checkout page could still be paid in another tab, which would make a second subscription. */
export async function closeCheckout(client: Stripe, id: string): Promise<void> {
  try {
    await client.checkout.sessions.expire(id);
  } catch (error) {
    // Paid, expired or unknown: there is nothing left to close.
    if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;
  }
}

/** The subscription a checkout led to, if it has been paid by now. */
export async function checkoutResult(client: Stripe, id: string): Promise<string | undefined> {
  try {
    const { subscription } = await client.checkout.sessions.retrieve(id);
    return typeof subscription === "string" ? subscription : subscription?.id;
  } catch (error) {
    if (isGone(error)) return undefined;
    throw error;
  }
}

export interface Billed {
  id: string;
  customerId: string;
  teamId: string | undefined;
  plan: PlanId | undefined;
  status: string;
  itemId: string;
  periodStart: Date;
  periodEnd: Date;
  endsWithPeriod: boolean;
}

export async function readSubscription(client: Stripe, id: string): Promise<Billed | undefined> {
  let found: Stripe.Subscription;
  try {
    found = await client.subscriptions.retrieve(id);
  } catch (error) {
    if (isGone(error)) return undefined;
    throw error;
  }
  if (found.livemode) throw new Error("this subscription is in live mode");
  const item = found.items.data[0];
  if (!item) throw new Error(`the subscription ${id} has no items`);
  return {
    id: found.id,
    customerId: typeof found.customer === "string" ? found.customer : found.customer.id,
    teamId: found.metadata.team_id,
    plan: planByLookupKey(item.price.lookup_key)?.id,
    status: found.status,
    itemId: item.id,
    periodStart: new Date(item.current_period_start * 1000),
    periodEnd: new Date(item.current_period_end * 1000),
    endsWithPeriod: found.cancel_at_period_end,
  };
}

/**
 * A larger plan is charged at once for the rest of the period, and only counts if that payment goes through.
 * A smaller one costs less from the next period on. Until then the team keeps the credits it has paid for.
 */
export async function switchPlan(client: Stripe, subscription: Billed, plan: PlanId): Promise<void> {
  const larger = !subscription.plan || PLANS[plan].price > PLANS[subscription.plan].price;
  await client.subscriptions.update(subscription.id, {
    items: [{ id: subscription.itemId, price: await priceOf(client, plan) }],
    cancel_at_period_end: false,
    proration_behavior: larger ? "always_invoice" : "none",
    payment_behavior: "error_if_incomplete",
  });
}

export async function setEnding(client: Stripe, id: string, endsWithPeriod: boolean): Promise<void> {
  await client.subscriptions.update(id, { cancel_at_period_end: endsWithPeriod });
}

/** Deleting a customer also ends their subscriptions at once, whichever of them we know about. */
export async function forgetCustomer(client: Stripe, id: string): Promise<void> {
  try {
    await client.customers.del(id);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

/** The provider's own page for cards and invoices. */
export async function portal(client: Stripe, customerId: string, back: string): Promise<string> {
  return (await client.billingPortal.sessions.create({ customer: customerId, return_url: back })).url;
}

export interface Notice {
  id: string;
  type: string;
  livemode: boolean;
  /** Only subscriptions matter here. Everything else about them is read back from the provider. */
  subscriptionId: string | undefined;
}

/** Checks the signature over the raw body and its age (five minutes, the library's default). Throws if either is wrong. */
export function readNotice(client: Stripe, body: string, signature: string, secret: string): Notice {
  const notice = client.parseEventNotification(body, signature, secret);
  const related = "related_object" in notice ? (notice.related_object as { id?: unknown; type?: unknown } | null | undefined) : undefined;
  const isSubscription = related?.type === "subscription" && typeof related.id === "string" && /^sub_\w{1,100}$/.test(related.id);
  return { id: notice.id, type: notice.type, livemode: notice.livemode, subscriptionId: isSubscription ? (related.id as string) : undefined };
}
