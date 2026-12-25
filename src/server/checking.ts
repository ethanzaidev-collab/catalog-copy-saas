/** The check as the server uses it: against the product as it is now, with the rules the batch was started with. */
import "server-only";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { checkCopy, withObjections } from "@/core/gate/check";
import { applied, type RuleSet } from "@/core/ruleset";
import { segmentsOf, type Channel, type Copy, type Objection, type ProductFacts, type Report, type Voice } from "@/core/types";
import type { Tx } from "./db";
import { OperationError } from "./errors";
import { batches, decisions, drafts, items, products, rulesetVersions, spotChecks, type ItemStatus } from "./schema";

type Product = typeof products.$inferSelect;
export interface Rules {
  channel: Channel;
  voice: Voice;
}

/** The file's rows, then what people have confirmed. Where both speak about the same thing, the file wins. */
export function factsOf(product: Pick<Product, "sku" | "name" | "category" | "fields" | "confirmed">): ProductFacts {
  const { sku, name, category, fields } = product;
  const known = new Set(fields.map((field) => field.label.toLowerCase()));
  const confirmed = product.confirmed.filter((fact) => !known.has(fact.label.toLowerCase()));
  return { sku, name, category, fields: [...fields, ...confirmed.map(({ id, label, value }) => ({ id, label, value, kind: "structured" as const }))] };
}

export function rulesFor(rules: RuleSet): Rules {
  const found = applied(rules);
  if (!found) throw new OperationError("conflict", "The channel of this batch is no longer configured.");
  return found;
}

/** On batches, for reading the rules a batch was started with. */
export const itsRules = and(eq(rulesetVersions.rulesetId, batches.rulesetId), eq(rulesetVersions.version, batches.rulesetVersion));

/** What people found in spot checks. It holds for as long as the sentence is there. */
export async function objectionsTo(tx: Tx, teamId: string, itemIds: string[]): Promise<Map<string, Objection[]>> {
  const found = new Map<string, Objection[]>();
  for (let start = 0; start < itemIds.length; start += 1000) {
    const rows = await tx
      .select({ itemId: spotChecks.itemId, sentence: spotChecks.sentence, reason: spotChecks.reason })
      .from(spotChecks)
      .where(and(eq(spotChecks.teamId, teamId), eq(spotChecks.result, "missed"), inArray(spotChecks.itemId, itemIds.slice(start, start + 1000))));
    for (const { itemId, sentence, reason } of rows) {
      found.set(itemId, [...(found.get(itemId) ?? []), { sentence: sentence!, words: "", reason: reason!, by: "person" }]);
    }
  }
  return found;
}

/**
 * Lets other requests have their turn. Checking is plain computing, and a loop over thousands of products would
 * otherwise keep everybody else waiting until it is through.
 */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface Written {
  copy: Copy;
  /** What was found when the draft was made. The second reader's objections are kept in it. */
  report: Report;
  createdAt: Date;
}

export function hold(written: Written, product: Product, { channel, voice }: Rules, people: Objection[] = []): Report {
  // Row numbers named by the writer are only good for the file they were written from.
  const plain = (segment: Copy["title"]) => ({ ...segment, sources: [] });
  const { copy } = written;
  const current = product.updatedAt > written.createdAt ? { title: plain(copy.title), bullets: copy.bullets.map(plain), description: copy.description.map(plain) } : copy;
  const own = (written.report.objections ?? []).filter((objection) => objection.by === "model");
  return withObjections(checkCopy(current, factsOf(product), channel, voice), current, [...own, ...people]);
}

/** The status a report leads to, and the words behind it for the list. */
export function outcome(copy: Copy, report: Report): { status: "ready" | "flagged"; findings: string[] } {
  const texts = new Map(segmentsOf(copy).map(({ path, segment }) => [path, segment.text]));
  const words = report.segments.flatMap(({ path, marks }) =>
    marks.flatMap((mark) => (mark.status === "unsupported" ? [[...(texts.get(path) ?? "").slice(mark.start, mark.end)].slice(0, 80).join("")] : [])),
  );
  return { status: report.clean ? "ready" : "flagged", findings: [...new Set([...words, ...report.limits.map((limit) => limit.message)])].slice(0, 6) };
}

const spots = (report: Report) => report.segments.flatMap(({ path, marks }) => marks.flatMap((mark) => (mark.status === "unsupported" ? [`${path}:${mark.start}:${mark.end}`] : [])));

/**
 * The data of some products has changed. Copy that waits for a decision gets its new status; approved copy goes
 * back to review only if the new data finds something in it that nobody has accepted before.
 */
export async function recheck(tx: Tx, teamId: string, userId: string, which: SQL): Promise<{ changed: number; reopened: number }> {
  const open: ItemStatus[] = ["ready", "flagged", "approved"];
  const rows = await tx
    .select({ item: items, draft: drafts, product: products, rules: rulesetVersions.rules })
    .from(items)
    .innerJoin(products, eq(products.id, items.productId))
    .innerJoin(batches, eq(batches.id, items.batchId))
    .innerJoin(rulesetVersions, itsRules)
    .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
    .where(and(eq(items.teamId, teamId), inArray(items.status, open), which));
  const objections = await objectionsTo(tx, teamId, rows.map(({ item }) => item.id));
  let changed = 0;
  let reopened = 0;
  for (const [index, { item, draft, product, rules }] of rows.entries()) {
    if (index % 25 === 24) await breathe();
    const report = hold(draft, product, rulesFor(rules), objections.get(item.id));
    const next = outcome(draft.copy, report);
    if (item.status === "approved") {
      const accepted = new Set(spots(draft.report));
      if (spots(report).every((spot) => accepted.has(spot))) continue;
    } else if (item.status === next.status && item.findings.join("\n") === next.findings.join("\n")) continue;
    const updated = await tx
      .update(items)
      .set({ ...next, updatedAt: sql`now()` })
      // Somebody may have decided or edited in the meantime; then their version counts.
      .where(and(eq(items.teamId, teamId), eq(items.id, item.id), eq(items.status, item.status), eq(items.latestVersion, item.latestVersion)))
      .returning({ id: items.id });
    if (updated.length === 0) continue;
    changed++;
    if (item.status === "approved") {
      reopened++;
      await tx.insert(decisions).values({ teamId, itemId: item.id, draftId: draft.id, action: "reopened", userId, note: "The product data changed and no longer backs this copy" });
    }
  }
  return { changed, reopened };
}
