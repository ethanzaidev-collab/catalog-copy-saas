/** The public API as a program sees it: real requests to the route handlers, with a key. */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { GET as approved } from "@/app/api/v1/copy/[sku]/route";
import { POST as check } from "@/app/api/v1/check/route";
import { POST as webhook } from "@/app/api/webhooks/payments/route";
import { closeDatabase } from "@/server/db";
import { operations } from "@/server/operations";
import { EVERYONE, executeInTeam, executeWithKey, outside, teamOperation, type TeamOperation } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { admin, buildWorld, fingerprint, type World } from "../support/world";

let world: World;
let other: World;
beforeAll(async () => {
  world = await buildWorld("API");
  other = await buildWorld("FOREIGN");
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const ask = async (body: unknown, headers: Record<string, string> = bearer(world.key)) => {
  const response = await check(new Request("http://factseam.example/api/v1/check", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
  return { status: response.status, body: (await response.json()) as { message?: string; rules: object; findings: { words: string; part: string }[] } };
};
const fetchCopy = async (sku: string, headers: Record<string, string> = bearer(world.key)) => {
  const response = await approved(new Request(`http://factseam.example/api/v1/copy/${encodeURIComponent(sku)}`, { headers }), { params: Promise.resolve({ sku }) });
  return { status: response.status, body: (await response.json()) as { approved: { title: string }[] } };
};
const MUG = { product: { name: "Mug", attributes: { Material: "Cork", Capacity: "300 ml" } } };

describe("the key", () => {
  test("without one, or with a wrong one, nothing is answered", async () => {
    const wrong = [{}, bearer(""), bearer("fsk_"), bearer(`fsk_${"a".repeat(32)}`), { authorization: world.key }, bearer(world.key.slice(0, -1)), bearer(world.key.toUpperCase()), { authorization: `Basic ${world.key}` }];
    for (const headers of wrong as Record<string, string>[]) {
      expect((await ask({ ...MUG, copy: { title: "Mug" } }, headers)).status, JSON.stringify(headers)).toBe(401);
      expect((await fetchCopy("API-3", headers)).status).toBe(401);
    }
  });

  test("an invented one leaves nothing behind", async () => {
    const rows = () => admin(async (client) => (await client.query("select 1 from app.rate_limits")).rows.length);
    const before = await rows();
    for (let n = 0; n < 5; n++) await fetchCopy("API-3", bearer(`fsk_${crypto.randomUUID().replaceAll("-", "")}`));
    expect(await rows()).toBe(before);
  });

  test("stops working when it is revoked", async () => {
    const { id, key } = await executeInTeam(operations.createKey, world.people.owner, world.slug, { name: "Short-lived" });
    expect((await fetchCopy("API-3", bearer(key))).status).toBe(200);
    await executeInTeam(operations.revokeKey, world.people.owner, world.slug, { keyId: id });
    expect((await fetchCopy("API-3", bearer(key))).status).toBe(401);
  });

  test("is stored as a hash only, and shown by its first letters", async () => {
    const everything = await admin(async (client) => (await client.query<{ line: string }>("select t::text as line from app.api_keys t where team_id = $1", [world.teamId])).rows.map((row) => row.line).join());
    expect(everything).not.toContain(world.key);
    const [shown] = await executeInTeam(operations.listKeys, world.people.owner, world.slug, {});
    expect(JSON.stringify(shown)).not.toContain(world.key.slice(9));
  });

  test("opens its own team only", async () => {
    expect((await fetchCopy("API-3")).body.approved).toHaveLength(1);
    expect((await fetchCopy("FOREIGN-3")).status).toBe(404);
    expect((await fetchCopy("FOREIGN-3", bearer(other.key))).status).toBe(200);
  });

  test("reaches only what is marked for it", async () => {
    await expect(executeWithKey(operations.deleteTeam, `Bearer ${world.key}`, { confirm: world.name })).rejects.toThrow("team.delete is not part of the API");
    await expect(executeWithKey(operations.listItems, `Bearer ${world.key}`, { batchId: world.batchId })).rejects.toThrow("not part of the API");
    // A key acts as a reviewer. Marking an operation of editors or owners for the API by mistake opens nothing.
    for (const operation of [operations.createKey, operations.pauseBatch]) {
      await expect(executeWithKey({ ...operation, api: true } as TeamOperation, `Bearer ${world.key}`, {})).rejects.toThrow("not part of the API");
    }
    // Nor what ends its transaction and comes back for another one: there a person is asked again who they are, and a key was asked once.
    const away = teamOperation({ name: "test.away", roles: EVERYONE, api: true, input: z.strictObject({}), run: async () => outside(async () => "done") });
    await expect(executeWithKey(away, `Bearer ${world.key}`, {})).rejects.toThrow("leaves its transaction");
  });

  test("more than 120 uses in a minute are refused, and another key is not affected", async () => {
    const { key } = await executeInTeam(operations.createKey, world.people.owner, world.slug, { name: "Busy" });
    const statuses: number[] = [];
    // Two windows could be touched if the minute ends in between, so there are enough for both.
    for (let round = 0; round < 13; round++) statuses.push(...(await Promise.all(Array.from({ length: 20 }, () => fetchCopy("API-3", bearer(key))))).map((answer) => answer.status));
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThanOrEqual(120);
    expect((await fetchCopy("API-3")).status).toBe(200);
  });
});

describe("checking copy", () => {
  test("finds what the data does not say, with the words and the reason, and stores nothing", async () => {
    const before = await fingerprint(world.teamId);
    const { status, body } = await ask({ ...MUG, copy: { title: "Cork mug", bullets: ["Holds 300 ml.", "Holds 500 ml."], description: "Made of cork. Fully waterproof." } });
    expect(status).toBe(200);
    expect(body).toMatchObject({ clean: false, rules: { name: "Marketplace listing", version: 1 }, limits: [{ message: "Marketplace listing needs at least 3 bullets." }] });
    expect(body.findings.map(({ part, words }) => [part, words])).toEqual([["bullets.1", "500 ml"], ["description.1", "Fully"], ["description.1", "waterproof"]]);
    // Only the time the key was last used has changed.
    const rest = (text: string) => text.replace(/api_keys:\w+/, "");
    expect(rest(await fingerprint(world.teamId))).toBe(rest(before));
  });

  test("takes the rule set by name and says so when there is none", async () => {
    expect((await ask({ rules: "own STOREFRONT", ...MUG, copy: { title: "Mug" } })).body.rules).toEqual({ name: "Own storefront", version: 1 });
    expect((await ask({ rules: "Nope", ...MUG, copy: { title: "Mug" } })).status).toBe(400);
  });

  test.each([
    ["not JSON", "{"],
    ["an empty body", ""],
    ["a list", []],
    ["no copy", MUG],
    ["an unknown field", { ...MUG, copy: { title: "Mug" }, teamId: "x" }],
    ["a number where a text belongs", { ...MUG, copy: { title: 5 } }],
    ["a text that is too long", { ...MUG, copy: { title: "x".repeat(5001) } }],
    ["a body that is too long", "x".repeat(200_001)],
  ])("%s is turned down with a message", async (_, body) => {
    const answer = await ask(body);
    expect(answer.status).toBe(400);
    expect(answer.body.message).toEqual(expect.any(String));
  });

  test("a body without a length is cut off all the same", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 10_000;
        controller.enqueue(new Uint8Array(10_000).fill(120));
      },
    });
    const request = () => ({ method: "POST", headers: bearer(world.key), body: endless, duplex: "half" }) as RequestInit;
    expect((await check(new Request("http://factseam.example/api/v1/check", request()))).status).toBe(400);
    expect(sent).toBeLessThan(400_000);
  });
});

test("the webhook refuses what is unsigned or too large before anything else", async () => {
  const send = (body: string, headers: Record<string, string> = {}) => webhook(new Request("http://factseam.example/api/webhooks/payments", { method: "POST", headers, body }));
  expect((await send("{}")).status).toBe(400);
  expect((await send("{}", { "stripe-signature": "t=1,v1=0" })).status).toBe(400);
  expect((await send("x".repeat(100_001))).status).toBe(413);
});
