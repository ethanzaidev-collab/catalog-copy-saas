"use server";

import { redirect } from "next/navigation";
import { operations } from "@/server/operations";
import { actOwn } from "@/web/call";

export async function createTeam(_: { problem?: string }, form: FormData): Promise<{ problem?: string }> {
  const result = await actOwn(operations.createTeam, {
    personName: String(form.get("personName") ?? ""),
    teamName: String(form.get("teamName") ?? ""),
  });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${result.data.slug}/products/import`);
}

export async function answerInvitation(invitationId: string, _: { problem?: string }, form: FormData): Promise<{ problem?: string }> {
  const accept = form.get("answer") === "accept";
  const personName = String(form.get("personName") ?? "").trim();
  const result = await actOwn(operations.answerInvitation, { invitationId, accept, ...(accept && personName ? { personName } : {}) });
  if (!result.ok) return { problem: result.message };
  redirect(result.data.slug ? `/t/${result.data.slug}` : "/teams");
}
