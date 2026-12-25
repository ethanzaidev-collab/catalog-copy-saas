import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Tx } from "../db";
import { OperationError } from "../errors";
import { closeCheckout, forgetCustomer, patiently, paymentProblem, stripe } from "../payments";
import {
  apiKeys,
  auditEvents,
  batches,
  credits,
  decisions,
  deliveries,
  drafts,
  imports,
  invitations,
  items,
  memberships,
  paymentEvents,
  people,
  products,
  rulesets,
  rulesetVersions,
  spotChecks,
  subscriptions,
  teams,
  usagePeriods,
} from "../schema";
import { BILLING, hold, letGo } from "./billing";
import { outside, OWNER, teamOperation } from "./core";

/** Every table with a team's data. tests/db/team-data.test.ts compares this with the database. */
export const TEAM_TABLES = {
  memberships,
  invitations,
  rulesets,
  rulesetVersions,
  imports,
  products,
  batches,
  items,
  drafts,
  decisions,
  spotChecks,
  deliveries,
  subscriptions,
  usagePeriods,
  credits,
  apiKeys,
  auditEvents,
} as const satisfies Record<string, PgTable & { teamId: PgColumn }>;

/** Not in the file: a key's hash is of no use to anybody but us. */
const LEFT_OUT = new Set(["hash"]);

export const exportTeam = teamOperation({
  name: "team.export",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team, audit }) => {
    const data: Record<string, unknown> = {};
    let rows = 0;
    for (const [name, table] of Object.entries(TEAM_TABLES)) {
      const found = await tx.select().from(table).where(eq(table.teamId, team.id));
      rows += found.length;
      data[name] = found.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "teamId" && !LEFT_OUT.has(key))));
    }
    const ids = (await tx.select({ id: memberships.userId }).from(memberships).where(eq(memberships.teamId, team.id))).map((row) => row.id);
    data.people = await tx.select().from(people).where(inArray(people.id, ids));
    await audit("team.exported", null, { rows });
    const { id, slug, name } = team;
    return { filename: `factseam-${slug}.json`, json: JSON.stringify({ exportedAt: new Date().toISOString(), team: { id, slug, name }, ...data }, null, 1) };
  },
});

/** The rows that are not the team's own and would otherwise outlive it, and then the team. Everything else hangs on that row. */
async function remove(tx: Tx, teamId: string): Promise<{ deleted: true }> {
  const [billing] = await tx.select({ subscriptionId: subscriptions.subscriptionId }).from(subscriptions).where(eq(subscriptions.teamId, teamId)).for("update");
  if (billing?.subscriptionId) await tx.delete(paymentEvents).where(eq(paymentEvents.objectId, billing.subscriptionId));
  await tx.execute(sql`delete from pgboss.job where data ->> 'teamId' = ${teamId} or data ->> 'subscriptionId' = ${billing?.subscriptionId ?? ""}`);
  await tx.delete(teams).where(eq(teams.id, teamId));
  return { deleted: true };
}

export const deleteTeam = teamOperation({
  name: "team.delete",
  roles: OWNER,
  input: z.strictObject({ confirm: z.string().max(200) }),
  run: async (context, { confirm }) => {
    const { tx, team } = context;
    if (confirm.trim() !== team.name) throw new OperationError("invalid", `Write the name of the team, ${team.name}, exactly as it is here.`);
    // Refused while a checkout page is being opened for this team; and none is opened from here on.
    const held = await hold(context);
    const { customerId, checkoutId } = held;
    if (!customerId) return remove(tx, team.id);

    return outside(async (again) => {
      // First the payments: a team that is gone here must not go on being charged there, nor be able to pay in a tab left open.
      const { call, timeUp } = patiently(BILLING.patience);
      try {
        if (checkoutId) await call(() => closeCheckout(stripe(), checkoutId));
        await call(() => forgetCustomer(stripe(), customerId));
      } catch (error) {
        if (!timeUp.aborted) await letGo(again, held);
        throw paymentProblem(error);
      }
      // Whatever has happened to the note by now: the customer is gone at the provider, and so the team goes here.
      return again(({ tx }) => remove(tx, team.id));
    });
  },
});
