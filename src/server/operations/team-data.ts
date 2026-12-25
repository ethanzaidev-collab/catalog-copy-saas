import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { OperationError } from "../errors";
import { closeCheckout, forgetCustomer, paymentProblem, stripe } from "../payments";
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
import { lockBilling } from "./billing";
import { OWNER, teamOperation } from "./core";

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

export const deleteTeam = teamOperation({
  name: "team.delete",
  roles: OWNER,
  input: z.strictObject({ confirm: z.string().max(200) }),
  run: async ({ tx, team }, { confirm }) => {
    if (confirm.trim() !== team.name) throw new OperationError("invalid", `Write the name of the team, ${team.name}, exactly as it is here.`);
    await lockBilling(tx, team.id);
    const [billing] = await tx.select().from(subscriptions).where(eq(subscriptions.teamId, team.id)).for("update");
    if (billing?.customerId) {
      // First the payments: a team that is gone here must not go on being charged there, nor be able to pay in a tab left open.
      try {
        if (billing.checkoutId) await closeCheckout(stripe(), billing.checkoutId);
        await forgetCustomer(stripe(), billing.customerId);
      } catch (error) {
        throw paymentProblem(error);
      }
    }
    if (billing?.subscriptionId) await tx.delete(paymentEvents).where(eq(paymentEvents.objectId, billing.subscriptionId));
    await tx.execute(sql`delete from pgboss.job where data ->> 'teamId' = ${team.id} or data ->> 'subscriptionId' = ${billing?.subscriptionId ?? ""}`);
    // Everything else hangs on this row.
    await tx.delete(teams).where(eq(teams.id, team.id));
    return { deleted: true as const };
  },
});
