import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { auditEvents, memberships, people, teams } from "../schema";
import { EVERYONE, personOperation, teamOperation } from "./core";

const line = (what: string, max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters for ${what}.`));

export const me = personOperation({
  name: "account.me",
  input: z.strictObject({}),
  run: async ({ tx, userId }) => {
    const [person] = await tx.select().from(people).where(eq(people.id, userId));
    const joined = await tx
      .select({ slug: teams.slug, name: teams.name, role: memberships.role })
      .from(memberships)
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .where(eq(memberships.userId, userId))
      .orderBy(asc(teams.name));
    return { name: person?.name ?? "", email: person?.email ?? "", teams: joined };
  },
});

function slugFrom(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 30)
    .replace(/^-+|-+$/g, "");
  return base || "team";
}

export const createTeam = personOperation({
  name: "teams.create",
  input: z.strictObject({ personName: line("your name", 80), teamName: line("a team name", 80) }),
  run: async ({ tx, userId }, { personName, teamName }) => {
    await tx.update(people).set({ name: personName }).where(eq(people.id, userId));
    const id = randomUUID();
    await tx.execute(sql`select set_config('app.team_id', ${id}, true)`);
    let slug = slugFrom(teamName);
    for (;;) {
      // Another team's slug is invisible here, but the unique index still sees it.
      const created = await tx.insert(teams).values({ id, slug, name: teamName }).onConflictDoNothing().returning({ slug: teams.slug });
      if (created.length > 0) break;
      slug = `${slugFrom(teamName)}-${randomBytes(3).toString("hex")}`;
    }
    await tx.insert(memberships).values({ teamId: id, userId, role: "owner" });
    await tx.insert(auditEvents).values({ teamId: id, actorId: userId, action: "team.created", target: slug, detail: { name: teamName } });
    return { slug };
  },
});

export const listMembers = teamOperation({
  name: "teams.members",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team }) =>
    tx
      .select({ userId: memberships.userId, role: memberships.role, name: people.name, email: people.email })
      .from(memberships)
      .innerJoin(people, eq(people.id, memberships.userId))
      .where(eq(memberships.teamId, team.id))
      .orderBy(asc(people.email)),
});
