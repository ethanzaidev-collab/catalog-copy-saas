"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { RuleSet } from "@/core/ruleset";
import { operations } from "@/server/operations";
import { act } from "@/web/call";

export interface FormState {
  problem?: string;
}

function rulesFrom(form: FormData): RuleSet {
  const text = (name: string) => String(form.get(name) ?? "");
  // An empty field becomes NaN and is refused by the operation, instead of counting as zero.
  const whole = (name: string) => (text(name).trim() === "" ? Number.NaN : Number(text(name)));
  return {
    channel: text("channel"),
    title: { max: whole("titleMax") },
    bullets: { min: whole("bulletsMin"), max: whole("bulletsMax"), maxLength: whole("bulletLength") },
    description: { max: whole("descriptionMax") },
    tone: text("tone") as RuleSet["tone"],
    avoid: text("avoid")
      .split(/[,\n]/)
      .map((word) => word.trim())
      .filter(Boolean),
    sample: text("sample"),
  };
}

export async function createRules(team: string, _: FormState, form: FormData): Promise<FormState> {
  const result = await act(operations.createRuleset, team, { name: String(form.get("name") ?? ""), rules: rulesFrom(form) });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/rules`);
}

export async function saveRules(team: string, rulesetId: string, version: number, _: FormState, form: FormData): Promise<FormState> {
  const result = await act(operations.updateRuleset, team, { rulesetId, version, name: String(form.get("name") ?? ""), rules: rulesFrom(form) });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/rules`);
}

export async function archiveRules(team: string, rulesetId: string): Promise<FormState> {
  const result = await act(operations.archiveRuleset, team, { rulesetId });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/rules`);
}

export async function savePolicy(team: string, _: FormState & { saved?: boolean }, form: FormData): Promise<FormState & { saved?: boolean }> {
  const result = await act(operations.setPolicy, team, { approveTogether: form.get("approveTogether") === "on", secondPerson: form.get("secondPerson") === "on" });
  if (!result.ok) return { problem: result.message };
  refresh();
  return { saved: true };
}
