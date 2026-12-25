import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { Narrow } from "@/ui/shell";
import { readOwn } from "@/web/call";
import { signOut } from "../sign-in/actions";
import { CreateTeamForm } from "./form";

export const metadata: Metadata = { title: "Your teams" };

export default async function Teams() {
  const me = await readOwn(operations.me, {});
  return (
    <Narrow title={me.teams.length > 0 ? "Your teams" : "Set up your team"}>
      {me.teams.length > 0 ? (
        <>
          <ul className="mb-10 divide-y divide-line border-y border-line bg-paper">
            {me.teams.map((team) => (
              <li key={team.slug}>
                <Link href={`/t/${team.slug}`} className="flex items-baseline justify-between gap-4 px-4 py-3 no-underline hover:bg-thread-soft">
                  <span className="font-semibold">{team.name}</span>
                  <span className="hint">{team.role}</span>
                </Link>
              </li>
            ))}
          </ul>
          <details>
            <summary className="link mb-4 w-fit">Create another team</summary>
            <CreateTeamForm name={me.name} />
          </details>
        </>
      ) : (
        <>
          <p className="mb-6">Products, copy and members belong to a team. You can invite colleagues later.</p>
          <CreateTeamForm name={me.name} />
        </>
      )}
      <form action={signOut} className="mt-10 border-t border-line pt-4">
        <p className="hint">
          Signed in as {me.email}.{" "}
          <button className="link text-ink">Sign out</button>
        </p>
      </form>
    </Narrow>
  );
}
