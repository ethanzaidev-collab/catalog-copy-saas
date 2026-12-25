import "server-only";
import { count, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { currentPeriod, planInForce } from "@/core/plans";
import { withScope } from "../db";
import { OperationError } from "../errors";
import { asOperator } from "../operator-db";
import { retryJob } from "../queue";
import { QUEUES } from "../queues";
import { auditEvents, batches, drafts, items, memberships, paymentEvents, subscriptions, teams, usagePeriods } from "../schema";
import { writeFailedAgain } from "./batches";
import { gone, operatorOperation, uuid } from "./core";

interface JobRow extends Record<string, unknown> {
  id: string;
  name: string;
  team_id: string | null;
  error: string | null;
  retry_count: number;
  failed_at: Date | null;
}
interface QueueRow extends Record<string, unknown> {
  name: string;
  waiting: number;
  active: number;
  failed: number;
  oldest: number | null;
}

/** Everything on the operator's page. Names of teams and numbers; no products, no copy, no people. */
export const overview = operatorOperation({
  name: "operator.overview",
  input: z.strictObject({}),
  run: async () =>
    asOperator(async (tx) => {
      const { rows: queues } = await tx.execute<QueueRow>(sql`
        select name,
          (count(*) filter (where state in ('created', 'retry')))::int as waiting,
          (count(*) filter (where state = 'active'))::int as active,
          (count(*) filter (where state = 'failed'))::int as failed,
          extract(epoch from now() - min(created_on) filter (where state in ('created', 'retry') and start_after <= now()))::int as oldest
        from pgboss.job group by name`);
      const { rows: failures } = await tx.execute<JobRow>(sql`
        select id, name, data ->> 'teamId' as team_id, left(output ->> 'message', 300) as error, retry_count, completed_on as failed_at
        from pgboss.job where state = 'failed' order by completed_on desc limit 50`);

      const all = await tx.select().from(teams).orderBy(desc(teams.createdAt)).limit(500);
      const by = <Row extends { teamId: string }>(rows: Row[]) => new Map(rows.map((row) => [row.teamId, row]));
      const billing = by(await tx.select().from(subscriptions));
      const members = by(await tx.select({ teamId: memberships.teamId, value: count() }).from(memberships).groupBy(memberships.teamId));
      const running = by(
        await tx
          .select({
            teamId: batches.teamId,
            total: count(),
            running: sql<number>`(count(*) filter (where ${batches.status} = 'running'))::int`,
            stopped: sql<number>`(count(*) filter (where ${batches.pauseReason} = 'credits'))::int`,
          })
          .from(batches)
          .groupBy(batches.teamId),
      );
      const tokens = by(
        await tx
          .select({ teamId: drafts.teamId, input: sql<number>`coalesce(sum(${drafts.tokensIn}), 0)::float8`, output: sql<number>`coalesce(sum(${drafts.tokensOut}), 0)::float8`, last: sql<Date | null>`max(${drafts.createdAt})`.mapWith(drafts.createdAt) })
          .from(drafts)
          .groupBy(drafts.teamId),
      );
      const usage = await tx.select().from(usagePeriods);
      const now = new Date();
      const failed = await tx
        .select({ batchId: items.batchId, teamId: items.teamId, value: count(), error: sql<string | null>`max(${items.error})` })
        .from(items)
        .where(eq(items.status, "failed"))
        .groupBy(items.batchId, items.teamId)
        .orderBy(desc(sql`max(${items.updatedAt})`))
        .limit(50);
      const events = await tx.select().from(paymentEvents).orderBy(desc(paymentEvents.receivedAt)).limit(20);
      const [late] = await tx.select({ value: count() }).from(paymentEvents).where(sql`${paymentEvents.processedAt} is null and ${paymentEvents.receivedAt} < now() - interval '5 minutes'`);
      const names = new Map(all.map((team) => [team.id, team.name]));
      const known = new Set(QUEUES.map((queue) => queue.name));
      return {
        queues: QUEUES.map(({ name }) => queues.find((row) => row.name === name) ?? { name, waiting: 0, active: 0, failed: 0, oldest: null }),
        failures: failures
          .filter((row) => known.has(row.name))
          .map((row) => ({ id: row.id, queue: row.name, team: row.team_id ? (names.get(row.team_id) ?? "a deleted team") : null, error: row.error, attempts: row.retry_count + 1, at: row.failed_at })),
        unwritten: failed.map((row) => ({ batchId: row.batchId, team: names.get(row.teamId) ?? "", products: row.value, error: row.error })),
        teams: all.map((team) => {
          const state = billing.get(team.id);
          const { start } = currentPeriod(state, now);
          const period = usage.find((row) => row.teamId === team.id && row.periodStart.getTime() === start.getTime());
          const plan = planInForce(state);
          return {
            id: team.id,
            name: team.name,
            createdAt: team.createdAt,
            plan: plan.name,
            status: state?.status ?? "none",
            members: members.get(team.id)?.value ?? 0,
            used: period?.used ?? 0,
            allowance: Math.max(period?.allowance ?? 0, plan.credits),
            batches: running.get(team.id)?.total ?? 0,
            running: running.get(team.id)?.running ?? 0,
            stopped: running.get(team.id)?.stopped ?? 0,
            tokensIn: tokens.get(team.id)?.input ?? 0,
            tokensOut: tokens.get(team.id)?.output ?? 0,
            lastWritten: tokens.get(team.id)?.last ?? null,
          };
        }),
        events: events.map(({ id, type, receivedAt, processedAt, outcome }) => ({ id, type, receivedAt, processedAt, outcome })),
        lateEvents: late!.value,
      };
    }),
});

export const retryFailedJob = operatorOperation({
  name: "operator.retryJob",
  input: z.strictObject({ queue: z.string().refine((name) => QUEUES.some((queue) => queue.name === name), "There is no such queue."), jobId: uuid }),
  run: async (_, { queue, jobId }) => {
    const { rows } = await asOperator((tx) => tx.execute<{ team_id: string | null }>(sql`select data ->> 'teamId' as team_id from pgboss.job where name = ${queue} and id = ${jobId}::uuid and state = 'failed'`));
    if (!rows[0]) throw gone();
    await retryJob(queue, jobId);
    return { retried: true as const };
  },
});

/** Writes again what failed in a batch. The team sees in its record that this was done from outside. */
export const retryFailedItems = operatorOperation({
  name: "operator.retryBatch",
  input: z.strictObject({ batchId: uuid }),
  run: async (_, { batchId }) => {
    const [batch] = await asOperator((tx) => tx.select({ teamId: batches.teamId }).from(batches).where(eq(batches.id, batchId)));
    if (!batch) throw gone();
    return withScope({ teamId: batch.teamId }, async (tx) => {
      const again = await writeFailedAgain(tx, batch.teamId, batchId);
      if (again === 0) throw new OperationError("invalid", "Nothing in this batch has failed.");
      await tx.insert(auditEvents).values({ teamId: batch.teamId, actorId: null, action: "batch.retried", target: batchId, detail: { products: again } });
      return { again };
    });
  },
});
