/** The background process: takes writing jobs from PostgreSQL and works through them. */
import { PgBoss, type Job, type JobWithMetadata } from "pg-boss";
import { offlineWriter } from "@/core/writer/offline";
import type { Writer } from "@/core/writer/types";
import { closeDatabase } from "@/server/db";
import { ConfigError, env } from "@/server/env";
import { QUEUE_SCHEMA, RECHECK_COPY, WRITE_COPY, type RecheckJob, type WriteCopyJob } from "@/server/queues";
import { giveUp, recheckImport, writeItem } from "@/server/writing";

const CONCURRENCY = 8;
/** One team's large batch leaves room for the others. */
const PER_TEAM = 6;

function writer(): Writer {
  const { llm } = env();
  if (llm.provider === "offline") return offlineWriter;
  throw new ConfigError(`LLM_PROVIDER=${llm.provider} is not wired up yet. Leave it empty to use the offline stand-in.`);
}

async function main(): Promise<void> {
  const write = writer();
  const boss = new PgBoss({
    connectionString: env().databaseUrl,
    schema: QUEUE_SCHEMA,
    migrate: false,
    schedule: false,
    useListenNotify: true,
    max: CONCURRENCY + 4,
  });
  boss.on("error", (error) => console.error("queue:", error.message));
  await boss.start();
  await boss.work(
    WRITE_COPY,
    {
      localConcurrency: CONCURRENCY,
      localGroupConcurrency: PER_TEAM,
      includeMetadata: true,
      // Take the next job right after each one; without this a worker sleeps until the next poll.
      burstWhenBatchFull: true,
      pollingIntervalSeconds: 2,
      notifyPollingIntervalSeconds: 5,
    },
    async ([job]: JobWithMetadata<WriteCopyJob>[]) => {
      if (!job) return;
      try {
        await writeItem(job.data, write);
      } catch (error) {
        // The cause says what went wrong; the outer message of a database error repeats the whole query.
        const { cause, message } = error as Error;
        console.error(`item ${job.data.itemId}, attempt ${job.retryCount + 1}:`, cause instanceof Error ? cause.message : message);
        if (job.retryCount < job.retryLimit) throw error;
        await giveUp(job.data, "The copy could not be written after several attempts. Try again later.");
      }
    },
  );
  await boss.work(RECHECK_COPY, { pollingIntervalSeconds: 2, notifyPollingIntervalSeconds: 5 }, async ([job]: Job<RecheckJob>[]) => {
    if (job) await recheckImport(job.data);
  });
  console.log(`worker ready, writing with: ${write.model}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await boss.stop({ graceful: true, timeout: 20_000 });
    await closeDatabase();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
