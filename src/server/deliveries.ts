/**
 * Hands approved copy to the shop. Only the stand-in on this machine is supported (src/server/env.ts refuses any
 * other address). One request per product, and the same request twice leaves the shop as one would.
 */
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { aiWritten } from "@/core/origin";
import { descriptionText } from "@/core/types";
import { withScope } from "./db";
import { env } from "./env";
import type { DeliveryJob } from "./queues";
import { deliveries, drafts, items, products } from "./schema";

async function settle({ teamId, draftId }: DeliveryJob, state: "sent" | "failed", error: string | null): Promise<void> {
  await withScope({ teamId }, (tx) =>
    tx
      .update(deliveries)
      .set({ state, error, updatedAt: sql`now()` })
      .where(and(eq(deliveries.teamId, teamId), eq(deliveries.draftId, draftId), eq(deliveries.state, "waiting"))),
  );
}

export async function deliver(job: DeliveryJob): Promise<"sent" | "refused" | "skipped"> {
  const { teamId, draftId } = job;
  const [found] = await withScope({ teamId }, (tx) =>
    tx
      .select({
        state: deliveries.state,
        status: items.status,
        latest: items.latestVersion,
        version: drafts.version,
        copy: drafts.copy,
        sku: products.sku,
        before: products.currentCopy,
        modelWrote: sql<boolean>`exists (select 1 from app.drafts d where d.item_id = ${items.id} and d.author = 'model')`,
      })
      .from(deliveries)
      .innerJoin(drafts, eq(drafts.id, deliveries.draftId))
      .innerJoin(items, eq(items.id, deliveries.itemId))
      .innerJoin(products, eq(products.id, items.productId))
      .where(and(eq(deliveries.teamId, teamId), eq(deliveries.draftId, draftId))),
  );
  if (!found || found.state !== "waiting") return "skipped";
  if (found.status !== "approved" || found.latest !== found.version) {
    await settle(job, "failed", "This copy was changed or sent back to review before it was handed over.");
    return "refused";
  }
  const { url, token } = env().shop;
  const response = await fetch(new URL(`/api/products/${encodeURIComponent(found.sku)}/copy`, url), {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      title: found.copy.title.text,
      bullets: found.copy.bullets.map((bullet) => bullet.text),
      description: descriptionText(found.copy),
      writtenByAi: aiWritten(found.copy, found.modelWrote, found.before),
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) {
    await settle(job, "sent", null);
    return "sent";
  }
  // The shop said no to this product, and it will say so again. Anything else is worth another try.
  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    const answer = (await response.json().catch(() => ({}))) as { message?: unknown };
    await settle(job, "failed", typeof answer.message === "string" ? answer.message.slice(0, 200) : `The shop refused it (${response.status}).`);
    return "refused";
  }
  throw new Error(`the shop answered ${response.status}`);
}

export const giveUpDelivery = (job: DeliveryJob) => settle(job, "failed", "The shop could not be reached. Send it again later.");
