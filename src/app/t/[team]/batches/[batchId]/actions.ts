"use server";

import { refresh } from "next/cache";
import type { Copy, SegmentPath } from "@/core/types";
import { operations } from "@/server/operations";
import { act, type Result } from "@/web/call";

export async function approveReady(team: string, batchId: string): Promise<Result<{ approved: number; held: number; own: number }>> {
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

export async function rewritePart(team: string, itemId: string, version: number, path: SegmentPath): Promise<Result<unknown>> {
  const result = await act(operations.rewriteItem, team, { itemId, version, path });
  if (result.ok) refresh();
  return result;
}

export async function confirmFact(team: string, productId: string, fact: { label: string; value: string; note: string }): Promise<Result<unknown>> {
  const result = await act(operations.confirmFact, team, { productId, ...fact });
  if (result.ok) refresh();
  return result;
}

export async function withdrawFact(team: string, productId: string, factId: string): Promise<Result<unknown>> {
  const result = await act(operations.withdrawFact, team, { productId, factId });
  if (result.ok) refresh();
  return result;
}

export async function drawSpotChecks(team: string, batchId: string, count: number): Promise<Result<unknown>> {
  const result = await act(operations.drawSpotChecks, team, { batchId, count });
  if (result.ok) refresh();
  return result;
}

export async function answerSpotCheck(
  team: string,
  answer: { checkId: string; result: "fine" } | { checkId: string; result: "missed"; sentence: string; reason: string },
): Promise<Result<unknown>> {
  const result = await act(operations.answerSpotCheck, team, answer);
  if (result.ok) refresh();
  return result;
}

export async function pauseBatch(team: string, batchId: string): Promise<Result<unknown>> {
  const result = await act(operations.pauseBatch, team, { batchId });
  refresh();
  return result;
}

export async function resumeBatch(team: string, batchId: string): Promise<Result<unknown>> {
  const result = await act(operations.resumeBatch, team, { batchId });
  refresh();
  return result;
}

export async function retryBatch(team: string, batchId: string): Promise<Result<unknown>> {
  const result = await act(operations.retryBatch, team, { batchId });
  refresh();
  return result;
}

export async function deliverBatch(team: string, batchId: string): Promise<Result<unknown>> {
  const result = await act(operations.deliverBatch, team, { batchId });
  refresh();
  return result;
}
