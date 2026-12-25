import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { withScope, type Tx } from "./db";
import { OperationError } from "./errors";
import { rateLimits } from "./schema";

/**
 * Counts one use and refuses when there were too many in this window. The count is kept in PostgreSQL,
 * so it holds across processes, and the key is hashed, so the table does not collect addresses.
 */
export async function limit(purpose: string, key: string, max: number, windowSeconds: number, message: string): Promise<void> {
  const hits = await withScope({}, async (tx) => {
    await tx.delete(rateLimits).where(sql`${rateLimits.windowStart} < now() - interval '1 day'`);
    return hit(tx, purpose, key, windowSeconds);
  });
  if (hits > max) throw new OperationError("limited", message);
}

/** The same inside an operation. A refused operation is rolled back and does not count, so this limits what gets done, not what is tried. */
export async function limitInTeam(tx: Tx, purpose: string, teamId: string, max: number, windowSeconds: number, message: string): Promise<void> {
  if ((await hit(tx, purpose, teamId, windowSeconds)) > max) throw new OperationError("limited", message);
}

async function hit(tx: Tx, purpose: string, key: string, windowSeconds: number): Promise<number> {
  const bucket = createHash("sha256").update(`${purpose}\u0000${key}`).digest("base64url");
  const windowStart = new Date(Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds * 1000);
  const [row] = await tx
    .insert(rateLimits)
    .values({ bucket, windowStart })
    .onConflictDoUpdate({ target: [rateLimits.bucket, rateLimits.windowStart], set: { hits: sql`${rateLimits.hits} + 1` } })
    .returning({ hits: rateLimits.hits });
  return row!.hits;
}
