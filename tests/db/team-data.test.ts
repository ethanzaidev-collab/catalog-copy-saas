/** Taking the data along and having it deleted. Both are held against the list of tables in the database itself. */
import { getTableName } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { receiveNotice, syncSubscription } from "@/server/billing";
import { closeDatabase } from "@/server/db";
import { OperationError } from "@/server/errors";
import { operations } from "@/server/operations";
import { executeInTeam } from "@/server/operations/core";
import { TEAM_TABLES } from "@/server/operations/team-data";
import { closeQueue } from "@/server/queue";
import { provider } from "../support/standins";
import { admin, buildWorld, fingerprint, type World } from "../support/world";

let world: World;
beforeEach(async () => {
  world = await buildWorld("LEAVING");
  provider.sent.length = 0;
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const query = <Row extends object>(text: string, values: unknown[] = []) => admin(async (client) => (await client.query<Row>(text, values)).rows);
const remove = (confirm = world.name) => executeInTeam(operations.deleteTeam, world.people.owner, world.slug, { confirm });
const tablesWithTeams = async () =>
  (await query<{ name: string }>("select table_name as name from information_schema.columns where table_schema = 'app' and column_name = 'team_id' order by 1")).map((row) => row.name);
type State = { customers: Record<string, unknown>; sessions: Record<string, { status: string }>; subscriptions: Record<string, { status: string }> };
const atProvider = () => (provider as unknown as { state: State }).state;

async function pay(): Promise<string> {
  const { checkout } = await executeInTeam(operations.choosePlan, world.people.owner, world.slug, { plan: "studio" });
  provider.pay(checkout!.split("/").at(-1)!, true);
  const { related_object: about } = JSON.parse(provider.sent.at(-1)!.body) as { related_object: { id: string } };
  return about.id;
}

test("the list in the code names every table that has a team's data", async () => {
  expect(Object.values(TEAM_TABLES).map(getTableName).sort()).toEqual(await tablesWithTeams());
});

describe("the export", () => {
  test("has every row of every table, and nothing of another team", async () => {
    const other = await buildWorld("NEIGHBOUR");
    const { json, filename } = await executeInTeam(operations.exportTeam, world.people.owner, world.slug, {});
    expect(filename).toBe(`factseam-${world.slug}.json`);
    const data = JSON.parse(json) as Record<string, unknown[]>;
    for (const [name, table] of Object.entries(TEAM_TABLES)) {
      const [counted] = await query<{ value: number }>(`select count(*)::int as value from app.${getTableName(table)} where team_id = $1`, [world.teamId]);
      // The export writes its own line into the record after it has read it.
      expect(data[name]!.length, name).toBe(counted!.value - (name === "auditEvents" ? 1 : 0));
      expect(data[name]!.length, name).toBeGreaterThan(0);
    }
    expect(data.people!.length).toBe(4);
    expect(json).not.toContain("NEIGHBOUR");
    for (const id of [other.teamId, other.people.owner.userId, other.batchId]) expect(json).not.toContain(id);
  });

  test("leaves out what would open a door", async () => {
    const { json } = await executeInTeam(operations.exportTeam, world.people.owner, world.slug, {});
    expect(json).toContain(`${world.marker} key`);
    expect(json).not.toContain(world.key);
    expect(json).not.toMatch(/"hash"/);
    const [stored] = await query<{ hash: string }>("select hash from app.api_keys where id = $1", [world.keyId]);
    expect(json).not.toContain(stored!.hash);
  });
});

describe("deleting a team", () => {
  test("leaves nothing of it in any table, and another team as it was", async () => {
    // A name that is used once, so that whatever still holds it must come from this team.
    world = await buildWorld("ERASED");
    const other = await buildWorld("STAYING");
    const before = await fingerprint(other.teamId);
    const subscription = await pay();
    for (const { body } of provider.sent.splice(0)) await receiveNotice(body, provider.sign(body));
    await syncSubscription(subscription);
    expect(await remove()).toEqual({ deleted: true });

    // Every table in both schemas, not only the ones we think of.
    const tables = await query<{ line: string }>(
      "select format('%I.%I', table_schema, table_name) as line from information_schema.tables where table_schema in ('app', 'pgboss') and table_type = 'BASE TABLE'",
    );
    expect(tables.length).toBeGreaterThan(20);
    for (const { line } of tables) {
      const left = await query(`select 1 from ${line} t where t::text ilike any($1)`, [[`%${world.teamId}%`, `%${world.slug}%`, `%${world.marker}%`, `%${subscription}%`]]);
      expect(left, line).toEqual([]);
    }
    expect(await fingerprint(other.teamId)).toBe(before);
    expect(await code(executeInTeam(operations.listMembers, world.people.owner, world.slug, {}))).toBe("not_found");
  });

  test("ends the payments first, also one that nobody has told us about yet", async () => {
    const subscription = await pay();
    const [row] = await query<{ status: string; customer_id: string }>("select status, customer_id from app.subscriptions where team_id = $1", [world.teamId]);
    expect(row!.status).toBe("none");
    await remove();
    expect(atProvider().subscriptions[subscription]!.status).toBe("canceled");
    expect(atProvider().customers[row!.customer_id]).toBeUndefined();
    // The message about it still comes, and finds nobody.
    expect(await syncSubscription(subscription)).toBe("the team no longer exists");
  });

  test("a payment page left open in another tab can no longer be paid", async () => {
    const { checkout } = await executeInTeam(operations.choosePlan, world.people.owner, world.slug, { plan: "catalog" });
    const session = checkout!.split("/").at(-1)!;
    await remove();
    expect(atProvider().sessions[session]!.status).toBe("expired");
    expect(() => provider.pay(session, true)).toThrow(/no longer open/);
  });

  test("does not happen when the payments cannot be ended", async () => {
    await pay();
    const { stripe } = await import("@/server/payments");
    const client = stripe();
    const del = client.customers.del;
    client.customers.del = (() => Promise.reject(new Error("no answer"))) as unknown as typeof del;
    try {
      expect(await code(remove())).toBe("conflict");
    } finally {
      client.customers.del = del;
    }
    expect(await query("select 1 from app.teams where id = $1", [world.teamId])).toHaveLength(1);
    // And it can be tried again at once: nothing of the failed attempt stands in the way.
    expect(await remove()).toEqual({ deleted: true });
  });

  test("holds no transaction open while it talks to the provider", async () => {
    await pay();
    const { stripe } = await import("@/server/payments");
    const client = stripe();
    const del = client.customers.del;
    let open = -1;
    client.customers.del = (async (...input: Parameters<typeof del>) => {
      open = (await query<{ open: number }>("select count(*)::int as open from pg_stat_activity where application_name = 'factseam' and xact_start is not null and pid <> pg_backend_pid()"))[0]!.open;
      return del.apply(client.customers, input);
    }) as unknown as typeof del;
    try {
      await remove();
    } finally {
      client.customers.del = del;
    }
    expect(open).toBe(0);
  });

  test("waits its turn while a checkout page is being opened for the team", async () => {
    await query("update app.subscriptions set busy_until = now() + interval '1 minute' where team_id = $1", [world.teamId]);
    expect(await remove().catch((error: Error) => error.message)).toMatch(/is being changed at this moment/);
    await query("update app.subscriptions set busy_until = now() - interval '1 second' where team_id = $1", [world.teamId]);
    expect(await remove()).toEqual({ deleted: true });
  });

  test("a team that never had to do with the provider goes without asking it", async () => {
    const { executeAsPerson } = await import("@/server/operations/core");
    const fresh = await executeAsPerson(operations.createTeam, world.people.owner, { personName: "ERASED owner", teamName: "Never bought" });
    const before = JSON.stringify(atProvider());
    expect(await executeInTeam(operations.deleteTeam, world.people.owner, fresh.slug, { confirm: "Never bought" })).toEqual({ deleted: true });
    expect(JSON.stringify(atProvider())).toBe(before);
    expect(await query("select 1 from app.teams where slug = $1", [fresh.slug])).toHaveLength(0);
  });

  test.each(["", "yes", "leaving"])("needs the name of the team, not %j", async (confirm) => {
    expect(await code(remove(confirm))).toBe("invalid");
    expect(await query("select 1 from app.teams where id = $1", [world.teamId])).toHaveLength(1);
  });
});
