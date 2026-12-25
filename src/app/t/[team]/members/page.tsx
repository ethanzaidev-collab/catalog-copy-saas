import type { Metadata } from "next";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read, readOwn } from "@/web/call";
import { DeleteTeam, InviteForm, Keys, Leave, MemberActions, Withdraw } from "./people";

export const metadata: Metadata = { title: "Team" };

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const ROLES = { owner: "Owner", editor: "Editor", reviewer: "Reviewer" };

export default async function Team({ params }: PageProps<"/t/[team]/members">) {
  const { team } = await params;
  const { members, invited, mayChange } = await read(operations.listMembers, team, {});
  const me = await readOwn(operations.me, {});
  const name = me.teams.find((item) => item.slug === team)!.name;
  const keys = mayChange ? await read(operations.listKeys, team, {}) : [];
  return (
    <>
      <PageHead title="Team" below={name}>
        <Leave team={team} />
      </PageHead>
      <div className="grid gap-12 lg:grid-cols-[1fr_24rem]">
        <section aria-labelledby="members">
          <h2 id="members" className="mb-3">
            Members
          </h2>
          <ul className="divide-y divide-line bg-paper">
            {members.map((member) => (
              <li key={member.userId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                  <span className="font-semibold">{member.name || member.email}</span>
                  {member.self && <span className="hint ml-2">you</span>}
                  {member.name && <span className="block text-muted">{member.email}</span>}
                </span>
                {mayChange ? <MemberActions team={team} userId={member.userId} role={member.role} name={member.name || member.email} self={member.self} /> : <span>{ROLES[member.role]}</span>}
              </li>
            ))}
          </ul>
          {invited.length > 0 && (
            <>
              <h2 className="mt-8 mb-3">Invited</h2>
              <ul className="divide-y divide-line bg-paper">
                {invited.map((invitation) => (
                  <li key={invitation.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                    <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                      {invitation.email}
                      <span className="hint block">
                        {ROLES[invitation.role]}, open until {day.format(invitation.expiresAt)}
                      </span>
                    </span>
                    {mayChange && <Withdraw team={team} invitationId={invitation.id} email={invitation.email} />}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        {mayChange && <InviteForm team={team} />}
      </div>

      {mayChange && (
        <div className="mt-16 grid gap-12 border-t border-line pt-10 lg:grid-cols-2">
          <Keys team={team} keys={keys.map(({ id, name: label, shown, createdAt, lastUsedAt }) => ({ id, name: label, shown, createdAt, lastUsedAt }))} />
          <section aria-labelledby="data">
            <h2 id="data" className="mb-1">
              The team’s data
            </h2>
            <p className="mb-4 max-w-[60ch] text-muted">
              Products, every version of the copy, decisions, rules, members and the record, in one JSON file. After that you can delete all of it.
            </p>
            <p className="mb-8">
              <a className="button" href={`/t/${team}/members/export`} download>
                Download everything
              </a>
            </p>
            <DeleteTeam team={team} name={name} />
          </section>
        </div>
      )}
    </>
  );
}
