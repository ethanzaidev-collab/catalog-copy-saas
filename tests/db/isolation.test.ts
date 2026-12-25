/** Goes around the application: plain SQL on the app's own database role, as an injected query would run. */
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeDatabase } from "@/server/db";
import { closeQueue } from "@/server/queue";
import { buildWorld, fingerprint, type World } from "../support/world";

let mine: World;
let theirs: World;
let app: Client;
const TABLES = ["teams", "memberships", "imports", "products", "batches", "items", "drafts", "decisions", "audit_events", "rulesets", "ruleset_versions", "spot_checks", "subscriptions", "usage_periods", "credits", "invitations", "deliveries", "api_keys"];

beforeAll(async () => {
  mine = await buildWorld("MINE");
  theirs = await buildWorld("THEIRS");
  app = new Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
});
afterAll(async () => {
  await app.end();
  await closeQueue();
  await closeDatabase();
});

async function as<T>(settings: { team?: string; person?: string }, work: () => Promise<T>): Promise<T> {
  await app.query("begin");
  await app.query("select set_config('app.team_id', $1, true), set_config('app.user_id', $2, true)", [settings.team ?? "", settings.person ?? ""]);
  try {
    return await work();
  } finally {
    await app.query("rollback");
  }
}
const teamColumn = (table: string) => (table === "teams" ? "id" : "team_id");

describe.each(TABLES)("app.%s", (table) => {
  test("shows nothing to a query that has not said who is asking", async () => {
    expect((await as({}, () => app.query(`select * from app.${table}`))).rowCount).toBe(0);
  });

  test("shows only the current team's rows", async () => {
    const { rows } = await as({ team: mine.teamId }, () => app.query(`select distinct ${teamColumn(table)} as team from app.${table}`));
    expect(rows).toEqual([{ team: mine.teamId }]);
  });

  test("does not let another team's rows be changed, deleted or added to", async () => {
    const before = await fingerprint(theirs.teamId);
    const column = teamColumn(table);
    for (const statement of [
      `update app.${table} set ${column} = ${column} where ${column} = $1`,
      `delete from app.${table} where ${column} = $1`,
      `insert into app.${table} select * from app.${table} where ${column} = $1`,
    ]) {
      const outcome = await as({ team: mine.teamId }, () => app.query(statement, [theirs.teamId]).then((result) => result.rowCount, (error: Error) => error.message));
      expect(outcome === 0 || /permission denied|cannot insert/.test(String(outcome)), `${statement}: ${outcome}`).toBe(true);
    }
    expect(await fingerprint(theirs.teamId)).toBe(before);
  });
});

test("a row cannot be planted in another team", async () => {
  const plant = as({ team: mine.teamId }, () =>
    app.query("insert into app.products (team_id, sku, name, fields) values ($1, 'X', 'X', '[]')", [theirs.teamId]),
  );
  await expect(plant).rejects.toThrow(/row-level security/);
});

test("a row cannot point at another team's row, although foreign key checks bypass row security", async () => {
  const point = as({ team: mine.teamId }, () =>
    app.query("insert into app.items (team_id, batch_id, product_id, position) select $1, $2, id, 99 from app.products limit 1", [mine.teamId, theirs.batchId]),
  );
  await expect(point).rejects.toThrow(/foreign key/);
});

test("the record cannot be rewritten, not even by the team itself", async () => {
  for (const table of ["drafts", "decisions", "audit_events", "ruleset_versions"]) {
    for (const statement of [`delete from app.${table}`, `update app.${table} set created_at = now()`, `truncate app.${table}`]) {
      await expect(as({ team: mine.teamId }, () => app.query(statement)), statement).rejects.toThrow(/permission denied/);
    }
  }
});

test("sessions, tokens and other people are out of reach", async () => {
  for (const table of ["session", "verification", "account"]) {
    await expect(as({ person: mine.people.owner.userId }, () => app.query(`select * from auth."${table}"`)), table).rejects.toThrow(/permission denied/);
  }
  const seen = await as({ team: mine.teamId, person: mine.people.owner.userId }, () => app.query<{ id: string }>(`select id from auth."user"`));
  expect(seen.rows.map((row) => row.id).sort()).toEqual([...Object.values(mine.people), mine.coOwner].map((caller) => caller.userId).sort());
});

test("the setting ends with the transaction", async () => {
  await as({ team: mine.teamId }, () => app.query("select 1"));
  expect((await app.query("select * from app.products")).rowCount).toBe(0);
});
