import "server-only";
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { readCurrentCopy } from "@/core/csv/current";
import { checkCopy } from "@/core/gate/check";
import { aiWritten } from "@/core/origin";
import { descriptionText, segmentsOf, type Field, type ProductFacts } from "@/core/types";
import { rulesFor } from "../checking";
import { OperationError } from "../errors";
import { apiKeys, batches, decisions, drafts, items, people, products, rulesets } from "../schema";
import { EVERYONE, gone, keyHash, line, OWNER, teamOperation, uuid } from "./core";
import { currentRules } from "./rulesets";

export const listKeys = teamOperation({
  name: "keys.list",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team }) =>
    tx
      .select({ id: apiKeys.id, name: apiKeys.name, shown: apiKeys.shown, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt, by: people.name })
      .from(apiKeys)
      .leftJoin(people, eq(people.id, apiKeys.createdBy))
      .where(and(eq(apiKeys.teamId, team.id), isNull(apiKeys.revokedAt)))
      .orderBy(desc(apiKeys.createdAt)),
});

export const createKey = teamOperation({
  name: "keys.create",
  roles: OWNER,
  input: z.strictObject({ name: line("a name for this key", 60) }),
  run: async ({ tx, team, userId, audit }, { name }) => {
    const [existing] = await tx.select({ value: count() }).from(apiKeys).where(and(eq(apiKeys.teamId, team.id), isNull(apiKeys.revokedAt)));
    if (existing!.value >= 20) throw new OperationError("invalid", "A team can have 20 keys. Revoke one that is no longer used first.");
    const key = `fsk_${randomBytes(24).toString("base64url")}`;
    const [created] = await tx
      .insert(apiKeys)
      .values({ teamId: team.id, name, shown: key.slice(0, 8), hash: keyHash(key), createdBy: userId })
      .returning({ id: apiKeys.id });
    await audit("key.created", created!.id, { name });
    // Shown this once. Only its hash is kept.
    return { id: created!.id, key };
  },
});

export const revokeKey = teamOperation({
  name: "keys.revoke",
  roles: OWNER,
  input: z.strictObject({ keyId: uuid }),
  run: async ({ tx, team, audit }, { keyId }) => {
    const [revoked] = await tx
      .update(apiKeys)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(apiKeys.teamId, team.id), eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)))
      .returning({ name: apiKeys.name });
    if (!revoked) throw gone();
    await audit("key.revoked", keyId, { name: revoked.name });
    return { revoked: true as const };
  },
});

const text = (max: number) => z.string().max(max, `A text here can have at most ${max.toLocaleString("en-US")} characters.`);

/** The fact check on its own, for copy that lives in somebody else's system. Stores nothing. */
export const checkText = teamOperation({
  name: "copy.check",
  roles: EVERYONE,
  api: true,
  input: z.strictObject({
    /** The name of one of the team's rule sets; the first one if it is left out. */
    rules: text(60).optional(),
    product: z.strictObject({
      name: line("the product name", 300),
      category: text(300).default(""),
      attributes: z.record(z.string().min(1).max(80), text(500)).refine((rows) => Object.keys(rows).length <= 100, "At most 100 attributes."),
      notes: text(5000).default(""),
    }),
    copy: z.strictObject({ title: text(5000).default(""), bullets: z.array(text(5000)).max(20).default([]), description: text(5000).default("") }),
  }),
  run: async ({ tx, team }, { rules, product, copy }) => {
    const sets = rules === undefined ? undefined : await tx.select({ id: rulesets.id }).from(rulesets).where(and(eq(rulesets.teamId, team.id), isNull(rulesets.archivedAt), sql`lower(${rulesets.name}) = lower(${rules})`));
    if (sets?.length === 0) throw new OperationError("invalid", `There is no rule set called “${rules}”.`);
    const set = await currentRules(tx, team.id, sets?.[0]?.id ?? null);
    const { channel, voice } = rulesFor(set.rules);
    const written = readCurrentCopy(copy);
    if (!written) throw new OperationError("invalid", "There is no copy to check. Send a title, bullets or a description.");

    const field = (label: string, value: string, kind: Field["kind"]) => ({ label, value, kind });
    const fields = [
      field("Name", product.name, "structured"),
      ...(product.category ? [field("Category", product.category, "structured")] : []),
      ...Object.entries(product.attributes).map(([label, value]) => field(label, value, "structured")),
      ...(product.notes ? [field("Description", product.notes, "text")] : []),
    ].map((row, index) => ({ id: `f${index + 1}`, ...row }));
    const facts: ProductFacts = { sku: "", name: product.name, category: product.category, fields };
    const report = checkCopy(written, facts, channel, voice);
    const parts = new Map(segmentsOf(written).map(({ path, segment }) => [path, segment.text]));
    return {
      clean: report.clean,
      rules: { name: set.name, version: set.version },
      limits: report.limits,
      findings: report.segments.flatMap(({ path, marks }) =>
        marks.flatMap((mark) =>
          mark.status === "unsupported"
            ? [{ part: path, sentence: parts.get(path)!, words: parts.get(path)!.slice(mark.start, mark.end), rule: mark.rule, message: mark.message, ...(mark.fix ? { suggestion: mark.fix } : {}) }]
            : [],
        ),
      ),
    };
  },
});

/** The newest approved copy of a product, one for each rule set it was written for. */
export const getApproved = teamOperation({
  name: "copy.approved",
  roles: EVERYONE,
  api: true,
  input: z.strictObject({ sku: z.string().min(1).max(80) }),
  run: async ({ tx, team }, { sku }) => {
    const rows = await tx
      .selectDistinctOn([rulesets.id], {
        rules: rulesets.name,
        copy: drafts.copy,
        before: products.currentCopy,
        approvedAt: decisions.createdAt,
        modelWrote: sql<boolean>`exists (select 1 from app.drafts d where d.item_id = ${items.id} and d.author = 'model')`,
      })
      .from(items)
      .innerJoin(products, eq(products.id, items.productId))
      .innerJoin(batches, eq(batches.id, items.batchId))
      .innerJoin(rulesets, eq(rulesets.id, batches.rulesetId))
      .innerJoin(drafts, and(eq(drafts.itemId, items.id), eq(drafts.version, items.latestVersion)))
      .innerJoin(decisions, and(eq(decisions.draftId, drafts.id), eq(decisions.action, "approved")))
      .where(and(eq(items.teamId, team.id), eq(products.sku, sku), eq(items.status, "approved")))
      .orderBy(rulesets.id, desc(decisions.createdAt));
    if (rows.length === 0) throw gone();
    return {
      sku,
      approved: rows.map(({ rules, copy, before, approvedAt, modelWrote }) => ({
        rules,
        title: copy.title.text,
        bullets: copy.bullets.map((bullet) => bullet.text),
        description: descriptionText(copy),
        approvedAt: approvedAt.toISOString(),
        writtenByAi: aiWritten(copy, modelWrote, before),
      })),
    };
  },
});
