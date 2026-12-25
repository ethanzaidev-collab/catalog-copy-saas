import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { withScope } from "./db";
import { OperationError } from "./errors";
import { rateLimits } from "./schema";

/**
 * Counts one use and refuses when there were too many in this window. The count is kept in PostgreSQL,
 * so it holds across processes, and the key is hashed, so the table does not collect addresses.
 */
export async function limit(purpose: string, key: string, max: number, windowSeconds: number, message: string): Promise<void> {
  const bucket = createHash("sha256").update(`${purpose}\u0000${key}`).digest("base64url");
  const windowStart = new Date(Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds * 1000);
  const hits = await withScope({}, async (tx) => {
    await tx.delete(rateLimits).where(sql`${rateLimits.windowStart} < now() - interval '1 day'`);
    const [row] = await tx
      .insert(rateLimits)
      .values({ bucket, windowStart })
      .onConflictDoUpdate({ target: [rateLimits.bucket, rateLimits.windowStart], set: { hits: sql`${rateLimits.hits} + 1` } })
      .returning({ hits: rateLimits.hits });
    return row!.hits;
  });
  if (hits > max) throw new OperationError("limited", message);
}
