"use server";

import { refresh } from "next/cache";
import type { Copy } from "@/core/types";
import { operations } from "@/server/operations";
import { act, type Result } from "@/web/call";

export async function approveReady(team: string, batchId: string): Promise<Result<{ approved: number; held: number }>> {
  const result = await act(operations.approveReady, team, { batchId });
  if (result.ok) refresh();
  return result;
}

export async function approveItem(team: string, itemId: string, version: number, note: string): Promise<Result<unknown>> {
  const result = await act(operations.approveItem, team, { itemId, version, note });
  if (result.ok) refresh();
  return result;
}

export async function rejectItem(team: string, itemId: string, version: number, note: string): Promise<Result<unknown>> {
  const result = await act(operations.rejectItem, team, { itemId, version, note });
  if (result.ok) refresh();
  return result;
}

export async function editItem(team: string, itemId: string, version: number, copy: Copy): Promise<Result<unknown>> {
  const result = await act(operations.editItem, team, { itemId, version, copy });
  if (result.ok) refresh();
  return result;
}
