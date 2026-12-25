/**
 * Holds our calls and our stand-in against Stripe's own mock, which is generated from Stripe's API description.
 * The mock refuses parameters Stripe does not have and answers with Stripe's example objects. It remembers nothing,
 * so this shows that the shapes are right, not that a payment would go through. Nothing here talks to Stripe.
 */
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PLANS } from "@/core/plans";
import { StandIn } from "@/dev/payments";
import { buildStripe, checkoutResult, closeCheckout, createCustomer, createPrice, forgetCustomer, openCheckout, portal, setEnding, switchPlan, type Billed } from "@/server/payments";

const KEY = "sk_test_localstandin";
const mock = new URL(process.env.STRIPE_MOCK_URL ?? "http://127.0.0.1:8256");
const standIn = new StandIn({ key: KEY, webhookUrl: "http://127.0.0.1:9/", webhookSecret: "whsec_only_for_tests_0123456789" });
standIn.delivering = false;
let local: URL;

beforeAll(async () => {
  // Fails here, with the address in the message, when the mock is not running: this test is never skipped quietly.
  await fetch(new URL("/v1/customers", mock), { headers: { Authorization: "Bearer sk_test_123" } }).catch(() => {
    throw new Error(`There is no stripe-mock at ${mock.origin}. Start it with \`docker compose --profile contract up -d stripe-mock\`.`);
  });
  local = new URL(`http://127.0.0.1:${await standIn.listen(0)}`);
});
afterAll(() => standIn.close());

const billed: Billed = { id: "sub_1", customerId: "cus_1", teamId: "t", plan: "studio", status: "active", itemId: "si_1", periodStart: new Date(), periodEnd: new Date(), endsWithPeriod: false };

describe("Stripe's description accepts every call we make", () => {
  const client = buildStripe({ secretKey: "sk_test_123", standIn: mock });
  const calls: Record<string, () => Promise<unknown>> = {
    "make a price": () => createPrice(client, PLANS.studio),
    "make a customer": () => createCustomer(client, { id: "t", name: "Team" }, "owner@people.example"),
    "open a checkout": () => openCheckout(client, { teamId: "t", customerId: "cus_1", plan: "studio", success: "http://localhost/a", cancel: "http://localhost/b" }),
    "look a checkout up": () => checkoutResult(client, "cs_1"),
    "read a subscription": () => client.subscriptions.retrieve("sub_1"),
    "move to a larger plan": () => switchPlan(client, billed, "catalog"),
    "move to a smaller plan": () => switchPlan(client, { ...billed, plan: "catalog" }, "studio"),
    "end with the period": () => setEnding(client, "sub_1", true),
    "open the account page": () => portal(client, "cus_1", "http://localhost/a"),
    "delete a customer": () => forgetCustomer(client, "cus_1"),
  };
  test.each(Object.keys(calls))("%s", async (name) => {
    await expect(calls[name]!()).resolves.not.toThrow();
  });
  test("close a checkout", async () => {
    // closeCheckout() swallows this kind of error on purpose, so the call is made without it.
    await expect(client.checkout.sessions.expire("cs_1")).resolves.toMatchObject({ object: "checkout.session" });
    await closeCheckout(client, "cs_1");
  });

  test("and the mock does notice a call that is wrong", async () => {
    await expect(client.checkout.sessions.create({ mode: "subscription", nonsense: "1" } as unknown as Stripe.Checkout.SessionCreateParams)).rejects.toThrow(Stripe.errors.StripeInvalidRequestError);
    await expect(client.subscriptions.update("sub_1", { proration_behavior: "sometimes" as "none" })).rejects.toThrow(Stripe.errors.StripeInvalidRequestError);
  });
});

describe("the stand-in answers with nothing Stripe would not answer with", () => {
  type Json = Record<string, unknown>;
  async function call(base: URL, method: string, path: string, form?: Record<string, string>): Promise<Json> {
    const response = await fetch(new URL(path, base), { method, headers: { Authorization: `Bearer ${base === local ? KEY : "sk_test_123"}`, "Content-Type": "application/x-www-form-urlencoded" }, ...(form ? { body: new URLSearchParams(form) } : {}) });
    const body = (await response.json()) as Json;
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body;
  }

  const kind = (value: unknown) => (Array.isArray(value) ? "list" : value === null ? "null" : typeof value);
  /** Names every field that is not in Stripe's example, or that is of another type there. */
  function strange(ours: unknown, theirs: unknown, at = ""): string[] {
    if (Array.isArray(ours) && Array.isArray(theirs)) return ours.length > 0 && theirs.length > 0 ? strange(ours[0], theirs[0], `${at}[]`) : [];
    if (kind(ours) === "object" && kind(theirs) === "object") {
      // What is in metadata is up to whoever writes it.
      if (at.endsWith(".metadata")) return [];
      return Object.entries(ours as Json).flatMap(([key, value]) => (key in (theirs as Json) ? strange(value, (theirs as Json)[key], `${at}.${key}`) : [`${at}.${key} is not a field of Stripe's`]));
    }
    // Stripe's examples leave many fields empty, so a null on either side says nothing about the type.
    return kind(ours) === kind(theirs) || ours === null || theirs === null ? [] : [`${at} is a ${kind(ours)}, Stripe has a ${kind(theirs)}`];
  }

  test("for each object the app reads", async () => {
    const found: string[] = [];
    const compare = async (name: string, method: string, ours: string, theirs: string, form?: Record<string, string>) => {
      const answer = await call(local, method, ours, form);
      found.push(...strange(answer, await call(mock, method, theirs, form), name));
      return answer;
    };
    await compare("price list", "GET", "/v1/prices?lookup_keys[0]=factseam_studio_monthly&active=true&limit=1", "/v1/prices?lookup_keys[0]=factseam_studio_monthly&active=true&limit=1");
    const customer = await compare("customer", "POST", "/v1/customers", "/v1/customers", { name: "Team", email: "owner@people.example", "metadata[team_id]": "t" });
    const id = String(customer.id);
    const checkout = await compare("checkout", "POST", "/v1/checkout/sessions", "/v1/checkout/sessions", {
      mode: "subscription",
      customer: id,
      "line_items[0][price]": "price_studio",
      "line_items[0][quantity]": "1",
      "subscription_data[metadata][team_id]": "t",
      success_url: "http://localhost/a",
      cancel_url: "http://localhost/b",
    });
    standIn.pay(String(checkout.id), true);
    const paid = await compare("paid checkout", "GET", `/v1/checkout/sessions/${String(checkout.id)}`, "/v1/checkout/sessions/cs_1");
    const subscription = String(paid.subscription);
    await compare("subscription", "GET", `/v1/subscriptions/${subscription}`, "/v1/subscriptions/sub_1");
    await compare("changed subscription", "POST", `/v1/subscriptions/${subscription}`, "/v1/subscriptions/sub_1", { cancel_at_period_end: "true" });
    await compare("account page", "POST", "/v1/billing_portal/sessions", "/v1/billing_portal/sessions", { customer: id, return_url: "http://localhost/a" });
    await compare("deleted customer", "DELETE", `/v1/customers/${id}`, "/v1/customers/cus_1");
    expect(found).toEqual([]);
  });

  test("the events it sends are of types the library knows", () => {
    const known: Record<"created" | "updated" | "deleted", Stripe.V2.Core.EventNotification["type"]> = {
      created: "v1.customer.subscription.created",
      updated: "v1.customer.subscription.updated",
      deleted: "v1.customer.subscription.deleted",
    };
    expect([...new Set(standIn.sent.map((event) => event.type))].sort()).toEqual(Object.values(known).sort());
    for (const { body } of standIn.sent) {
      const notice = new Stripe(KEY).parseEventNotification(body, standIn.sign(body), "whsec_only_for_tests_0123456789");
      expect(notice).toMatchObject({ livemode: false, related_object: { type: "subscription" } });
    }
  });
});
