import "server-only";
import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss } from "pg-boss";
import type { Tx } from "./db";
import { env } from "./env";
import {
  DELIVER_COPY,
  QUEUE_SCHEMA,
  RECHECK_COPY,
  SEND_INVITATION,
  SYNC_BILLING,
  WRITE_COPY,
  type BillingJob,
  type DeliveryJob,
  type InvitationJob,
  type RecheckJob,
  type WriteCopyJob,
} from "./queues";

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

/** Jobs are added in the caller's transaction: either the change and its jobs both exist, or neither does. */
async function add<Job extends object>(tx: Tx, queue: string, jobs: Job[], group?: string): Promise<void> {
  if (jobs.length === 0) return;
  const boss = await sender();
  const db = fromDrizzle(tx, sql);
  for (let start = 0; start < jobs.length; start += 500) {
    await boss.insert(queue, jobs.slice(start, start + 500).map((data) => ({ data, ...(group ? { group: { id: group } } : {}) })), { db });
  }
}

/** All of one team's; the worker limits how many of them run at a time. */
export const enqueueWriting = (tx: Tx, jobs: WriteCopyJob[]) => add(tx, WRITE_COPY, jobs, jobs[0]?.teamId);
export const enqueueRecheck = (tx: Tx, job: RecheckJob) => add(tx, RECHECK_COPY, [job], job.teamId);
export const enqueueBillingSync = (tx: Tx, job: BillingJob) => add(tx, SYNC_BILLING, [job]);
export const enqueueInvitation = (tx: Tx, job: InvitationJob) => add(tx, SEND_INVITATION, [job], job.teamId);
export const enqueueDeliveries = (tx: Tx, jobs: DeliveryJob[]) => add(tx, DELIVER_COPY, jobs, jobs[0]?.teamId);

/** Puts a job that failed for good back in line. */
export async function retryJob(queue: string, id: string): Promise<void> {
  await (await sender()).retry(queue, id);
}

export async function closeQueue(): Promise<void> {
  const boss = await holder.factseamQueue;
  holder.factseamQueue = undefined;
  await boss?.stop({ graceful: false });
}
