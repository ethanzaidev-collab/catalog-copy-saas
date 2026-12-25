import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { rulesInWords } from "@/ui/rules";
import { PageHead } from "@/ui/shell";
import { When } from "@/ui/when";
import { read, readOwn } from "@/web/call";
import { PolicyForm } from "./policy";

export const metadata: Metadata = { title: "Rules" };


export default async function Rules({ params }: PageProps<"/t/[team]/rules">) {
  const { team } = await params;
  const sets = await read(operations.listRulesets, team, {});
  const policy = await read(operations.getPolicy, team, {});
  const me = await readOwn(operations.me, {});
  const mayWrite = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  return (
    <>
      <PageHead title="Rules">
        {mayWrite && (
          <Link className="button" href={`/t/${team}/rules/new`}>
            New rule set
          </Link>
        )}
      </PageHead>
      <div className="grid gap-12 lg:grid-cols-[1fr_24rem]">
        <section aria-labelledby="sets">
          <h2 id="sets" className="mb-1">
            What copy has to keep to
          </h2>
          <p className="mb-3 max-w-[65ch] text-muted">A batch keeps the version it was started with, so changing a set never changes copy that is already written.</p>
          <ul className="divide-y divide-line bg-paper">
            {sets.map((set) => (
              <li key={set.id} className="px-4 py-3">
                <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                  {mayWrite ? (
                    <Link className="link font-semibold" href={`/t/${team}/rules/${set.id}`}>
                      {set.name}
                    </Link>
                  ) : (
                    <span className="font-semibold">{set.name}</span>
                  )}
                  <span className="hint">
                    {set.version === 1 && !set.savedBy ? (
                      "Came with the team"
                    ) : (
                      <>
                        Version {set.version}, saved by {set.savedBy ?? "a former member"} on <When at={set.savedAt} as="day" />
                      </>
                    )}
                  </span>
                </p>
                {set.name !== set.channel && <p>For: {set.channel}</p>}
                <p className="text-muted">{rulesInWords(set.rules)}</p>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="approval">
          <h2 id="approval" className="mb-3">
            How copy gets approved
          </h2>
          <PolicyForm team={team} {...policy} />
        </section>
      </div>
    </>
  );
}
