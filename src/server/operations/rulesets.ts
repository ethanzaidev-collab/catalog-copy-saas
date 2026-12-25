import "server-only";
import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { findChannel } from "@/core/channels";
import { ruleSet, type RuleSet } from "@/core/ruleset";
import type { Tx } from "../db";
import { OperationError } from "../errors";
import { people, rulesets, rulesetVersions } from "../schema";
import { EDITOR, EVERYONE, gone, line, teamOperation, uuid } from "./core";

const latest = and(eq(rulesetVersions.rulesetId, rulesets.id), eq(rulesetVersions.version, rulesets.latestVersion));
const name = line("a name for this rule set", 60);

export const listRulesets = teamOperation({
  name: "rulesets.list",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team }) => {
    const rows = await tx
      .select({ id: rulesets.id, name: rulesets.name, version: rulesets.latestVersion, rules: rulesetVersions.rules, savedAt: rulesetVersions.createdAt, savedBy: people.name })
      .from(rulesets)
      .innerJoin(rulesetVersions, latest)
      .leftJoin(people, eq(people.id, rulesetVersions.createdBy))
      .where(and(eq(rulesets.teamId, team.id), isNull(rulesets.archivedAt)))
      .orderBy(asc(rulesets.createdAt), asc(rulesets.name));
    return rows.map((row) => ({ ...row, channel: findChannel(row.rules.channel)?.name ?? row.rules.channel }));
  },
});

async function nameIsFree(tx: Tx, teamId: string, wanted: string, except?: string): Promise<void> {
  const [taken] = await tx
    .select({ id: rulesets.id })
    .from(rulesets)
    .where(
      and(
        eq(rulesets.teamId, teamId),
        isNull(rulesets.archivedAt),
        sql`lower(${rulesets.name}) = lower(${wanted})`,
        except ? ne(rulesets.id, except) : undefined,
      ),
    );
  if (taken) throw new OperationError("invalid", `There is already a rule set called “${wanted}”.`);
}

export const createRuleset = teamOperation({
  name: "rulesets.create",
  roles: EDITOR,
  input: z.strictObject({ name, rules: ruleSet }),
  run: async ({ tx, team, userId, audit }, input) => {
    // Two people saving the same name at once: the lock lets one finish before the other looks.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rulesets ${team.id}`}, 0))`);
    await nameIsFree(tx, team.id, input.name);
    const [total] = await tx.select({ value: count() }).from(rulesets).where(and(eq(rulesets.teamId, team.id), isNull(rulesets.archivedAt)));
    if (total!.value >= 50) throw new OperationError("invalid", "A team can keep 50 rule sets. Archive one you no longer use first.");
    const [created] = await tx.insert(rulesets).values({ teamId: team.id, name: input.name }).returning({ id: rulesets.id });
    await tx.insert(rulesetVersions).values({ teamId: team.id, rulesetId: created!.id, version: 1, rules: input.rules, createdBy: userId });
    await audit("rules.created", created!.id, { name: input.name, after: input.rules });
    return { id: created!.id };
  },
});

export const updateRuleset = teamOperation({
  name: "rulesets.update",
  roles: EDITOR,
  input: z.strictObject({ rulesetId: uuid, version: z.int().min(1), name, rules: ruleSet }),
  run: async ({ tx, team, userId, audit }, input) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rulesets ${team.id}`}, 0))`);
    const [found] = await tx
      .select({ name: rulesets.name, version: rulesets.latestVersion, rules: rulesetVersions.rules })
      .from(rulesets)
      .innerJoin(rulesetVersions, latest)
      .where(and(eq(rulesets.teamId, team.id), eq(rulesets.id, input.rulesetId), isNull(rulesets.archivedAt)));
    if (!found) throw gone();
    if (found.version !== input.version) throw new OperationError("conflict", "Somebody saved these rules while you were editing them. Reload to see their version.");
    if (found.rules.channel !== input.rules.channel) throw new OperationError("invalid", "The channel of a rule set cannot be changed. Make a new set for the other channel.");
    await nameIsFree(tx, team.id, input.name, input.rulesetId);
    const version = found.version + 1;
    await tx.insert(rulesetVersions).values({ teamId: team.id, rulesetId: input.rulesetId, version, rules: input.rules, createdBy: userId });
    await tx.update(rulesets).set({ name: input.name, latestVersion: version }).where(and(eq(rulesets.teamId, team.id), eq(rulesets.id, input.rulesetId)));
    await audit("rules.changed", input.rulesetId, { name: input.name, version, ...changes({ name: found.name, ...found.rules }, { name: input.name, ...input.rules }) });
    return { version };
  },
});

/** Only what differs, so that the record says what was changed and not everything that was saved. */
export function changes(before: Record<string, unknown>, after: Record<string, unknown>): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const differs = Object.keys(after).filter((key) => JSON.stringify(sorted(before[key])) !== JSON.stringify(sorted(after[key])));
  const pick = (from: Record<string, unknown>) => Object.fromEntries(differs.map((key) => [key, from[key]]));
  return { before: pick(before), after: pick(after) };
}
/** PostgreSQL gives the keys of a stored object back in its own order. */
const sorted = (value: unknown): unknown =>
  value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;

export const archiveRuleset = teamOperation({
  name: "rulesets.archive",
  roles: EDITOR,
  input: z.strictObject({ rulesetId: uuid }),
  run: async ({ tx, team, audit }, { rulesetId }) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rulesets ${team.id}`}, 0))`);
    const left = await tx.select({ id: rulesets.id, name: rulesets.name }).from(rulesets).where(and(eq(rulesets.teamId, team.id), isNull(rulesets.archivedAt)));
    const found = left.find((row) => row.id === rulesetId);
    if (!found) throw gone();
    if (left.length === 1) throw new OperationError("invalid", "This is the last rule set. A team needs at least one.");
    await tx.update(rulesets).set({ archivedAt: sql`now()` }).where(and(eq(rulesets.teamId, team.id), eq(rulesets.id, rulesetId)));
    await audit("rules.archived", rulesetId, { name: found.name });
    return { archived: true as const };
  },
});

/** The current version of a set; null means the team's first one. */
export async function currentRules(tx: Tx, teamId: string, rulesetId: string | null): Promise<{ id: string; name: string; version: number; rules: RuleSet }> {
  const [found] = await tx
    .select({ id: rulesets.id, name: rulesets.name, version: rulesets.latestVersion, rules: rulesetVersions.rules })
    .from(rulesets)
    .innerJoin(rulesetVersions, latest)
    .where(and(eq(rulesets.teamId, teamId), rulesetId ? eq(rulesets.id, rulesetId) : undefined, isNull(rulesets.archivedAt)))
    .orderBy(asc(rulesets.createdAt), asc(rulesets.name))
    .limit(1);
  if (!found) throw gone();
  return found;
}
