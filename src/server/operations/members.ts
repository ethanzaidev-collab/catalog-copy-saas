import "server-only";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../db";
import { OperationError } from "../errors";
import { enqueueInvitation } from "../queue";
import { auditEvents, invitations, memberships, people, ROLES, teams, type Role } from "../schema";
import { EVERYONE, gone, line, OWNER, personOperation, teamOperation, uuid } from "./core";

export const INVITATION_DAYS = 7;
/** A team that sends more than this in a day is not inviting colleagues. */
const PER_DAY = 30;
const role = z.enum(ROLES, "Choose a role.");
const open = () => and(isNull(invitations.answer), gt(invitations.expiresAt, sql`now()`));

/** Changes to who is in a team wait for each other. Otherwise two owners could remove one another at the same moment. */
const lockTeam = (tx: Tx, teamId: string) => tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for("update");

async function otherOwner(tx: Tx, teamId: string, userId: string): Promise<boolean> {
  const owners = await tx.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.teamId, teamId), eq(memberships.role, "owner")));
  return owners.some((owner) => owner.userId !== userId);
}

export const listMembers = teamOperation({
  name: "members.list",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team, userId, role: own }) => {
    const members = await tx
      .select({ userId: memberships.userId, role: memberships.role, name: people.name, email: people.email })
      .from(memberships)
      .innerJoin(people, eq(people.id, memberships.userId))
      .where(eq(memberships.teamId, team.id))
      .orderBy(asc(people.email));
    const invited = await tx
      .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt })
      .from(invitations)
      .where(and(eq(invitations.teamId, team.id), open()))
      .orderBy(asc(invitations.email));
    return { members: members.map((member) => ({ ...member, self: member.userId === userId })), invited, mayChange: own === "owner" };
  },
});

export const invite = teamOperation({
  name: "members.invite",
  roles: OWNER,
  input: z.strictObject({ email: z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a complete e-mail address, like name@company.example.")), role }),
  run: async ({ tx, team, userId, audit }, input) => {
    await lockTeam(tx, team.id);
    const [member] = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .innerJoin(people, eq(people.id, memberships.userId))
      .where(and(eq(memberships.teamId, team.id), sql`lower(${people.email}) = ${input.email}`));
    if (member) throw new OperationError("invalid", `${input.email} is already in this team.`);
    const [{ sent }] = (await tx
      .select({ sent: sql<number>`count(*)::int` })
      .from(invitations)
      .where(and(eq(invitations.teamId, team.id), gt(invitations.createdAt, sql`now() - interval '1 day'`)))) as [{ sent: number }];
    if (sent >= PER_DAY) throw new OperationError("limited", `A team can send ${PER_DAY} invitations a day. Try again tomorrow.`);
    // A new invitation takes the place of an open one, so the last role that was chosen counts.
    await tx
      .update(invitations)
      .set({ answer: "withdrawn", answeredAt: sql`now()` })
      .where(and(eq(invitations.teamId, team.id), eq(invitations.email, input.email), isNull(invitations.answer)));
    const [created] = await tx
      .insert(invitations)
      .values({ teamId: team.id, ...input, invitedBy: userId, expiresAt: sql`now() + make_interval(days => ${INVITATION_DAYS})` })
      .returning({ id: invitations.id });
    await enqueueInvitation(tx, { teamId: team.id, invitationId: created!.id });
    await audit("member.invited", created!.id, input);
    return { id: created!.id };
  },
});

export const withdrawInvitation = teamOperation({
  name: "members.withdrawInvitation",
  roles: OWNER,
  input: z.strictObject({ invitationId: uuid }),
  run: async ({ tx, team, audit }, { invitationId }) => {
    const [taken] = await tx
      .update(invitations)
      .set({ answer: "withdrawn", answeredAt: sql`now()` })
      .where(and(eq(invitations.teamId, team.id), eq(invitations.id, invitationId), isNull(invitations.answer)))
      .returning({ email: invitations.email });
    if (!taken) throw gone();
    await audit("member.invitationWithdrawn", invitationId, { email: taken.email });
    return { withdrawn: true as const };
  },
});

async function member(tx: Tx, teamId: string, userId: string): Promise<{ role: Role; email: string }> {
  const [found] = await tx
    .select({ role: memberships.role, email: people.email })
    .from(memberships)
    .innerJoin(people, eq(people.id, memberships.userId))
    .where(and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)));
  if (!found) throw gone();
  return found;
}
const who = z.string().min(1).max(64);

export const setRole = teamOperation({
  name: "members.setRole",
  roles: OWNER,
  input: z.strictObject({ userId: who, role }),
  run: async ({ tx, team, audit }, { userId, role: next }) => {
    await lockTeam(tx, team.id);
    const found = await member(tx, team.id, userId);
    if (found.role === next) return { role: next };
    if (found.role === "owner" && !(await otherOwner(tx, team.id, userId))) throw new OperationError("invalid", "A team needs an owner. Make somebody else an owner first.");
    await tx.update(memberships).set({ role: next }).where(and(eq(memberships.teamId, team.id), eq(memberships.userId, userId)));
    await audit("member.roleChanged", userId, { email: found.email, before: { role: found.role }, after: { role: next } });
    return { role: next };
  },
});

export const removeMember = teamOperation({
  name: "members.remove",
  roles: OWNER,
  input: z.strictObject({ userId: who }),
  run: async ({ tx, team, audit }, { userId }) => {
    await lockTeam(tx, team.id);
    const found = await member(tx, team.id, userId);
    if (found.role === "owner" && !(await otherOwner(tx, team.id, userId))) throw new OperationError("invalid", "A team needs an owner. Make somebody else an owner first.");
    await tx.delete(memberships).where(and(eq(memberships.teamId, team.id), eq(memberships.userId, userId)));
    await audit("member.removed", userId, { email: found.email });
    return { removed: true as const };
  },
});

export const leaveTeam = teamOperation({
  name: "members.leave",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team, userId, audit }) => {
    await lockTeam(tx, team.id);
    const found = await member(tx, team.id, userId);
    if (found.role === "owner" && !(await otherOwner(tx, team.id, userId))) throw new OperationError("invalid", "You are the only owner. Make somebody else an owner first, or delete the team.");
    await audit("member.left", userId, { email: found.email });
    await tx.delete(memberships).where(and(eq(memberships.teamId, team.id), eq(memberships.userId, userId)));
    return { left: true as const };
  },
});

/** Row security shows a person the invitations sent to their own address, which they have proved to read. */
export const myInvitations = personOperation({
  name: "invitations.mine",
  input: z.strictObject({}),
  run: async ({ tx }) => {
    const rows = await tx.select().from(invitations).where(open()).orderBy(asc(invitations.createdAt)).limit(50);
    const shown = [];
    for (const row of rows) {
      // The name of a team is only visible from inside it, so each one is looked up in its own scope.
      await tx.execute(sql`select set_config('app.team_id', ${row.teamId}, true)`);
      const [team] = await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, row.teamId));
      if (team) shown.push({ id: row.id, team: team.name, role: row.role, expiresAt: row.expiresAt });
    }
    await tx.execute(sql`select set_config('app.team_id', '', true)`);
    return shown;
  },
});

export const answerInvitation = personOperation({
  name: "invitations.answer",
  input: z.strictObject({ invitationId: uuid, accept: z.boolean(), personName: line("your name", 80).optional() }),
  run: async ({ tx, userId }, { invitationId, accept, personName }) => {
    const [found] = await tx.select().from(invitations).where(and(eq(invitations.id, invitationId), open()));
    if (!found) throw new OperationError("not_found", "This invitation is no longer open. Ask the team for a new one.");
    if (personName) await tx.update(people).set({ name: personName }).where(eq(people.id, userId));
    await tx.execute(sql`select set_config('app.team_id', ${found.teamId}, true)`);
    const [answered] = await tx
      .update(invitations)
      .set({ answer: accept ? "accepted" : "declined", answeredAt: sql`now()` })
      .where(and(eq(invitations.id, invitationId), isNull(invitations.answer)))
      .returning({ role: invitations.role });
    if (!answered) throw new OperationError("not_found", "This invitation is no longer open. Ask the team for a new one.");
    // Somebody who is a member already keeps the role they have.
    if (accept) await tx.insert(memberships).values({ teamId: found.teamId, userId, role: answered.role }).onConflictDoNothing();
    await tx.insert(auditEvents).values({ teamId: found.teamId, actorId: userId, action: accept ? "member.joined" : "member.declined", target: invitationId, detail: { email: found.email, role: found.role } });
    const [team] = await tx.select({ slug: teams.slug }).from(teams).where(eq(teams.id, found.teamId));
    return { slug: accept ? team!.slug : null };
  },
});
