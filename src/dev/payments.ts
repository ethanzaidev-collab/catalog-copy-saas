/**
 * Stands in for the payment provider on this machine. It speaks the small part of Stripe's API that the app
 * uses, so the app runs the same code against it as against Stripe's test mode, and it adds a page to play the
 * customer: pay, let a card fail, move a month ahead. No card is asked for and no money moves.
 *
 * What it is not: Stripe. It knows no taxes, trials, coupons, proration amounts or invoices.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import Stripe from "stripe";
import { PLANS } from "../core/plans";

interface Customer {
  id: string;
  email: string;
  name: string;
  cardWorks: boolean;
  metadata: Record<string, string>;
}
interface Session {
  id: string;
  customer: string;
  price: string;
  status: "open" | "complete" | "expired";
  subscription: string | null;
  success_url: string;
  cancel_url: string;
  metadata: Record<string, string>;
}
interface Subscription {
  id: string;
  item: string;
  customer: string;
  price: string;
  status: string;
  start: number;
  end: number;
  cancel_at_period_end: boolean;
  metadata: Record<string, string>;
}
interface State {
  customers: Record<string, Customer>;
  sessions: Record<string, Session>;
  subscriptions: Record<string, Subscription>;
  once: Record<string, string>;
}

export interface StandInOptions {
  key: string;
  webhookUrl: string;
  webhookSecret: string;
  /** Where its data is kept between starts. Left out in tests. */
  file?: string;
  log?: (line: string) => void;
}

const id = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;
const PRICES = Object.values(PLANS).flatMap((plan) => (plan.lookupKey ? [{ id: `price_${plan.id}`, lookup_key: plan.lookupKey, unit_amount: plan.price, name: plan.name, credits: plan.credits }] : []));
const priceOf = (price: string) => PRICES.find((item) => item.id === price)!;

function monthAfter(seconds: number): number {
  const date = new Date(seconds * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()) / 1000);
}

/** "items[0][price]=x" becomes { items: { 0: { price: "x" } } }. */
type Form = { [key: string]: Form | string };
export function readForm(body: string): Form {
  const result: Form = Object.create(null) as Form;
  for (const [name, value] of new URLSearchParams(body)) {
    const keys = [...name.matchAll(/[^[\]]+/g)].map((match) => match[0]);
    let at = result;
    keys.forEach((key, index) => {
      if (index === keys.length - 1) at[key] = value;
      else at = (at[key] ??= Object.create(null) as Form) as Form;
    });
  }
  return result;
}
const text = (value: Form | string | undefined): string => (typeof value === "string" ? value : "");
const form = (value: Form | string | undefined): Form => (typeof value === "object" ? value : {});
const strings = (value: Form | string | undefined) => Object.fromEntries(Object.entries(form(value)).map(([key, inner]) => [key, text(inner)]));

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const missing = (what: string, which: string) => new ApiError(404, "invalid_request_error", "resource_missing", `No such ${what}: '${which}'`);

export class StandIn {
  private state: State = { customers: {}, sessions: {}, subscriptions: {}, once: {} };
  private readonly server: Server;
  private readonly timers = new Set<NodeJS.Timeout>();
  /** Every event sent, as it was sent, so a test can send it again. */
  readonly sent: { body: string; type: string }[] = [];
  /** Off in tests that deliver events themselves. */
  delivering = true;

  constructor(private readonly options: StandInOptions) {
    if (options.file && existsSync(options.file)) this.state = JSON.parse(readFileSync(options.file, "utf8")) as State;
    this.server = createServer((request, response) => void this.handle(request, response));
  }

  async listen(port: number, host = "127.0.0.1"): Promise<number> {
    await new Promise<void>((resolve, reject) => this.server.once("error", reject).listen(port, host, resolve));
    const address = this.server.address();
    return typeof address === "object" && address ? address.port : port;
  }

  async close(): Promise<void> {
    this.timers.forEach(clearTimeout);
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  private save(): void {
    if (!this.options.file) return;
    mkdirSync(path.dirname(this.options.file), { recursive: true });
    writeFileSync(this.options.file, JSON.stringify(this.state, null, 1));
  }

  // --- What a customer does -------------------------------------------------------------------------------

  /** Returns where the browser goes next. */
  pay(sessionId: string, cardWorks: boolean): { to: string } | { declined: true } {
    const session = this.state.sessions[sessionId];
    if (!session) throw missing("checkout.session", sessionId);
    if (session.status !== "open") throw new ApiError(400, "invalid_request_error", "session_closed", "This page is no longer open.");
    if (!cardWorks) return { declined: true };
    const now = Math.floor(Date.now() / 1000);
    const subscription: Subscription = {
      id: id("sub"),
      item: id("si"),
      customer: session.customer,
      price: session.price,
      status: "active",
      start: now,
      end: monthAfter(now),
      cancel_at_period_end: false,
      metadata: session.metadata,
    };
    this.state.subscriptions[subscription.id] = subscription;
    this.state.customers[session.customer]!.cardWorks = true;
    Object.assign(session, { status: "complete", subscription: subscription.id });
    this.save();
    this.tell("created", subscription.id);
    return { to: session.success_url };
  }

  act(customerId: string, action: string): void {
    const customer = this.state.customers[customerId];
    if (!customer) throw missing("customer", customerId);
    const subscription = Object.values(this.state.subscriptions).findLast((item) => item.customer === customerId && item.status !== "canceled");
    if (action === "card-works" || action === "card-fails") {
      customer.cardWorks = action === "card-works";
      // A card that works again settles what was open.
      if (customer.cardWorks && subscription?.status === "past_due") {
        subscription.status = "active";
        this.tell("updated", subscription.id);
      }
    } else if (action === "next-month" && subscription) {
      this.renew(subscription);
    } else if ((action === "cancel" || action === "keep") && subscription) {
      subscription.cancel_at_period_end = action === "cancel";
      this.tell("updated", subscription.id);
    }
    this.save();
  }

  private renew(subscription: Subscription): void {
    if (subscription.cancel_at_period_end) {
      subscription.status = "canceled";
      this.tell("deleted", subscription.id);
      return;
    }
    const { cardWorks } = this.state.customers[subscription.customer]!;
    Object.assign(subscription, { start: subscription.end, end: monthAfter(subscription.end), status: cardWorks ? "active" : "past_due" });
    this.tell("updated", subscription.id);
  }

  // --- Events ---------------------------------------------------------------------------------------------

  private tell(what: "created" | "updated" | "deleted", subscriptionId: string): void {
    const type = `v1.customer.subscription.${what}`;
    const body = JSON.stringify({
      id: id("evt_test"),
      object: "v2.core.event",
      type,
      livemode: false,
      created: new Date().toISOString(),
      related_object: { id: subscriptionId, type: "subscription", url: `/v1/subscriptions/${subscriptionId}` },
    });
    this.sent.push({ body, type });
    if (this.delivering) this.deliver(body, 0);
  }

  sign(body: string, at = Math.floor(Date.now() / 1000), secret = this.options.webhookSecret): string {
    return Stripe.webhooks.generateTestHeaderString({ payload: body, secret, timestamp: at });
  }

  /** Tries again for a while, as the real one does for days. */
  private deliver(body: string, attempt: number): void {
    const later = setTimeout(async () => {
      this.timers.delete(later);
      try {
        const response = await fetch(this.options.webhookUrl, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": this.sign(body) }, body, signal: AbortSignal.timeout(5_000) });
        if (response.ok) return;
        this.options.log?.(`webhook answered ${response.status}`);
      } catch (error) {
        this.options.log?.(`webhook failed: ${(error as Error).message}`);
      }
      if (attempt < 6) this.deliver(body, attempt + 1);
    }, attempt === 0 ? 0 : 500 * 2 ** attempt);
    this.timers.add(later);
  }

  // --- The API --------------------------------------------------------------------------------------------

  private subscriptionJson(subscription: Subscription) {
    const price = priceOf(subscription.price);
    return {
      id: subscription.id,
      object: "subscription",
      livemode: false,
      customer: subscription.customer,
      status: subscription.status,
      cancel_at_period_end: subscription.cancel_at_period_end,
      metadata: subscription.metadata,
      items: {
        object: "list",
        has_more: false,
        data: [
          {
            id: subscription.item,
            object: "subscription_item",
            quantity: 1,
            current_period_start: subscription.start,
            current_period_end: subscription.end,
            price: { id: price.id, object: "price", lookup_key: price.lookup_key, unit_amount: price.unit_amount, currency: "usd" },
          },
        ],
      },
    };
  }

  private sessionJson(session: Session, base: string) {
    const { id: sessionId, customer, status, subscription, success_url, cancel_url } = session;
    return { id: sessionId, object: "checkout.session", livemode: false, mode: "subscription", customer, status, subscription, success_url, cancel_url, url: status === "open" ? `${base}/pay/${sessionId}` : null };
  }

  private api(method: string, url: URL, body: Form, base: string): unknown {
    const [, , resource = "", second = "", third = "", fourth = ""] = url.pathname.split("/");
    const route = `${method} ${resource}`;
    if (route === "GET prices") {
      const keys = Object.values(form(readForm(url.search).lookup_keys)).map(text);
      const data = PRICES.filter((price) => keys.includes(price.lookup_key)).map(({ id: price, lookup_key, unit_amount }) => ({ id: price, object: "price", active: true, lookup_key, unit_amount, currency: "usd" }));
      return { object: "list", has_more: false, url: "/v1/prices", data };
    }
    if (route === "POST customers") {
      const customer: Customer = { id: id("cus"), email: text(body.email), name: text(body.name), cardWorks: true, metadata: strings(body.metadata) };
      this.state.customers[customer.id] = customer;
      const { id: customerId, email, name, metadata } = customer;
      return { id: customerId, object: "customer", livemode: false, email, name, metadata };
    }
    if (route === "DELETE customers") {
      if (!this.state.customers[second]) throw missing("customer", second);
      for (const subscription of Object.values(this.state.subscriptions).filter((item) => item.customer === second && item.status !== "canceled")) {
        subscription.status = "canceled";
        this.tell("deleted", subscription.id);
      }
      delete this.state.customers[second];
      return { id: second, object: "customer", deleted: true };
    }
    if (resource === "checkout" && second === "sessions") {
      if (method === "POST" && !third) {
        const customer = text(body.customer);
        if (!this.state.customers[customer]) throw missing("customer", customer);
        const price = text(form(form(body.line_items)["0"]).price);
        if (!priceOf(price)) throw missing("price", price);
        const session: Session = {
          id: id("cs_test"),
          customer,
          price,
          status: "open",
          subscription: null,
          success_url: text(body.success_url),
          cancel_url: text(body.cancel_url),
          metadata: strings(form(body.subscription_data).metadata),
        };
        this.state.sessions[session.id] = session;
        return this.sessionJson(session, base);
      }
      const session = this.state.sessions[third];
      if (!session) throw missing("checkout.session", third);
      if (method === "POST" && fourth === "expire") {
        if (session.status !== "open") throw new ApiError(400, "invalid_request_error", "", `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of ${session.status}.`);
        session.status = "expired";
      }
      return this.sessionJson(session, base);
    }
    if (resource === "subscriptions" && second) {
      const subscription = this.state.subscriptions[second];
      if (!subscription) throw missing("subscription", second);
      // Months that have really passed count too, not only those moved ahead on the account page.
      while (subscription.status !== "canceled" && subscription.end * 1000 <= Date.now()) this.renew(subscription);
      if (method === "POST") {
        const price = text(form(form(body.items)["0"]).price);
        if (price && !priceOf(price)) throw missing("price", price);
        if (price && body.proration_behavior === "always_invoice" && !this.state.customers[subscription.customer]!.cardWorks) {
          throw new ApiError(402, "card_error", "card_declined", "Your card was declined.");
        }
        if (price) subscription.price = price;
        if (body.cancel_at_period_end) subscription.cancel_at_period_end = body.cancel_at_period_end === "true";
        this.tell("updated", subscription.id);
      }
      return this.subscriptionJson(subscription);
    }
    if (resource === "billing_portal" && second === "sessions" && method === "POST") {
      const customer = text(body.customer);
      if (!this.state.customers[customer]) throw missing("customer", customer);
      return { id: id("bps"), object: "billing_portal.session", livemode: false, customer, return_url: text(body.return_url), url: `${base}/account/${customer}?${new URLSearchParams({ back: text(body.return_url) })}` };
    }
    throw new ApiError(404, "invalid_request_error", "", `Unrecognized request URL (${method}: ${url.pathname}). The stand-in knows only what the app uses.`);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // The host the browser used, so that the pages also work through a published container port.
    const base = `http://${request.headers.host ?? "localhost"}`;
    const url = new URL(request.url ?? "/", base);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const json = (status: number, value: unknown) => response.writeHead(status, { "Content-Type": "application/json", "Request-Id": id("req") }).end(JSON.stringify(value));
    try {
      if (url.pathname.startsWith("/v1/")) {
        if (request.headers.authorization !== `Bearer ${this.options.key}`) throw new ApiError(401, "invalid_request_error", "", "Invalid API key.");
        // The same key gives the same answer, as at Stripe.
        const once = request.headers["idempotency-key"];
        const key = typeof once === "string" ? `${url.pathname} ${once}` : undefined;
        const known = key ? this.state.once[key] : undefined;
        if (known) return void json(200, JSON.parse(known));
        const answer = this.api(request.method ?? "GET", url, readForm(raw), process.env.PAYMENTS_PUBLIC_URL ?? base);
        if (key && !key.includes("stripe-node-retry")) this.state.once[key] = JSON.stringify(answer);
        if (request.method !== "GET") this.save();
        return void json(200, answer);
      }
      this.page(request, response, url, new URLSearchParams(raw));
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const { status, type, code, message } = error;
      json(status, { error: { type, code: code || undefined, message } });
    }
  }

  // --- The pages ------------------------------------------------------------------------------------------

  private page(request: IncomingMessage, response: ServerResponse, url: URL, body: URLSearchParams): void {
    const [, kind, which = ""] = url.pathname.split("/");
    const show = (title: string, content: string, status = 200) =>
      response
        .writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer" })
        .end(html(title, content));
    const go = (to: string) => response.writeHead(303, { Location: to }).end();

    const session = kind === "pay" ? this.state.sessions[which] : undefined;
    if (session) {
      const price = priceOf(session.price);
      if (session.status !== "open") return void show("This page is closed", `<p>It was paid or replaced by a newer one.</p><p><a href="${escape(session.cancel_url)}">Back to Factseam</a></p>`, 410);
      let declined = "";
      if (request.method === "POST") {
        if (body.get("card") === "cancel") return void go(session.cancel_url);
        const result = this.pay(which, body.get("card") === "works");
        if ("to" in result) return void go(result.to);
        declined = `<p class="problem" role="alert">The card was declined. Nothing was paid.</p>`;
      }
      return void show(
        "Test payment",
        `<p>You are buying <strong>${price.name}</strong>: ${price.credits.toLocaleString("en-US")} credits a month for <strong>$${price.unit_amount / 100}</strong> a month.</p>
         ${declined}
         <form method="post">
           <button name="card" value="works">Pay with a card that works</button>
           <button name="card" value="declined" class="quiet">Pay with a card that is declined</button>
           <button name="card" value="cancel" class="quiet">Go back without paying</button>
         </form>`,
      );
    }
    const customer = kind === "account" ? this.state.customers[which] : undefined;
    if (customer) {
      if (request.method === "POST") {
        this.act(which, body.get("do") ?? "");
        return void go(url.pathname + url.search);
      }
      const subscription = Object.values(this.state.subscriptions).findLast((item) => item.customer === which);
      const back = url.searchParams.get("back") ?? "";
      const date = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
      const button = (value: string, label: string) => `<button name="do" value="${value}" class="quiet">${label}</button>`;
      return void show(
        "Test account",
        `<dl><dt>Customer</dt><dd>${escape(customer.name)}</dd>
         <dt>Card</dt><dd>${customer.cardWorks ? "works" : "is declined"}</dd>
         <dt>Subscription</dt><dd>${subscription ? `${priceOf(subscription.price).name}, ${subscription.status}${subscription.cancel_at_period_end ? ", ends with this period" : ""}` : "none"}</dd>
         ${subscription ? `<dt>Period</dt><dd>${date(subscription.start)} to ${date(subscription.end)}</dd>` : ""}</dl>
         <form method="post">
           ${customer.cardWorks ? button("card-fails", "Let the card fail from now on") : button("card-works", "Use a card that works")}
           ${subscription && subscription.status !== "canceled" ? button("next-month", "Move one month ahead") : ""}
           ${subscription && subscription.status !== "canceled" ? (subscription.cancel_at_period_end ? button("keep", "Keep the subscription") : button("cancel", "Cancel at the end of the period")) : ""}
         </form>
         ${/^https?:\/\//.test(back) ? `<p><a href="${escape(back)}">Back to Factseam</a></p>` : ""}`,
      );
    }
    if (url.pathname === "/") return void show("Payment stand-in", "<p>This stands in for the payment provider while Factseam runs without a test key. There is nothing to do on this page.</p>");
    show("Not found", "<p>There is nothing here.</p>", 404);
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);
const html = (title: string, content: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>
body{margin:0;background:#fff;color:#1d1d1b;font:17px/1.5 "Helvetica Neue",Arial,sans-serif}
.note{background:#ffe9a8;padding:.6rem 1.25rem;border-bottom:1px solid #d9bd62}
main{max-width:32rem;margin:3rem auto;padding:0 1.25rem}
h1{font-size:1.6rem;margin:0 0 1rem}
form{display:grid;gap:.75rem;margin:1.75rem 0}
button{font:inherit;font-weight:600;padding:.7rem 1rem;border:2px solid #1d1d1b;background:#1d1d1b;color:#fff;cursor:pointer;text-align:left}
button.quiet{background:#fff;color:#1d1d1b}
button:focus-visible,a:focus-visible{outline:3px solid #d9a400;outline-offset:2px}
.problem{border-left:4px solid #b3261e;padding-left:.75rem}
dl{display:grid;grid-template-columns:8rem 1fr;gap:.35rem 1rem}dt{color:#5d5c57}dd{margin:0}a{color:inherit}
</style>
<div class="note">Local test page. It is not a real payment provider, asks for no card and moves no money.</div>
<main><h1>${title}</h1>${content}</main></html>`;
