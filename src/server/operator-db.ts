/**
 * The connection behind the operator pages. Its database role can read counts, plans and errors of every team,
 * and cannot read products, copy or people, or write anything. Used by src/server/operations/operator.ts only.
 */
import "server-only";
import { sql, type ExtractTablesWithRelations } from "drizzle-orm";
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgTransaction } from "drizzle-orm/pg-core";
import pg from "pg";
import { env } from "./env";
import * as schema from "./schema";

type Read = PgTransaction<NodePgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;
const holder = globalThis as unknown as { factseamOperator?: { pool: pg.Pool; db: NodePgDatabase<typeof schema> } };

export async function asOperator<T>(work: (tx: Read) => Promise<T>): Promise<T> {
  const url = env().operator.databaseUrl;
  if (!url) throw new Error("OPERATOR_DATABASE_URL is not set");
  if (!holder.factseamOperator) {
    const pool = new pg.Pool({ connectionString: url, max: 2, application_name: "factseam-operator" });
    pool.on("error", (error) => console.error("operator database connection lost:", error.message));
    holder.factseamOperator = { pool, db: drizzle(pool, { schema }) };
  }
  return holder.factseamOperator.db.transaction(
    async (tx) => {
      await tx.execute(sql`set local statement_timeout = '5s'`);
      return work(tx);
    },
    { accessMode: "read only" },
  );
}

export async function closeOperatorDatabase(): Promise<void> {
  await holder.factseamOperator?.pool.end();
  holder.factseamOperator = undefined;
}
