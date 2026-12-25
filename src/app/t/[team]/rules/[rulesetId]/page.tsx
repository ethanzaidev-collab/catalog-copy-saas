import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findChannel } from "@/core/channels";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read, readOwn } from "@/web/call";
import { archiveRules, saveRules } from "../actions";
import { RulesForm } from "../form";

export const metadata: Metadata = { title: "Change the rules" };

export default async function EditRules({ params }: PageProps<"/t/[team]/rules/[rulesetId]">) {
  const { team, rulesetId } = await params;
  const sets = await read(operations.listRulesets, team, {});
  const set = sets.find((item) => item.id === rulesetId);
  const channel = set && findChannel(set.rules.channel);
  const me = await readOwn(operations.me, {});
  if (!set || !channel || me.teams.find((item) => item.slug === team)?.role === "reviewer") notFound();
  return (
    <>
      <PageHead title={set.name} below={`Version ${set.version}. Saving makes version ${set.version + 1}; running and finished batches keep theirs.`} />
      <RulesForm
        key={set.version}
        back={`/t/${team}/rules`}
        name={set.name}
        rules={set.rules}
        channels={[channel]}
        save={saveRules.bind(null, team, set.id, set.version)}
        {...(sets.length > 1 ? { archive: archiveRules.bind(null, team, set.id) } : {})}
      />
    </>
  );
}
