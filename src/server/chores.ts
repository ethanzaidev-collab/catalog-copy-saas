/** Small jobs of the worker: the mail that goes with an invitation, and what has to happen when time passes. */
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { resumeForCredits, syncSubscription } from "./billing";
import { lockCredits, openPeriod } from "./credits";
import { withScope } from "./db";
import { env } from "./env";
import { sendMail } from "./mail";
import { INVITATION_DAYS } from "./operations/members";
import type { InvitationJob } from "./queues";
import { invitations, paymentEvents, people, teams } from "./schema";

const ROLE_WORDS = { owner: "an owner", editor: "an editor", reviewer: "a reviewer" };

export async function mailInvitation({ teamId, invitationId }: InvitationJob): Promise<"sent" | "skipped"> {
  const [found] = await withScope({ teamId }, (tx) =>
    tx
      .select({ email: invitations.email, role: invitations.role, team: teams.name, by: people.name })
      .from(invitations)
      .innerJoin(teams, eq(teams.id, invitations.teamId))
      .leftJoin(people, eq(people.id, invitations.invitedBy))
      .where(and(eq(invitations.teamId, teamId), eq(invitations.id, invitationId), isNull(invitations.answer), isNull(invitations.sentAt))),
  );
  if (!found) return "skipped";
  await sendMail({
    to: found.email,
    subject: `${found.by || "Somebody"} invites you to ${found.team} on Factseam`,
    lines: [
      `${found.by || "Somebody"} would like you to join ${found.team} as ${ROLE_WORDS[found.role]}.`,
      `Sign in with this address, ${found.email}, and you will find the invitation there. It is open for ${INVITATION_DAYS} days.`,
      "If you do not know this team, you can ignore this message.",
    ],
    button: { label: "Open Factseam", url: `${env().appUrl}/teams` },
  });
  await withScope({ teamId }, (tx) => tx.update(invitations).set({ sentAt: sql`now()` }).where(and(eq(invitations.teamId, teamId), eq(invitations.id, invitationId))));
  return "sent";
}

/**
 * A new month brings new credits without anybody telling us, and a renewal whose message got lost would leave a
 * team on its old period. The worker's role sees one team at a time, so the list comes from a function that
 * gives back ids and nothing else.
 */
export async function housekeeping(): Promise<{ resumed: number; synced: number }> {
  const { rows } = await withScope({}, (tx) => tx.execute<{ team_id: string; subscription_id: string | null }>(sql`select team_id, subscription_id from app.teams_to_look_after()`));
  // Long after the provider has given up sending one again, nobody needs to know that it was here.
  await withScope({}, (tx) => tx.delete(paymentEvents).where(sql`${paymentEvents.receivedAt} < now() - interval '90 days'`));
  let resumed = 0;
  let synced = 0;
  for (const { team_id: teamId, subscription_id: subscriptionId } of rows) {
    // One team whose subscription cannot be read must not keep the others from going on.
    try {
      if (subscriptionId) {
        await syncSubscription(subscriptionId);
        synced++;
      }
      resumed += await withScope({ teamId }, async (tx) => {
        await lockCredits(tx, teamId);
        await openPeriod(tx, teamId);
        return resumeForCredits(tx, teamId);
      });
    } catch (error) {
      console.error(`housekeeping, team ${teamId}: ${(error as Error).message}`);
    }
  }
  return { resumed, synced };
}
