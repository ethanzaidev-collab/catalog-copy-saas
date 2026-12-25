import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CHANNELS } from "@/core/channels";
import { defaultRules } from "@/core/ruleset";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read, readOwn } from "@/web/call";
import { createRules } from "../actions";
import { RulesForm } from "../form";

export const metadata: Metadata = { title: "New rule set" };

export default async function NewRules({ params }: PageProps<"/t/[team]/rules/new">) {
  const { team } = await params;
  await read(operations.getPolicy, team, {});
  const me = await readOwn(operations.me, {});
  if (me.teams.find((item) => item.slug === team)?.role === "reviewer") notFound();
  return (
    <>
      <PageHead title="New rule set" />
      <RulesForm back={`/t/${team}/rules`} name="" rules={defaultRules(CHANNELS[0]!)} channels={CHANNELS} save={createRules.bind(null, team)} />
    </>
  );
}
