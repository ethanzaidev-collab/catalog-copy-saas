/** Money and credits: what the provider says, in every order it may say it, and what a batch does when the credits run out. */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";
import { PLANS } from "@/core/plans";
import { receiveNotice, syncSubscription, syncTeam } from "@/server/billing";
import { housekeeping } from "@/server/chores";
import { closeDatabase, withScope } from "@/server/db";
import { charge } from "@/server/credits";
import { OperationError } from "@/server/errors";
import { operations } from "@/server/operations";
import { BILLING } from "@/server/operations/billing";
import { executeAsPerson, executeInTeam } from "@/server/operations/core";
import { stripe } from "@/server/payments";
import { closeQueue } from "@/server/queue";
import { giveUp, writeItem } from "@/server/writing";
import { provider } from "../support/standins";
import { admin, buildWorld, HONEST, itemsOf, startBatch, writerOf, type World } from "../support/world";

let world: World;
beforeEach(async () => {
  world = await buildWorld("PAY");
  provider.sent.length = 0;
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const owner = () => world.people.owner;
const usage = () => executeInTeam(operations.getUsage, owner(), world.slug, {});
const choose = (plan: "free" | "studio" | "catalog") => executeInTeam(operations.choosePlan, owner(), world.slug, { plan });
const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const row = async <Row extends object>(text: string, values: unknown[]) => (await admin(async (client) => (await client.query<Row>(text, values)).rows))[0];
const billing = () => row<{ customer_id: string; subscription_id: string; checkout_id: string | null; busy_until: Date | null }>("select * from app.subscriptions where team_id = $1", [world.teamId]);

/** Hands every event over that the provider has sent since the last call, and does the work that follows. */
async function hear(events = provider.sent.splice(0)): Promise<void> {
  for (const { body } of events) {
    expect((await receiveNotice(body, provider.sign(body))).status).toBe(200);
    const { id, related_object: about } = JSON.parse(body) as { id: string; related_object: { id: string } };
    await syncSubscription(about.id, id);
  }
}
async function subscribe(plan: "studio" | "catalog" = "studio"): Promise<string> {
  const { checkout } = await choose(plan);
  provider.pay(checkout!.split("/").at(-1)!, true);
  await hear();
  return (await billing())!.subscription_id;
}
/** Leaves the team with this many credits in the current period. */
const leave = (left: number) => admin((client) => client.query("update app.usage_periods set used = allowance - $2 where team_id = $1", [world.teamId, left]));
const counted = async () => {
  const found = await row<{ used: number; rows: number }>(
    "select u.used, (select count(*)::int from app.credits c where c.team_id = u.team_id and c.period_start = u.period_start and c.returned_at is null) as rows from app.usage_periods u where u.team_id = $1 order by u.period_start desc limit 1",
    [world.teamId],
  );
  return [found!.used, found!.rows];
};

describe("the messages of the provider", () => {
  test("a wrong, missing, old or foreign signature is refused, and nothing is stored", async () => {
    await subscribe();
    provider.act((await billing())!.customer_id, "next-month");
    const { body } = provider.sent[0]!;
    const now = Math.floor(Date.now() / 1000);
    const forged = [
      null,
      "",
      "t=1,v1=00",
      provider.sign(`${body} `),
      provider.sign(body, now, "whsec_somebody_elses_secret_0123"),
      provider.sign(body, now - 301),
      // Stripe's own word for "not for real" must not count as a signature.
      provider.sign(body).replace("v1=", "v0="),
    ];
    for (const signature of forged) expect((await receiveNotice(body, signature)).status, String(signature)).toBe(400);
    expect((await receiveNotice("{}", provider.sign("{}"))).status).toBe(400);
    expect(await row("select 1 from app.payment_events where id = $1", [(JSON.parse(body) as { id: string }).id])).toBeUndefined();
    expect((await receiveNotice(body, provider.sign(body, now - 200))).status).toBe(200);
  });

  test("live mode is refused even with a good signature", async () => {
    const body = JSON.stringify({ id: "evt_live", object: "v2.core.event", type: "v1.customer.subscription.updated", livemode: true, created: new Date().toISOString(), related_object: { id: "sub_1", type: "subscription", url: "/v1/subscriptions/sub_1" } });
    expect(await receiveNotice(body, provider.sign(body))).toEqual({ status: 400, message: "Live mode is not supported." });
  });

  test("the same message twice, also at the same moment, makes one job", async () => {
    await subscribe();
    provider.act((await billing())!.customer_id, "cancel");
    const { body } = provider.sent[0]!;
    const { id } = JSON.parse(body) as { id: string };
    const answers = await Promise.all([1, 2, 3].map(() => receiveNotice(body, provider.sign(body))));
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    const jobs = await row<{ value: number }>("select count(*)::int as value from pgboss.job where name = 'sync-billing' and data ->> 'eventId' = $1", [id]);
    expect(jobs!.value).toBe(1);
  });

  test("messages in the wrong order lead to the same state", async () => {
    const id = await subscribe();
    const { customer_id: customer } = (await billing())!;
    provider.act(customer, "cancel");
    provider.act(customer, "keep");
    provider.act(customer, "card-fails");
    provider.act(customer, "next-month");
    provider.act(customer, "card-works");
    const events = provider.sent.splice(0);
    expect(events.length).toBe(4);
    await hear(events.toReversed());
    expect(await usage()).toMatchObject({ plan: { id: "studio" }, paymentMissing: false, endsWithPeriod: false });
    expect((await billing())!.subscription_id).toBe(id);
  });

  test("an answer that was read first and arrives last does not overwrite a newer one", async () => {
    const id = await subscribe();
    const client = stripe();
    const { retrieve } = client.subscriptions;
    let read = () => {};
    const hasRead = new Promise<void>((resolve) => (read = resolve));
    let calls = 0;
    client.subscriptions.retrieve = (async (which: string) => {
      const answer = await retrieve.call(client.subscriptions, which);
      if (++calls === 1) {
        read();
        // Long enough for the second one to overtake, if nothing stops it.
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return answer;
    }) as unknown as typeof retrieve;
    try {
      const slow = syncSubscription(id);
      await hasRead;
      provider.act((await billing())!.customer_id, "cancel");
      await Promise.all([slow, syncSubscription(id)]);
    } finally {
      client.subscriptions.retrieve = retrieve;
    }
    expect(calls).toBe(2);
    expect((await usage()).endsWithPeriod).toBe(true);
  });

  test("something this app has no use for is accepted and put aside", async () => {
    const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "v2.core.event", type: "v1.customer.created", livemode: false, created: new Date().toISOString(), related_object: { id: "cus_1", type: "customer", url: "/v1/customers/cus_1" } });
    expect((await receiveNotice(body, provider.sign(body))).status).toBe(200);
    expect(await row("select outcome from app.payment_events where id = $1", [(JSON.parse(body) as { id: string }).id])).toEqual({ outcome: "nothing to do" });
  });
});

describe("whose subscription is it", () => {
  test("a subscription that names this team but belongs to another customer changes nothing", async () => {
    const other = await buildWorld("RICH");
    const { checkout } = await executeInTeam(operations.choosePlan, other.people.owner, other.slug, { plan: "catalog" });
    provider.pay(checkout!.split("/").at(-1)!, true);
    const { related_object: about } = JSON.parse(provider.sent[0]!.body) as { related_object: { id: string } };
    // Somebody writes our team into the metadata of the subscription they pay for.
    const state = (provider as unknown as { state: { subscriptions: Record<string, { metadata: Record<string, string> }> } }).state;
    state.subscriptions[about.id]!.metadata = { team_id: world.teamId };
    expect(await syncSubscription(about.id)).toMatch(/another customer/);
    expect((await usage()).plan.id).toBe("free");
  });

  test("ids that make no sense are answered without a change", async () => {
    expect(await syncSubscription("sub_unknown")).toMatch(/does not know/);
    expect(await syncTeam(world.teamId)).toBe("nothing to look up");
  });

  test("the plan comes from the price that was paid for, not from what was asked", async () => {
    const id = await subscribe("studio");
    const state = (provider as unknown as { state: { subscriptions: Record<string, { price: string }> } }).state;
    expect(state.subscriptions[id]!.price).toBe("price_studio");
    for (const plan of ["enterprise", "", "price_catalog", "__proto__"]) expect(await code(choose(plan as "studio"))).toBe("invalid");
    expect(await code(executeInTeam(operations.choosePlan, owner(), world.slug, { plan: "studio", price: 1 } as never))).toBe("invalid");
  });
});

describe("buying and changing", () => {
  test("paying brings the credits of the plan; a declined card brings nothing", async () => {
    const { checkout } = await choose("studio");
    expect(provider.pay(checkout!.split("/").at(-1)!, false)).toEqual({ declined: true });
    expect(provider.sent).toEqual([]);
    expect((await usage()).allowance).toBe(PLANS.free.credits);
    provider.pay(checkout!.split("/").at(-1)!, true);
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "studio" }, allowance: 1000, used: 0, bought: { id: "studio" } });
  });

  test("a second checkout page closes the first, so nobody pays twice", async () => {
    const first = (await choose("studio")).checkout!;
    const second = (await choose("catalog")).checkout!;
    expect(first).not.toBe(second);
    expect(() => provider.pay(first.split("/").at(-1)!, true)).toThrow(/no longer open/);
    provider.pay(second.split("/").at(-1)!, true);
    await hear();
    expect((await usage()).plan.id).toBe("catalog");
  });

  test("coming back before the message does: asking the provider finds the payment", async () => {
    const { checkout } = await choose("studio");
    provider.pay(checkout!.split("/").at(-1)!, true);
    expect(await syncTeam(world.teamId)).toMatch(/^stored: studio, active/);
    expect((await usage()).plan.id).toBe("studio");
  });

  test("a larger plan counts at once and keeps what was used", async () => {
    await subscribe("studio");
    await leave(10);
    expect((await choose("catalog")).checkout).toBeNull();
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "catalog" }, used: 990, allowance: 6000 });
  });

  test("a larger plan the card does not cover changes nothing", async () => {
    await subscribe("studio");
    provider.act((await billing())!.customer_id, "card-fails");
    const refused = await choose("catalog").catch((error: Error) => error.message);
    expect(refused).toBe("The payment did not go through: Your card was declined. Your plan is unchanged.");
    await hear();
    expect((await usage()).plan.id).toBe("studio");
  });

  test("a smaller plan leaves the credits that were paid for until the period ends", async () => {
    await subscribe("catalog");
    await choose("studio");
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "studio" }, allowance: 6000 });
    provider.act((await billing())!.customer_id, "next-month");
    await hear();
    expect(await usage()).toMatchObject({ allowance: 1000, used: 0 });
  });

  test("ending the plan keeps it until the period ends, and it can be taken back", async () => {
    await subscribe();
    await choose("free");
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "studio" }, endsWithPeriod: true });
    await choose("studio");
    await hear();
    expect((await usage()).endsWithPeriod).toBe(false);
    await choose("free");
    provider.act((await billing())!.customer_id, "next-month");
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "free" }, bought: null });
  });

  test("a renewal that is not paid gives the free allowance, and the full one once it is", async () => {
    await subscribe();
    const { customer_id: customer } = (await billing())!;
    provider.act(customer, "card-fails");
    provider.act(customer, "next-month");
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "free" }, allowance: PLANS.free.credits, bought: { id: "studio" }, paymentMissing: true });
    expect(await code(choose("catalog"))).toBe("invalid");
    provider.act(customer, "card-works");
    await hear();
    expect(await usage()).toMatchObject({ plan: { id: "studio" }, allowance: 1000, paymentMissing: false });
  });

  test("a new subscription after an old one: late news about the old one is ignored", async () => {
    const old = await subscribe();
    await choose("free");
    provider.act((await billing())!.customer_id, "next-month");
    await hear();
    const next = await subscribe("catalog");
    expect(next).not.toBe(old);
    expect(await syncSubscription(old)).toMatch(/older subscription/);
    expect((await usage()).plan.id).toBe("catalog");
  });
});

describe("calls to the provider", () => {
  const client = stripe();
  type Call = (...input: unknown[]) => Promise<unknown>;
  const restore: (() => void)[] = [];
  /** Puts something else in the place of one call of the library until the test is over. */
  function instead<Resource extends object>(resource: Resource, name: keyof Resource, make: (real: Call) => Call): void {
    const real = resource[name];
    resource[name] = make((real as Call).bind(resource)) as Resource[keyof Resource];
    restore.push(() => (resource[name] = real));
  }
  afterEach(() => {
    restore.splice(0).forEach((undo) => undo());
    BILLING.patience = 45_000;
  });
  const openTransactions = async () =>
    (await row<{ open: number }>("select count(*)::int as open from pg_stat_activity where application_name = 'factseam' and xact_start is not null and pid <> pg_backend_pid()", []))!.open;
  const holdUntil = (when: string) => admin((db) => db.query(`update app.subscriptions set busy_until = ${when} where team_id = $1`, [world.teamId]));
  type AtProvider = { customers: Record<string, { metadata: { team_id?: string } }>; sessions: Record<string, { status: string; customer: string }> };
  const atProvider = () => (provider as unknown as { state: AtProvider }).state;
  const openPages = async () => {
    const customer = (await billing())!.customer_id;
    return Object.values(atProvider().sessions).filter((session) => session.customer === customer && session.status === "open");
  };
  const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  test("no transaction is open while the provider is asked, whatever is asked", async () => {
    const seen: Record<string, number> = {};
    const watch = <Resource extends object>(label: string, resource: Resource, name: keyof Resource) =>
      instead(resource, name, (real) => async (...input) => {
        seen[label] = Math.max(seen[label] ?? 0, await openTransactions());
        return real(...input);
      });
    watch("new customer", client.customers, "create");
    watch("prices", client.prices, "list");
    watch("new page", client.checkout.sessions, "create");
    watch("page closed", client.checkout.sessions, "expire");
    watch("cards and invoices", client.billingPortal.sessions, "create");
    watch("customer forgotten", client.customers, "del");
    // A team that has never bought anything: the one from buildWorld has a customer already.
    const fresh = await executeAsPerson(operations.createTeam, owner(), { personName: "PAY owner", teamName: `PAY fresh ${crypto.randomUUID().slice(0, 8)}` });
    const first = await executeInTeam(operations.choosePlan, owner(), fresh.slug, { plan: "studio" });
    await executeInTeam(operations.choosePlan, owner(), fresh.slug, { plan: "catalog" });
    await executeInTeam(operations.manageBilling, owner(), fresh.slug, {});
    expect(first.checkout).toMatch(/^http/);
    const name = (await row<{ name: string }>("select name from app.teams where slug = $1", [fresh.slug]))!.name;
    await executeInTeam(operations.deleteTeam, owner(), fresh.slug, { confirm: name });
    expect(seen).toEqual({ "new customer": 0, prices: 0, "new page": 0, "page closed": 0, "cards and invoices": 0, "customer forgotten": 0 });

    // And with a subscription that runs: reading it and changing it.
    await subscribe("studio");
    const running: number[] = [];
    for (const call of ["retrieve", "update"] as const) {
      instead(client.subscriptions, call, (real) => async (...input) => {
        running.push(await openTransactions());
        return real(...input);
      });
    }
    await choose("catalog");
    expect(running.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...running)).toBe(0);
  });

  test("two owners choosing at the same moment: one page is opened, and the other owner is told to wait", async () => {
    let pages = 0;
    instead(client.checkout.sessions, "create", (real) => async (...input) => {
      pages++;
      await wait(200);
      return real(...input);
    });
    const said = (work: Promise<unknown>) => work.then(() => "allowed", (error: Error) => error.message);
    const both = await Promise.all([said(choose("studio")), said(executeInTeam(operations.choosePlan, world.coOwner, world.slug, { plan: "catalog" }))]);
    expect(both.sort()).toEqual(["The plan of this team is being changed at this moment. Try again in a minute or two.", "allowed"]);
    // The one who was told to wait has not been to the provider at all.
    expect(pages).toBe(1);
    expect(await openPages()).toHaveLength(1);
    // Once it is done, the next one may.
    expect(await code(executeInTeam(operations.choosePlan, world.coOwner, world.slug, { plan: "catalog" }))).toBe("allowed");
    expect(await openPages()).toHaveLength(1);
  });

  test("a change that was cut off keeps others out for a while, and not for good", async () => {
    await holdUntil("now() + interval '1 minute'");
    const before = await billing();
    expect(await choose("catalog").catch((error: Error) => error.message)).toMatch(/is being changed at this moment/);
    expect(await code(executeInTeam(operations.deleteTeam, owner(), world.slug, { confirm: world.name }))).toBe("conflict");
    expect(await billing()).toEqual(before);
    await holdUntil("now() - interval '1 second'");
    expect(await code(choose("catalog"))).toBe("allowed");
    expect((await billing())!.busy_until).toBeNull();
  });

  test("whoever took so long that somebody else has begun stores nothing, and the page they opened is closed", async () => {
    let opened = "";
    instead(client.checkout.sessions, "create", (real) => async (...input) => {
      const session = (await real(...input)) as { id: string };
      opened = session.id;
      // Two minutes have passed, and another owner has started.
      await holdUntil("now() + interval '5 minutes'");
      return session;
    });
    const before = (await billing())!.checkout_id;
    expect(await choose("catalog").catch((error: Error) => error.message)).toMatch(/somebody else has changed the plan in the meantime/);
    expect(atProvider().sessions[opened]!.status).toBe("expired");
    expect(await billing()).toMatchObject({ checkout_id: before });
    // The other one's note is still there.
    expect((await billing())!.busy_until).not.toBeNull();
  });

  test("a provider that does not answer: the customer is kept, nothing else, and the next try goes through", async () => {
    const fresh = await executeAsPerson(operations.createTeam, owner(), { personName: "PAY owner", teamName: `PAY down ${crypto.randomUUID().slice(0, 8)}` });
    const stored = () => row<{ team_id: string; customer_id: string | null; checkout_id: string | null; busy_until: Date | null }>("select s.* from app.subscriptions s join app.teams t on t.id = s.team_id where t.slug = $1", [fresh.slug]);
    instead(client.checkout.sessions, "create", () => () => Promise.reject(new Error("no answer")));
    expect(await code(executeInTeam(operations.choosePlan, owner(), fresh.slug, { plan: "studio" }))).toBe("conflict");
    const after = (await stored())!;
    expect(after).toMatchObject({ customer_id: expect.stringMatching(/^cus_/), checkout_id: null, busy_until: null });
    restore.splice(0).forEach((undo) => undo());
    const { checkout } = await executeInTeam(operations.choosePlan, owner(), fresh.slug, { plan: "studio" });
    expect(checkout).toMatch(/^http/);
    expect((await stored())!.customer_id).toBe(after.customer_id);
    expect(Object.values(atProvider().customers).filter((customer) => customer.metadata.team_id === after.team_id)).toHaveLength(1);
  });

  test("a provider that takes too long is not waited for, and the note stays until the call must be over", async () => {
    BILLING.patience = 100;
    let asked = 0;
    instead(client.checkout.sessions, "expire", (real) => async (...input) => {
      asked++;
      await wait(1_500);
      return real(...input);
    });
    instead(client.checkout.sessions, "create", (real) => async (...input) => {
      asked++;
      return real(...input);
    });
    const started = Date.now();
    expect(await code(choose("catalog"))).toBe("conflict");
    // Far sooner than the provider answered. The margin is for a machine that is busy with other things.
    expect(Date.now() - started).toBeLessThan(1_200);
    expect((await billing())!.busy_until).not.toBeNull();
    await wait(1_700);
    // Nothing was begun after time was up.
    expect(asked).toBe(1);
    expect(await code(choose("catalog"))).toBe("conflict");
  });

  test("choosing plans has an end, for one person", async () => {
    // buildWorld has chosen once for this owner.
    for (let round = 0; round < 19; round++) expect(await code(choose(round % 2 ? "studio" : "catalog")), String(round)).toBe("allowed");
    expect(await choose("studio").catch((error: Error) => error.message)).toMatch(/20 times in this hour/);
    expect(await code(executeInTeam(operations.choosePlan, world.coOwner, world.slug, { plan: "studio" }))).toBe("allowed");
  });
});

describe("credits", () => {
  const write = (itemId: string) => writeItem({ teamId: world.teamId, itemId }, writerOf(HONEST));
  const batch = (batchId: string) => executeInTeam(operations.getBatch, owner(), world.slug, { batchId });

  test("run out in the middle of a batch: it stops, nothing is lost, and new ones let it go on", async () => {
    const batchId = await startBatch(world.slug, owner(), world.importId);
    const ids = await itemsOf(batchId);
    await leave(1);
    expect(await write(ids[0]!)).toBe("written");
    expect(await write(ids[1]!)).toBe("skipped");
    expect(await write(ids[2]!)).toBe("skipped");
    expect(await batch(batchId)).toMatchObject({ status: "paused", pauseReason: "credits", creditsLeft: 0, counts: { ready: 1, queued: 2, failed: 0 } });
    expect((await usage()).stoppedBatches).toBe(1);
    expect(await code(executeInTeam(operations.resumeBatch, owner(), world.slug, { batchId }))).toBe("invalid");

    await subscribe();
    expect((await batch(batchId)).status).toBe("running");
    const jobs = await row<{ value: number }>("select count(*)::int as value from pgboss.job where name = 'write-copy' and data ->> 'itemId' = any($1)", [ids.slice(1)]);
    // One when the batch started and one when it went on, for each of the two.
    expect(jobs!.value).toBe(4);
    expect([await write(ids[1]!), await write(ids[2]!)]).toEqual(["written", "written"]);
    expect(await batch(batchId)).toMatchObject({ status: "finished", counts: { ready: 3 } });
    expect(await usage()).toMatchObject({ used: 2, allowance: 1000 });
  });

  test("many workers at once never take more than there is", async () => {
    const batchIds = await Promise.all([1, 2, 3].map(() => startBatch(world.slug, owner(), world.importId)));
    const ids = (await Promise.all(batchIds.map(itemsOf))).flat();
    await leave(4);
    const outcomes = await Promise.all(ids.map(write));
    expect(ids).toHaveLength(9);
    expect(outcomes.filter((outcome) => outcome === "written")).toHaveLength(4);
    expect((await usage()).left).toBe(0);
  });

  test("a job that runs again is not charged again, and the count matches the list", async () => {
    const batchId = await startBatch(world.slug, owner(), world.importId);
    const [first] = await itemsOf(batchId);
    const before = await counted();
    expect(before[0]).toBe(before[1]);
    const broken = { ...writerOf(HONEST), write: async () => Promise.reject(new Error("no answer")) };
    for (let attempt = 0; attempt < 3; attempt++) await writeItem({ teamId: world.teamId, itemId: first! }, broken).catch(() => {});
    expect(await counted()).toEqual([before[0]! + 1, before[1]! + 1]);
    await write(first!);
    expect(await counted()).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  test("a product that could not be written gives its credit back, once", async () => {
    const batchId = await startBatch(world.slug, owner(), world.importId);
    const [first] = await itemsOf(batchId);
    const before = await counted();
    const job = { teamId: world.teamId, itemId: first! };
    await writeItem(job, { ...writerOf(HONEST), write: async () => Promise.reject(new Error("no answer")) }).catch(() => {});
    await giveUp(job, "no answer");
    await giveUp(job, "no answer");
    expect(await counted()).toEqual(before);
    await executeInTeam(operations.retryBatch, owner(), world.slug, { batchId });
    // The second time it is given up before anybody took it, so there is nothing to give back.
    await giveUp(job, "interrupted");
    expect(await counted()).toEqual(before);
    await executeInTeam(operations.retryBatch, owner(), world.slug, { batchId });
    await write(first!);
    expect(await counted()).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  test("checking the shop's own copy is free", async () => {
    await leave(0);
    const batchId = await startBatch(world.slug, owner(), world.importId, "check");
    const [first] = await itemsOf(batchId);
    expect(await write(first!)).toBe("written");
  });

  test("the database itself refuses a count above the allowance", async () => {
    await expect(admin((client) => client.query("update app.usage_periods set used = allowance + 1 where team_id = $1", [world.teamId]))).rejects.toThrow(/check constraint/);
  });

  test("a payment that arrives while a worker finds nothing left does not leave the batch standing", async () => {
    for (let round = 0; round < 4; round++) {
      const fresh = await buildWorld("RACE");
      const batchId = await startBatch(fresh.slug, fresh.people.owner, fresh.importId);
      const ids = await itemsOf(batchId);
      await admin((client) => client.query("update app.usage_periods set used = allowance where team_id = $1", [fresh.teamId]));
      const { checkout } = await executeInTeam(operations.choosePlan, fresh.people.owner, fresh.slug, { plan: "studio" });
      provider.pay(checkout!.split("/").at(-1)!, true);
      const { related_object: about } = JSON.parse(provider.sent.at(-1)!.body) as { related_object: { id: string } };
      await Promise.all([...ids.map((itemId) => writeItem({ teamId: fresh.teamId, itemId }, writerOf(HONEST))), syncSubscription(about.id)]);
      const { status, pauseReason } = await executeInTeam(operations.getBatch, fresh.people.owner, fresh.slug, { batchId });
      expect([status, pauseReason]).not.toEqual(["paused", "credits"]);
    }
  });

  test("a new month brings new credits and sets waiting batches going", async () => {
    const batchId = await startBatch(world.slug, owner(), world.importId);
    const [first] = await itemsOf(batchId);
    await leave(0);
    await write(first!);
    expect((await batch(batchId)).pauseReason).toBe("credits");
    expect((await housekeeping()).resumed).toBe(0);
    // The period that is full becomes last month's.
    await admin(async (client) => {
      await client.query("begin");
      await client.query("set constraints all deferred");
      await client.query("insert into app.usage_periods select team_id, period_start - interval '1 month', allowance, used from app.usage_periods where team_id = $1", [world.teamId]);
      await client.query("update app.credits set period_start = period_start - interval '1 month' where team_id = $1", [world.teamId]);
      await client.query("delete from app.usage_periods where team_id = $1 and period_start = date_trunc('month', now() at time zone 'utc') at time zone 'utc'", [world.teamId]);
      await client.query("commit");
    });
    expect((await housekeeping()).resumed).toBeGreaterThan(0);
    expect((await batch(batchId)).status).toBe("running");
  });

  test("a renewal whose message never came is found by looking", async () => {
    await subscribe();
    provider.act((await billing())!.customer_id, "next-month");
    provider.sent.length = 0;
    await admin((client) => client.query("update app.subscriptions set period_end = now() - interval '1 hour' where team_id = $1", [world.teamId]));
    const before = (await usage()).periodStart;
    expect((await housekeeping()).synced).toBeGreaterThan(0);
    expect((await usage()).periodStart.getTime()).toBeGreaterThan(before.getTime());
  });

  test("one team that cannot be looked after does not hold up the others", async () => {
    const batchId = await startBatch(world.slug, owner(), world.importId);
    await leave(0);
    for (const itemId of await itemsOf(batchId)) await write(itemId);
    await admin((client) => client.query("update app.usage_periods set allowance = allowance + 1 where team_id = $1", [world.teamId]));
    const broken = await buildWorld("BROKEN");
    await admin((client) => client.query("update app.subscriptions set subscription_id = 'sub_' || substr(md5(team_id::text), 1, 10), status = 'active', plan = 'studio', period_start = now() - interval '2 months', period_end = now() - interval '1 month' where team_id = $1", [broken.teamId]));
    const client = stripe();
    const retrieve = client.subscriptions.retrieve;
    client.subscriptions.retrieve = (() => Promise.reject(new Error("no answer"))) as unknown as typeof retrieve;
    try {
      expect((await housekeeping()).resumed).toBeGreaterThan(0);
    } finally {
      client.subscriptions.retrieve = retrieve;
    }
    expect((await batch(batchId)).status).toBe("running");
  });

  test("one team cannot be charged from inside another", async () => {
    const other = await buildWorld("ELSE");
    const [theirs] = await itemsOf(other.pausedBatchId);
    await expect(withScope({ teamId: world.teamId }, (tx) => charge(tx, world.teamId, theirs!))).rejects.toThrow();
  });
});
