"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { operations } from "@/server/operations";
import type { Role } from "@/server/schema";
import { act } from "@/web/call";

export interface FormState {
  problem?: string;
}

export async function invite(team: string, _: FormState & { invited?: string }, form: FormData): Promise<FormState & { invited?: string }> {
  const email = String(form.get("email") ?? "");
  const result = await act(operations.invite, team, { email, role: String(form.get("role") ?? "") as Role });
  if (!result.ok) return { problem: result.message };
  refresh();
  return { invited: email };
}

export async function withdrawInvitation(team: string, invitationId: string): Promise<FormState> {
  const result = await act(operations.withdrawInvitation, team, { invitationId });
  refresh();
  return result.ok ? {} : { problem: result.message };
}

export async function setRole(team: string, userId: string, role: Role): Promise<FormState> {
  const result = await act(operations.setRole, team, { userId, role });
  refresh();
  return result.ok ? {} : { problem: result.message };
}

export async function removeMember(team: string, userId: string): Promise<FormState> {
  const result = await act(operations.removeMember, team, { userId });
  refresh();
  return result.ok ? {} : { problem: result.message };
}

export async function leaveTeam(team: string): Promise<FormState> {
  const result = await act(operations.leaveTeam, team, {});
  if (!result.ok) return { problem: result.message };
  redirect("/teams");
}

export async function createKey(team: string, _: FormState & { key?: string }, form: FormData): Promise<FormState & { key?: string }> {
  const result = await act(operations.createKey, team, { name: String(form.get("name") ?? "") });
  if (!result.ok) return { problem: result.message };
  refresh();
  return { key: result.data.key };
}

export async function revokeKey(team: string, keyId: string): Promise<FormState> {
  const result = await act(operations.revokeKey, team, { keyId });
  refresh();
  return result.ok ? {} : { problem: result.message };
}

export async function deleteTeam(team: string, _: FormState, form: FormData): Promise<FormState> {
  const result = await act(operations.deleteTeam, team, { confirm: String(form.get("confirm") ?? "") });
  if (!result.ok) return { problem: result.message };
  redirect("/teams");
}
