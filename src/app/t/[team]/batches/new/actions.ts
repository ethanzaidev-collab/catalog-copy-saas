"use server";

import { redirect } from "next/navigation";
import type { Voice } from "@/core/types";
import { operations } from "@/server/operations";
import { act } from "@/web/call";

export async function startBatch(team: string, importId: string | null, _: { problem?: string }, form: FormData): Promise<{ problem?: string }> {
  const text = (name: string) => String(form.get(name) ?? "");
  const result = await act(operations.createBatch, team, {
    channel: text("channel"),
    importId,
    voice: {
      tone: text("tone") as Voice["tone"],
      avoid: text("avoid")
        .split(/[,\n]/)
        .map((word) => word.trim())
        .filter(Boolean),
      sample: text("sample"),
    },
  });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/batches/${result.data.id}`);
}
