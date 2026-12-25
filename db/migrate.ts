/**
 * Creates the database roles, applies the SQL files in db/migrations in order, and installs the job queue.
 * Safe to run again: applied files are skipped, and a file that changed after it was applied is an error.
 *
 *   DATABASE_ADMIN_URL   a role that may create roles and schemas; used here and nowhere else
 *   DATABASE_URL         the app's role, factseam_app
 *   AUTH_DATABASE_URL    the sign-in library's role, factseam_auth
 *   OPERATOR_DATABASE_URL  the read-only role behind the operator pages, factseam_operator
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { QUEUES, QUEUE_SCHEMA } from "../src/server/queues";

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
const OWNER = "factseam_owner";
const LOCK = 825_082_51;

export interface MigrateOptions {
  adminUrl: string;
  appUrl: string;
  authUrl: string;
  operatorUrl: string;
  log?: (line: string) => void;
}

function login(url: string, expected: string): { role: string; password: string } {
  const parsed = new URL(url);
  const role = decodeURIComponent(parsed.username);
  if (role !== expected) throw new Error(`Expected the role ${expected} in the connection string, found ${role || "none"}.`);
  const password = decodeURIComponent(parsed.password);
  if (!password) throw new Error(`The connection string for ${expected} has no password.`);
  return { role, password };
}

async function ensureRoles(client: pg.Client, options: MigrateOptions): Promise<void> {
  const existing = new Set(
    (await client.query<{ rolname: string }>("select rolname from pg_roles where rolname like 'factseam\\_%'")).rows.map(
      (row) => row.rolname,
    ),
  );
  if (!existing.has(OWNER)) await client.query(`create role ${OWNER} nologin nosuperuser nobypassrls`);
  for (const { role, password } of [
    login(options.appUrl, "factseam_app"),
    login(options.authUrl, "factseam_auth"),
    login(options.operatorUrl, "factseam_operator"),
  ]) {
    if (!existing.has(role)) await client.query(`create role ${role}`);
    // Role options cannot be bound parameters, so the password goes through the driver's own quoting.
    await client.query(
      `alter role ${role} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password ${client.escapeLiteral(password)}`,
    );
  }
  await client.query(`grant ${OWNER} to current_user`);
  const database = (await client.query<{ name: string }>("select current_database() as name")).rows[0]!.name;
  await client.query(`grant create on database ${client.escapeIdentifier(database)} to ${OWNER}`);
  await client.query("revoke create on schema public from public");
}

async function applyFiles(client: pg.Client, log: (line: string) => void): Promise<void> {
  await client.query(`create table if not exists public.schema_migrations (
    name text primary key, sha256 text not null, applied_at timestamptz not null default now())`);
  const applied = new Map(
    (await client.query<{ name: string; sha256: string }>("select name, sha256 from public.schema_migrations")).rows.map(
      (row) => [row.name, row.sha256],
    ),
  );
  const files = (await readdir(MIGRATIONS)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    const text = await readFile(path.join(MIGRATIONS, name), "utf8");
    const sha256 = createHash("sha256").update(text).digest("hex");
    const before = applied.get(name);
    if (before === sha256) continue;
    if (before) throw new Error(`${name} was changed after it was applied. Add a new migration instead.`);
    await client.query("begin");
    try {
      await client.query(`set local role ${OWNER}`);
      await client.query(text);
      await client.query("reset role");
      await client.query("insert into public.schema_migrations (name, sha256) values ($1, $2)", [name, sha256]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw new Error(`${name} failed: ${(error as Error).message}`, { cause: error });
    }
    log(`applied ${name}`);
  }
}

async function installQueue(client: pg.Client, adminUrl: string): Promise<void> {
  const boss = new PgBoss({ connectionString: adminUrl, schema: QUEUE_SCHEMA, supervise: false, schedule: false, max: 2 });
  let failure: unknown;
  boss.on("error", (error) => (failure ??= error));
  await boss.start();
  for (const { name, ...options } of QUEUES) {
    if (await boss.getQueue(name)) await boss.updateQueue(name, options);
    else await boss.createQueue(name, options);
  }
  await boss.stop({ graceful: false });
  if (failure) throw failure;

  // What pg-boss documents for a runtime role: no writes to "bam", whose rows are SQL that a migrating instance runs.
  await client.query(`grant usage on schema ${QUEUE_SCHEMA} to factseam_app`);
  await client.query(`grant select, insert, update, delete on all tables in schema ${QUEUE_SCHEMA} to factseam_app`);
  await client.query(`revoke insert, update, delete on ${QUEUE_SCHEMA}.bam, ${QUEUE_SCHEMA}.version from factseam_app`);
  await client.query(
    `grant update (cron_on, flow_on, reindex_on, monitor_backoff_on) on ${QUEUE_SCHEMA}.version to factseam_app`,
  );
  await client.query(`grant usage, select on all sequences in schema ${QUEUE_SCHEMA} to factseam_app`);
  await client.query(`grant execute on all functions in schema ${QUEUE_SCHEMA} to factseam_app`);
  // The operator pages read the state of the jobs. The jobs hold ids, never product data or copy.
  await client.query(`grant usage on schema ${QUEUE_SCHEMA} to factseam_operator`);
  await client.query(`grant select on ${QUEUE_SCHEMA}.job to factseam_operator`);
}

export async function migrate(options: MigrateOptions): Promise<void> {
  const log = options.log ?? (() => {});
  const client = new pg.Client({ connectionString: options.adminUrl });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK]);
    await ensureRoles(client, options);
    await applyFiles(client, log);
    await installQueue(client, options.adminUrl);
    log("database is up to date");
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DATABASE_ADMIN_URL, DATABASE_URL, AUTH_DATABASE_URL, OPERATOR_DATABASE_URL } = process.env;
  if (!DATABASE_ADMIN_URL || !DATABASE_URL || !AUTH_DATABASE_URL || !OPERATOR_DATABASE_URL) {
    console.error("Set DATABASE_ADMIN_URL, DATABASE_URL, AUTH_DATABASE_URL and OPERATOR_DATABASE_URL, or run `npm run setup`.");
    process.exit(1);
  }
  migrate({ adminUrl: DATABASE_ADMIN_URL, appUrl: DATABASE_URL, authUrl: AUTH_DATABASE_URL, operatorUrl: OPERATOR_DATABASE_URL, log: console.log }).catch(
    (error: Error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
