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
