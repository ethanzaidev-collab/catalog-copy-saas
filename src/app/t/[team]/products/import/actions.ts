"use server";

import { redirect } from "next/navigation";
import type { Mapping } from "@/core/csv/read";
import { operations } from "@/server/operations";
import { act } from "@/web/call";

export async function uploadFile(team: string, _: { problem?: string }, form: FormData): Promise<{ problem?: string }> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { problem: "Choose a CSV file first." };
  const result = await act(operations.uploadFile, team, { filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/products/import/${result.data.id}`);
}

export async function commitImport(team: string, importId: string, mapping: Mapping): Promise<{ problem?: string }> {
  const result = await act(operations.commitImport, team, { importId, mapping });
  if (!result.ok) return { problem: result.message };
  redirect(`/t/${encodeURIComponent(team)}/products/import/${importId}`);
}
