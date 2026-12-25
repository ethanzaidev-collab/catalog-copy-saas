import type { Metadata } from "next";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";

export const metadata: Metadata = { title: "Members" };

export default async function Members({ params }: PageProps<"/t/[team]/members">) {
  const { team } = await params;
  const members = await read(operations.listMembers, team, {});
  return (
    <>
      <PageHead title="Members" />
      <ul className="max-w-2xl divide-y divide-line bg-paper">
        {members.map((member) => (
          <li key={member.userId} className="flex flex-wrap items-baseline gap-x-4 px-4 py-3">
            <span className="font-semibold">{member.name || member.email}</span>
            <span className="text-muted">{member.email}</span>
            <span className="ml-auto">{member.role}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
