/**
 * The only way to the database. Nothing outside src/server and src/worker may import this file
 * (tests/unit/boundaries.test.ts), and nothing can run a query without first saying who is asking:
 * the pool itself is not exported.
 */
import "server-only";
import { sql, type ExtractTablesWithRelations } from "drizzle-orm";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgTransaction } from "drizzle-orm/pg-core";
import pg from "pg";
import { env } from "./env";
import * as schema from "./schema";

export type Tx = PgTransaction<NodePgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export interface Scope {
  teamId?: string;
  userId?: string;
}

// The dev server reloads modules on every change; the pool has to survive that.
const holder = globalThis as unknown as { factseamDb?: { pool: pg.Pool; db: NodePgDatabase<typeof schema> } };

function connection() {
  if (!holder.factseamDb) {
    const pool = new pg.Pool({ connectionString: env().databaseUrl, max: 10, application_name: "factseam" });
    // An idle connection that drops must not take the process down; the next query opens a new one.
    pool.on("error", (error) => console.error("database connection lost:", error.message));
    holder.factseamDb = { pool, db: drizzle(pool, { schema }) };
  }
  return holder.factseamDb.db;
}

/**
 * Runs the work in one transaction in which PostgreSQL knows the team and the person.
 * The settings end with the transaction, so a pooled connection never carries them to the next request.
 */
export async function withScope<T>(scope: Scope, work: (tx: Tx) => Promise<T>): Promise<T> {
  return connection().transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.team_id', ${scope.teamId ?? ""}, true), set_config('app.user_id', ${scope.userId ?? ""}, true)`,
    );
    return work(tx);
  });
}

export async function closeDatabase(): Promise<void> {
  await holder.factseamDb?.pool.end();
  holder.factseamDb = undefined;
}
