import Link from "next/link";
import { notFound } from "next/navigation";
import { env } from "@/server/env";
import { operations } from "@/server/operations";
import { ScrollToTop } from "@/ui/scroll";
import { Wordmark } from "@/ui/shell";
import { TeamNav } from "@/ui/team-nav";
import { readOwn } from "@/web/call";
import { signOut } from "../../sign-in/actions";

export default async function TeamLayout({ children, params }: LayoutProps<"/t/[team]">) {
  const { team: slug } = await params;
  const me = await readOwn(operations.me, {});
  const team = me.teams.find((item) => item.slug === slug);
  if (!team) notFound();
  const { llm } = env();
  return (
    <>
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-page flex-wrap items-center gap-x-4 gap-y-1 px-6 sm:gap-x-8 py-2.5">
          <Link href={`/t/${slug}`} className="no-underline">
            <Wordmark />
          </Link>
          <TeamNav slug={slug} owner={team.role === "owner"} />
          <div className="ml-auto flex items-center gap-4 text-[0.9375rem]">
            {me.operator && (
              <Link href="/operator" className="link">
                Operator
              </Link>
            )}
            <Link href="/teams" className="link max-sm:max-w-36 max-sm:truncate">
              {team.name}
            </Link>
            <span className="hint max-sm:sr-only">{team.role}</span>
            <form action={signOut}>
              <button className="link">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      {llm.provider === "offline" && (
        <div className="border-b border-line">
          <p className="hint mx-auto max-w-page px-6 py-1.5">
            <strong className="text-ink">Offline demo.</strong> A scripted stand-in writes the copy, because {llm.reason}.<span className="max-sm:hidden"> It slips in an unsupported claim now and then.</span>
          </p>
        </div>
      )}
      <ScrollToTop />
      <main className="mx-auto max-w-page px-6 py-8">{children}</main>
    </>
  );
}
