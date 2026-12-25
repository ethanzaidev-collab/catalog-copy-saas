import "server-only";
import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss } from "pg-boss";
import type { Tx } from "./db";
import { env } from "./env";
import { QUEUE_SCHEMA, RECHECK_COPY, WRITE_COPY, type RecheckJob, type WriteCopyJob } from "./queues";

const holder = globalThis as unknown as { factseamQueue?: Promise<PgBoss> };

/** A sender only: it starts no workers and does no maintenance. The worker process does that. */
function sender(): Promise<PgBoss> {
  holder.factseamQueue ??= (async () => {
    const boss = new PgBoss({
      connectionString: env().databaseUrl,
      schema: QUEUE_SCHEMA,
      migrate: false,
      supervise: false,
      schedule: false,
      max: 2,
    });
    boss.on("error", (error) => console.error("queue:", error.message));
    await boss.start();
    return boss;
  })();
  holder.factseamQueue.catch(() => (holder.factseamQueue = undefined));
  return holder.factseamQueue;
}

/** Jobs are added in the caller's transaction: either the batch and its jobs both exist, or neither does. */
export async function enqueueWriting(tx: Tx, jobs: WriteCopyJob[]): Promise<void> {
  const boss = await sender();
  const db = fromDrizzle(tx, sql);
  for (let start = 0; start < jobs.length; start += 500) {
    await boss.insert(
      WRITE_COPY,
      jobs.slice(start, start + 500).map((data) => ({ data, group: { id: data.teamId } })),
      { db },
    );
  }
}

export async function enqueueRecheck(tx: Tx, job: RecheckJob): Promise<void> {
  const boss = await sender();
  await boss.insert(RECHECK_COPY, [{ data: job, group: { id: job.teamId } }], { db: fromDrizzle(tx, sql) });
}

export async function closeQueue(): Promise<void> {
  const boss = await holder.factseamQueue;
  holder.factseamQueue = undefined;
  await boss?.stop({ graceful: false });
}
