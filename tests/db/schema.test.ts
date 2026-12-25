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
  const NOT_TEAM_DATA = ["payment_events", "rate_limits"];

  test("is on and forced for every table with team data", async () => {
    const open = await query<{ relname: string }>(
      "select relname from pg_class where relnamespace = 'app'::regnamespace and relkind in ('r', 'p') and not (relrowsecurity and relforcerowsecurity)",
    );
    expect(open.map((row) => row.relname).sort()).toEqual(NOT_TEAM_DATA);
  });

  test("every policy asks for the team or the person", async () => {
    const policies = await query<{ tablename: string; policyname: string; rule: string; roles: string; cmd: string }>(
      "select tablename, policyname, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as rule, roles::text from pg_policies where schemaname in ('app', 'auth')",
    );
    expect(policies.length).toBeGreaterThan(10);
    for (const policy of policies) {
      if (policy.roles === "{factseam_auth}") continue;
      const name = `${policy.tablename}.${policy.policyname}`;
      // Two readers go across teams: the operator's role, and the owner of the one function below.
      if (["{factseam_operator}", "{factseam_owner}"].includes(policy.roles)) expect(policy.cmd, name).toBe("SELECT");
      else expect(policy.rule, name).toMatch(/current_team\(\)|current_person\(\)|current_key\(\)/);
    }
  });

  test("views and security-definer functions cannot open a side door", async () => {
    expect(await query("select 1 from pg_views where schemaname in ('app', 'auth')")).toEqual([]);
    const functions = await query("select proname, pg_get_function_result(oid) as gives, proconfig from pg_proc where pronamespace in ('app'::regnamespace, 'auth'::regnamespace) and prosecdef");
    // The worker's list of teams to look after: ids and nothing else, and with a search path nobody can bend.
    expect(functions).toEqual([{ proname: "teams_to_look_after", gives: "TABLE(team_id uuid, subscription_id text)", proconfig: ['search_path=""'] }]);
  });

  test("the operator's role reads counts, plans and errors, and no product, copy or person", async () => {
    const readable = await query<{ line: string }>(
      "select table_name || '.' || column_name as line from information_schema.column_privileges where grantee = 'factseam_operator' and table_schema in ('app', 'auth') and table_name in ('batches', 'items', 'drafts', 'memberships') order by 1",
    );
    expect(readable.map((row) => row.line).filter((line) => /copy|report|findings|created_by|user_id|product_id|latest_version|ruleset/.test(line))).toEqual([]);
    expect(await query("select 1 from information_schema.role_table_grants where grantee = 'factseam_operator' and privilege_type <> 'SELECT'")).toEqual([]);
    for (const table of ["products", "decisions", "imports", "audit_events", "invitations", "api_keys", "rulesets", "spot_checks", "deliveries", "credits"]) {
      expect(await query("select has_any_column_privilege('factseam_operator', $1, 'SELECT') as may", [`app.${table}`]), table).toEqual([{ may: false }]);
    }
    expect(await query(`select has_any_column_privilege('factseam_operator', 'auth.user', 'SELECT') as may`)).toEqual([{ may: false }]);
  });

  test("the app's roles own nothing and cannot step around it", async () => {
    const roles = await query<Record<string, boolean | string>>(
      "select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname in ('factseam_app', 'factseam_auth', 'factseam_operator') order by 1",
    );
    expect(roles).toHaveLength(3);
    for (const role of roles) expect(Object.values(role).filter((value) => value === true)).toEqual([]);
    expect(await query("select 1 from pg_class where pg_get_userbyid(relowner) in ('factseam_app', 'factseam_auth', 'factseam_operator')")).toEqual([]);
    expect(await query("select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname in ('factseam_app', 'factseam_auth', 'factseam_operator')")).toEqual([]);
  });

  test("each role has exactly the table rights it needs", async () => {
    const rights = await query<{ line: string }>(
      `select grantee || ' ' || table_schema || '.' || table_name || ' ' || string_agg(lower(privilege_type), ',' order by privilege_type) as line
       from information_schema.role_table_grants where grantee in ('factseam_app', 'factseam_auth', 'factseam_operator') and table_schema in ('app', 'auth', 'public')
       group by grantee, table_schema, table_name order by 1`,
    );
    expect(rights.map((row) => row.line)).toMatchInlineSnapshot(`
      [
        "factseam_app app.api_keys insert,select,update",
        "factseam_app app.audit_events insert,select",
        "factseam_app app.batches insert,select,update",
        "factseam_app app.credits insert,select,update",
        "factseam_app app.decisions insert,select",
        "factseam_app app.deliveries insert,select,update",
        "factseam_app app.drafts insert,select",
        "factseam_app app.imports delete,insert,select,update",
        "factseam_app app.invitations insert,select,update",
        "factseam_app app.items insert,select,update",
        "factseam_app app.memberships delete,insert,select,update",
        "factseam_app app.payment_events delete,insert,select,update",
        "factseam_app app.products delete,insert,select,update",
        "factseam_app app.rate_limits delete,insert,select,update",
        "factseam_app app.ruleset_versions insert,select",
        "factseam_app app.rulesets insert,select,update",
        "factseam_app app.spot_checks insert,select,update",
        "factseam_app app.subscriptions insert,select,update",
        "factseam_app app.teams delete,insert,select,update",
        "factseam_app app.usage_periods insert,select,update",
        "factseam_auth auth.account delete,insert,select,update",
        "factseam_auth auth.session delete,insert,select,update",
        "factseam_auth auth.user delete,insert,select,update",
        "factseam_auth auth.verification delete,insert,select,update",
        "factseam_operator app.payment_events select",
        "factseam_operator app.subscriptions select",
        "factseam_operator app.teams select",
        "factseam_operator app.usage_periods select",
      ]
    `);
  });
});
