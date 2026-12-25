"use server";

import type { PlanId } from "@/core/plans";
import { operations } from "@/server/operations";
import { act, type Result } from "@/web/call";

export async function choosePlan(team: string, plan: PlanId): Promise<Result<{ checkout: string | null }>> {
  return act(operations.choosePlan, team, { plan });
}

export async function manageBilling(team: string): Promise<Result<{ url: string }>> {
  return act(operations.manageBilling, team, {});
}

export async function refreshBilling(team: string): Promise<Result<unknown>> {
  return act(operations.refreshBilling, team, {});
}
