import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { getMigrations } from "better-auth/db/migration";
import { describe, expect, test } from "vitest";
import { buildAuth } from "@/server/auth";
import * as schema from "@/server/schema";
import { admin } from "../support/world";

const query = <Row extends object>(text: string, values: unknown[] = []) => admin(async (client) => (await client.query<Row>(text, values)).rows);

describe("the schema in code and the schema in the database", () => {
  const tables = (Object.values(schema) as unknown[]).filter((value): value is PgTable => typeof value === "object" && value !== null && Symbol.for("drizzle:Name") in value);

  test("covers every app table", async () => {
    const inDatabase = await query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'app' order by 1");
    const inCode = tables.map(getTableConfig).filter((config) => config.schema === "app").map((config) => config.name);
    expect(inCode.sort()).toEqual(inDatabase.map((row) => row.tablename));
  });

  test.each(tables.map((table) => [getTableConfig(table).name, table] as const))("%s has the same columns", async (_, table) => {
    const config = getTableConfig(table);
    const inDatabase = await query<{ column_name: string; is_nullable: string; data_type: string }>(
      "select column_name, is_nullable, data_type from information_schema.columns where table_schema = $1 and table_name = $2",
      [config.schema, config.name],
    );
    const inCode = config.columns.map((column) => `${column.name} ${column.getSQLType()} ${column.notNull ? "NO" : "YES"}`).sort();
    const found = inDatabase.map((row) => `${row.column_name} ${row.data_type} ${row.is_nullable}`).sort();
    if (config.schema === "auth") expect(found).toEqual(expect.arrayContaining(inCode));
    else expect(found).toEqual(inCode);
  });

  test("the sign-in library finds everything it expects", async () => {
    const auth = buildAuth({ databaseUrl: process.env.DATABASE_ADMIN_URL!, appUrl: "http://localhost:8250", secret: "x".repeat(8) + "0123456789abcdefghijklmnopq" });
    const pending = await getMigrations(auth.options);
    expect(pending.toBeCreated).toEqual([]);
    expect(pending.toBeAdded).toEqual([]);
  });
});

describe("row security, read from PostgreSQL's own catalog", () => {
  /** Counters keyed by a hash. They belong to no team. */
  const NOT_TEAM_DATA = ["rate_limits"];

  test("is on and forced for every table with team data", async () => {
    const open = await query<{ relname: string }>(
      "select relname from pg_class where relnamespace = 'app'::regnamespace and relkind in ('r', 'p') and not (relrowsecurity and relforcerowsecurity)",
    );
    expect(open.map((row) => row.relname)).toEqual(NOT_TEAM_DATA);
  });

  test("every policy asks for the team or the person", async () => {
    const policies = await query<{ tablename: string; policyname: string; rule: string; roles: string }>(
      "select tablename, policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as rule, roles::text from pg_policies where schemaname in ('app', 'auth')",
    );
    expect(policies.length).toBeGreaterThan(10);
    for (const policy of policies) {
      if (policy.roles === "{factseam_auth}") continue;
      expect(policy.rule, `${policy.tablename}.${policy.policyname}`).toMatch(/current_team\(\)|current_person\(\)/);
    }
  });

  test("views and security-definer functions cannot open a side door", async () => {
    expect(await query("select 1 from pg_views where schemaname in ('app', 'auth')")).toEqual([]);
    expect(await query("select 1 from pg_proc where pronamespace in ('app'::regnamespace, 'auth'::regnamespace) and prosecdef")).toEqual([]);
  });

  test("the app's roles own nothing and cannot step around it", async () => {
    const roles = await query<Record<string, boolean | string>>(
      "select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname in ('factseam_app', 'factseam_auth') order by 1",
    );
    expect(roles).toHaveLength(2);
    for (const role of roles) expect(Object.values(role).filter((value) => value === true)).toEqual([]);
    expect(await query("select 1 from pg_class where pg_get_userbyid(relowner) in ('factseam_app', 'factseam_auth')")).toEqual([]);
    expect(await query("select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname in ('factseam_app', 'factseam_auth')")).toEqual([]);
  });

  test("each role has exactly the table rights it needs", async () => {
    const rights = await query<{ line: string }>(
      `select grantee || ' ' || table_schema || '.' || table_name || ' ' || string_agg(lower(privilege_type), ',' order by privilege_type) as line
       from information_schema.role_table_grants where grantee in ('factseam_app', 'factseam_auth') and table_schema in ('app', 'auth', 'public')
       group by grantee, table_schema, table_name order by 1`,
    );
    expect(rights.map((row) => row.line)).toMatchInlineSnapshot(`
      [
        "factseam_app app.audit_events insert,select",
        "factseam_app app.batches insert,select,update",
        "factseam_app app.decisions insert,select",
        "factseam_app app.drafts insert,select",
        "factseam_app app.imports delete,insert,select,update",
        "factseam_app app.items insert,select,update",
        "factseam_app app.memberships delete,insert,select,update",
        "factseam_app app.products delete,insert,select,update",
        "factseam_app app.rate_limits delete,insert,select,update",
        "factseam_app app.ruleset_versions insert,select",
        "factseam_app app.rulesets insert,select,update",
        "factseam_app app.spot_checks insert,select,update",
        "factseam_app app.teams insert,select,update",
        "factseam_auth auth.account delete,insert,select,update",
        "factseam_auth auth.session delete,insert,select,update",
        "factseam_auth auth.user delete,insert,select,update",
        "factseam_auth auth.verification delete,insert,select,update",
      ]
    `);
  });
});
