/** A database that was in use before a migration keeps what is in it. */
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "vitest";
import { admin } from "../support/world";

const NAME = "factseam_upgrade_test";

test("0002 carries teams, batches and finished imports over", async () => {
  await admin(async (client) => {
    await client.query(`drop database if exists ${NAME} with (force)`);
    await client.query(`create database ${NAME}`);
  });
  const url = new URL(process.env.DATABASE_ADMIN_URL!);
  url.pathname = `/${NAME}`;
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  const apply = async (file: string) => {
    await client.query("begin");
    // As db/migrate.ts does it: the owner of the tables is subject to row security too.
    await client.query("set local role factseam_owner");
    await client.query(readFileSync(`db/migrations/${file}`, "utf8"));
    await client.query("commit");
  };
  try {
    await client.query(`grant create on database ${NAME} to factseam_owner`);
    await apply("0001_init.sql");
    await client.query(`
      insert into app.teams (id, slug, name) values ('00000000-0000-4000-8000-000000000001', 'one', 'One'), ('00000000-0000-4000-8000-000000000002', 'two', 'Two');
      insert into app.batches (team_id, channel, voice, total, created_by, created_at) values
        ('00000000-0000-4000-8000-000000000001', 'marketplace', '{"tone": "warm", "avoid": ["cheap"], "sample": ""}', 5, 'p', '2026-01-01'),
        ('00000000-0000-4000-8000-000000000001', 'marketplace', '{"tone": "crisp", "avoid": [], "sample": "x"}', 6, 'p', '2026-01-02');
      insert into app.imports (team_id, filename, encoding, delimiter, headers, mapping, created_by) values
        ('00000000-0000-4000-8000-000000000002', 'a.csv', 'UTF-8', ',', '[]', '{"sku": 0}', 'p');
    `);
    await apply("0002_rules_checks_and_facts.sql");
    const sets = await client.query("select t.slug, count(*)::int as sets from app.rulesets r join app.teams t on t.id = r.team_id group by 1 order by 1");
    expect(sets.rows).toEqual([{ slug: "one", sets: 3 }, { slug: "two", sets: 3 }]);
    const batches = await client.query(`
      select b.total, b.kind, r.name, b.ruleset_version as version, r.latest_version as latest, v.rules ->> 'tone' as tone, v.rules -> 'avoid' as avoid, v.rules #>> '{title,max}' as title
      from app.batches b join app.rulesets r on r.id = b.ruleset_id
      join app.ruleset_versions v on v.ruleset_id = b.ruleset_id and v.version = b.ruleset_version order by b.total`);
    expect(batches.rows).toEqual([
      { total: 5, kind: "write", name: "Marketplace listing", version: 2, latest: 3, tone: "warm", avoid: ["cheap"], title: "60" },
      { total: 6, kind: "write", name: "Marketplace listing", version: 3, latest: 3, tone: "crisp", avoid: [], title: "60" },
    ]);
    expect((await client.query("select mapping from app.imports")).rows[0].mapping).toEqual({ sku: 0, currentTitle: null, currentBullets: [], currentDescription: null });
    const open = await client.query("select relname from pg_class where relnamespace = 'app'::regnamespace and relkind = 'r' and not (relrowsecurity and relforcerowsecurity)");
    expect(open.rows.map((row) => row.relname)).toEqual(["rate_limits"]);
  } finally {
    await client.end();
    await admin((other) => other.query(`drop database if exists ${NAME} with (force)`));
  }
});
