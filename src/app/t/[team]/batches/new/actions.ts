"use server";

import { redirect } from "next/navigation";
import { operations } from "@/server/operations";
import { act } from "@/web/call";

export async function startBatch(team: string, importId: string | null, _: { problem?: string }, form: FormData): Promise<{ problem?: string }> {
  const kind = form.get("kind") === "check" ? "check" : "write";
  const result = await act(operations.createBatch, team, {
    kind,
    rulesetId: String(form.get("rules") ?? ""),
    importId,
    readyOnly: kind === "write" && form.get("readyOnly") === "on",
  });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/batches/${result.data.id}`);
}
