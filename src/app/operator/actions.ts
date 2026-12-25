"use server";

import { refresh } from "next/cache";
import { operations } from "@/server/operations";
import { actAsOperator, type Result } from "@/web/call";

export async function retryJob(queue: string, jobId: string): Promise<Result<unknown>> {
  const result = await actAsOperator(operations.retryFailedJob, { queue, jobId });
  refresh();
  return result;
}

export async function retryBatch(batchId: string): Promise<Result<unknown>> {
  const result = await actAsOperator(operations.retryFailedItems, { batchId });
  refresh();
  return result;
}
