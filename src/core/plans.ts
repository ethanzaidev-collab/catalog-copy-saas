/** What can be bought. Names and prices live here, on the server's side; a request only ever names a plan. */
export interface Plan {
  id: PlanId;
  name: string;
  /** One credit writes copy for one product and one channel. */
  credits: number;
  /** US cents a month. */
  price: number;
  /** How the price is found at the payment provider. */
  lookupKey: string | null;
}
export const PLAN_IDS = ["free", "studio", "catalog"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", name: "Free", credits: 150, price: 0, lookupKey: null },
  studio: { id: "studio", name: "Studio", credits: 1_000, price: 2_900, lookupKey: "factseam_studio_monthly" },
  catalog: { id: "catalog", name: "Catalog", credits: 6_000, price: 9_900, lookupKey: "factseam_catalog_monthly" },
};
export const PAID_PLANS = PLAN_IDS.filter((id) => id !== "free");

export const planByLookupKey = (key: string | null | undefined): Plan | undefined => Object.values(PLANS).find((plan) => plan.lookupKey !== null && plan.lookupKey === key);

export interface SubscriptionState {
  plan: PlanId;
  status: string;
  periodStart: Date | null;
  periodEnd: Date | null;
}

/** The provider's words for "this subscription is still a subscription". */
const RUNNING = ["active", "trialing", "past_due"];
export const isRunning = (status: string): boolean => RUNNING.includes(status);
/** Paid up. A renewal that failed leaves the subscription running, on the free allowance until it is paid. */
export const isPaid = (status: string): boolean => status === "active" || status === "trialing";

export function planInForce(state: SubscriptionState | undefined): Plan {
  return state && isPaid(state.status) ? PLANS[state.plan] : PLANS.free;
}

/** The provider's period while there is a subscription, else the calendar month (UTC). */
export function currentPeriod(state: SubscriptionState | undefined, now: Date): { start: Date; end: Date } {
  if (state?.periodStart && state.periodEnd && isRunning(state.status)) return { start: state.periodStart, end: state.periodEnd };
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}
