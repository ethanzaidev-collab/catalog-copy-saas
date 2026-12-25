/** The background process: takes jobs from PostgreSQL and works through them. */
import { PgBoss, type Job, type JobWithMetadata } from "pg-boss";
import type { Models } from "@/core/writer/ask";
import { WriterStopped } from "@/core/writer/types";
import { syncSubscription, syncTeam } from "@/server/billing";
import { housekeeping, mailInvitation } from "@/server/chores";
import { closeDatabase } from "@/server/db";
import { deliver, giveUpDelivery } from "@/server/deliveries";
import { env } from "@/server/env";
import { closeQueue } from "@/server/queue";
import {
  deadLetterOf,
  DELIVER_COPY,
  HOUSEKEEPING,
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
} from "@/server/queues";
import { giveUp, recheckImport, writeItem } from "@/server/writing";

const CONCURRENCY = 8;
/** One team's large batch leaves room for the others. */
const PER_TEAM = 6;
/** After each job the next one is taken right away; without this a worker sleeps until the next poll. */
const POLLING = { pollingIntervalSeconds: 2, notifyPollingIntervalSeconds: 5, burstWhenBatchFull: true };

/** The cause says what went wrong; the outer message of a database error repeats the whole query, product data and all. */
function reasonOf(error: unknown): string {
  const { cause, message } = error as Error;
  return (cause instanceof Error ? cause.message : message).slice(0, 300);
}

async function work({ writer, reader }: Models): Promise<void> {
  const boss = new PgBoss({
    connectionString: env().databaseUrl,
    schema: QUEUE_SCHEMA,
    migrate: false,
    schedule: true,
    useListenNotify: true,
    max: CONCURRENCY + 6,
  });
  boss.on("error", (error) => console.error("queue:", error.message));
  await boss.start();

  await boss.work(
    WRITE_COPY,
    {
      localConcurrency: CONCURRENCY,
      localGroupConcurrency: PER_TEAM,
      includeMetadata: true,
      ...POLLING,
    },
    async ([job]: JobWithMetadata<WriteCopyJob>[]) => {
      if (!job) return;
      try {
        await writeItem(job.data, writer, reader);
      } catch (error) {
        const reason = reasonOf(error);
        console.error(`item ${job.data.itemId}, attempt ${job.retryCount + 1}: ${reason}`);
        if (error instanceof WriterStopped) return giveUp(job.data, error.message);
        // What is thrown is stored with the job, so it is the reason and not the error itself.
        if (job.retryCount < job.retryLimit) throw new Error(reason);
        await giveUp(job.data, "The copy could not be written after several attempts. Try again later.");
      }
    },
  );

  /** For the rest: one job at a time, errors shortened, retries left to the queue. */
  const handle = async <Data extends object>(queue: string, work: (data: Data) => Promise<unknown>, localConcurrency = 1) => {
    await boss.work(queue, { localConcurrency, ...POLLING }, async ([job]: Job<Data>[]) => {
      if (!job) return;
      try {
        await work(job.data);
      } catch (error) {
        const reason = reasonOf(error);
        console.error(`${queue}: ${reason}`);
        throw new Error(reason);
      }
    });
  };
  await handle<RecheckJob>(RECHECK_COPY, recheckImport);
  await handle<BillingJob>(SYNC_BILLING, (data) => ("teamId" in data ? syncTeam(data.teamId) : syncSubscription(data.subscriptionId, data.eventId)));
  await handle<InvitationJob>(SEND_INVITATION, mailInvitation);
  await handle<DeliveryJob>(DELIVER_COPY, deliver, 4);
  // A worker that is killed cannot say so. The queue notices, and after the last attempt the job ends up here.
  await handle<WriteCopyJob>(deadLetterOf(WRITE_COPY), (data) => giveUp(data, "Writing was interrupted several times. Try again later."));
  await handle<DeliveryJob>(deadLetterOf(DELIVER_COPY), giveUpDelivery);
  await handle(HOUSEKEEPING, housekeeping);
  await boss.schedule(HOUSEKEEPING, "* * * * *");
  console.log(`worker ready, writing with: ${writer.model}${reader ? `, second reader: ${reader.model}` : ""}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await boss.stop({ graceful: true, timeout: 20_000 });
    await closeQueue();
    await closeDatabase();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

export function runWorker(models: Models): void {
  work(models).catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
