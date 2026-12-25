import "server-only";
import { and, asc, count, desc, eq, ilike, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  checkMapping,
  decode,
  FILE_LIMITS,
  FileError, firstValues,
  readProducts,
  readTable,
  suggestMapping,
  type Mapping,
} from "@/core/csv/read";
import { toCsv } from "@/core/csv/write";
import { cleanText } from "@/core/gate/text";
import { readiness } from "@/core/readiness";
import { OperationError } from "../errors";
import { factsOf, rulesFor } from "../checking";
import { limitWithin } from "../limits";
import { enqueueRecheck } from "../queue";
import { imports, products } from "../schema";
import { EDITOR, EVERYONE, gone, teamOperation, uuid } from "./core";
import { currentRules } from "./rulesets";

export const PAGE = 50;
/** A file that was uploaded and never imported stays as text of up to 5 MB. So many of them are kept for a team, the newest. */
export const UPLOADS_KEPT = 5;

function readable<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof FileError) throw new OperationError("invalid", error.message);
    throw error;
  }
}

export const uploadFile = teamOperation({
  name: "imports.upload",
  roles: EDITOR,
  input: z.strictObject({
    filename: z.string().transform((name) => [...cleanText(name)].slice(0, 200).join("") || "file.csv"),
    bytes: z.instanceof(Uint8Array, { message: "Choose a CSV file first." }),
  }),
  run: async ({ tx, team, userId, audit }, { filename, bytes }) => {
    const { text, encoding } = readable(() => decode(bytes));
    const table = readable(() => readTable(text));
    await limitWithin(tx, "upload", team.id, 30, 3600, "This team has uploaded 30 files in the last hour. Wait a while before the next one.");
    const [created] = await tx
      .insert(imports)
      .values({
        teamId: team.id,
        filename,
        encoding,
        delimiter: table.delimiter,
        headers: table.headers,
        // PostgreSQL text cannot hold a zero byte. decode() already refuses UTF-8 files that contain one.
        rawText: text.replaceAll("\u0000", ""),
        createdBy: userId,
      })
      .returning({ id: imports.id });
    const newest = tx
      .select({ id: imports.id })
      .from(imports)
      .where(and(eq(imports.teamId, team.id), eq(imports.status, "mapping")))
      .orderBy(desc(imports.createdAt), desc(imports.id))
      .limit(UPLOADS_KEPT);
    await tx.delete(imports).where(and(eq(imports.teamId, team.id), eq(imports.status, "mapping"), ne(imports.id, created!.id), notInArray(imports.id, newest)));
    await audit("import.uploaded", created!.id, { filename, bytes: bytes.length });
    return { id: created!.id };
  },
});

export const uploadLimits = teamOperation({
  name: "imports.limits",
  roles: EDITOR,
  input: z.strictObject({}),
  run: async () => ({ bytes: FILE_LIMITS.bytes, rows: FILE_LIMITS.rows }),
});

export const getImport = teamOperation({
  name: "imports.get",
  roles: EDITOR,
  input: z.strictObject({ importId: uuid }),
  run: async ({ tx, team }, { importId }) => {
    const [found] = await tx.select().from(imports).where(and(eq(imports.teamId, team.id), eq(imports.id, importId)));
    if (!found) throw gone();
    const mapping = found.mapping ?? suggestMapping(found.headers);
    const complete = checkMapping(mapping, found.headers) === undefined;
    const preview = found.rawText && complete ? readProducts(found.rawText, found.delimiter, found.headers, mapping) : undefined;
    return {
      id: found.id,
      filename: found.filename,
      encoding: found.encoding,
      headers: found.headers,
      examples: found.rawText ? firstValues(found.rawText, found.delimiter, found.headers.length) : [],
      status: found.status,
      mapping,
      report: found.report ?? preview?.report ?? null,
      sample: preview?.products.slice(0, 3) ?? [],
    };
  },
});

const column = z.int().min(0).max(FILE_LIMITS.columns);

export const commitImport = teamOperation({
  name: "imports.commit",
  roles: EDITOR,
  input: z.strictObject({
    importId: uuid,
    mapping: z.strictObject({
      sku: column,
      name: column,
      category: column.nullable(),
      description: column.nullable(),
      attributes: z.array(column).max(FILE_LIMITS.columns),
      currentTitle: column.nullable(),
      currentBullets: z.array(column).max(FILE_LIMITS.bulletColumns, `At most ${FILE_LIMITS.bulletColumns} columns can hold bullets.`),
      currentDescription: column.nullable(),
    }) satisfies z.ZodType<Mapping>,
  }),
  run: async ({ tx, team, userId, audit }, { importId, mapping }) => {
    const [found] = await tx
      .select()
      .from(imports)
      .where(and(eq(imports.teamId, team.id), eq(imports.id, importId)))
      .for("update");
    if (!found) throw gone();
    if (found.status === "done" || found.rawText === null) throw new OperationError("conflict", "This file has already been imported.");
    const problem = checkMapping(mapping, found.headers);
    if (problem) throw new OperationError("invalid", problem);

    const { products: rows, report } = readProducts(found.rawText, found.delimiter, found.headers, mapping);
    if (rows.length === 0) throw new OperationError("invalid", "No row could be read with this mapping. Check the SKU and name columns.");
    const hasCopy = mapping.currentTitle !== null || mapping.currentDescription !== null || mapping.currentBullets.length > 0;
    for (let start = 0; start < rows.length; start += 500) {
      await tx
        .insert(products)
        .values(
          rows.slice(start, start + 500).map((row) => ({
            teamId: team.id,
            importId,
            sku: row.sku,
            name: row.name,
            category: row.category,
            fields: row.fields,
            currentCopy: row.currentCopy,
          })),
        )
        .onConflictDoUpdate({
          target: [products.teamId, products.sku],
          set: {
            importId: sql`excluded.import_id`,
            name: sql`excluded.name`,
            category: sql`excluded.category`,
            fields: sql`excluded.fields`,
            // A file without columns for it says nothing about the copy the shop shows.
            ...(hasCopy ? { currentCopy: sql`excluded.current_copy` } : {}),
            updatedAt: sql`now()`,
          },
        });
    }
    // The uploaded text is not needed any more, so it is not kept.
    await tx.update(imports).set({ status: "done", mapping, report, rawText: null }).where(eq(imports.id, importId));
    await enqueueRecheck(tx, { teamId: team.id, importId, userId });
    await audit("import.finished", importId, { filename: found.filename, accepted: report.accepted, skipped: report.skippedCount });
    return { accepted: report.accepted, skipped: report.skippedCount };
  },
});

/** What a new batch would cover: how many products there are, and how many have copy that could be checked. */
export const countProducts = teamOperation({
  name: "products.count",
  roles: EDITOR,
  input: z.strictObject({ importId: uuid.nullable() }),
  run: async ({ tx, team }, { importId }) => {
    const [total] = await tx
      .select({ value: count(), withCopy: count(products.currentCopy) })
      .from(products)
      .where(and(eq(products.teamId, team.id), importId ? eq(products.importId, importId) : undefined));
    return { total: total!.value, withCopy: total!.withCopy };
  },
});

const LISTED = 200;

/** Which products have what a rule set needs, before anything is written. */
export const checkReadiness = teamOperation({
  name: "products.readiness",
  roles: EVERYONE,
  input: z.strictObject({ rulesetId: uuid.nullable(), importId: uuid.nullable() }),
  run: async ({ tx, team }, { rulesetId, importId }) => {
    const set = await currentRules(tx, team.id, rulesetId);
    const { channel } = rulesFor(set.rules);
    const all = await tx
      .select()
      .from(products)
      .where(and(eq(products.teamId, team.id), importId ? eq(products.importId, importId) : undefined))
      .orderBy(asc(products.sku));
    const judged = all.map((product) => ({ id: product.id, sku: product.sku, name: product.name, ...readiness(factsOf(product), channel) }));
    const open = judged.filter((product) => product.missing.length > 0);
    const gaps = new Map<string, number>();
    // The last requirement carries this product's own count, so it is counted under its plain name.
    for (const { missing } of open) for (const what of missing) gaps.set(what.replace(/, has \d+$/, ""), (gaps.get(what.replace(/, has \d+$/, "")) ?? 0) + 1);
    return {
      ruleset: { id: set.id, name: set.name },
      total: judged.length,
      ready: judged.length - open.length,
      gaps: [...gaps].map(([what, value]) => ({ what, value })).sort((a, b) => b.value - a.value),
      open: open.toSorted((a, b) => a.met / a.total - b.met / b.total || a.sku.localeCompare(b.sku)).slice(0, LISTED),
    };
  },
});

/** The same as a list for whoever keeps the product file. */
export const exportReadiness = teamOperation({
  name: "products.exportReadiness",
  roles: EVERYONE,
  input: z.strictObject({ rulesetId: uuid.nullable(), importId: uuid.nullable() }),
  run: async ({ tx, team }, { rulesetId, importId }) => {
    const { channel } = rulesFor((await currentRules(tx, team.id, rulesetId)).rules);
    const all = await tx
      .select()
      .from(products)
      .where(and(eq(products.teamId, team.id), importId ? eq(products.importId, importId) : undefined))
      .orderBy(asc(products.sku));
    const lines = all.flatMap((product) => {
      const { met, total, missing } = readiness(factsOf(product), channel);
      return missing.length > 0 ? [[product.sku, product.name, product.category, `${met} of ${total}`, missing.join("; ")]] : [];
    });
    return { filename: "factseam-missing-data.csv", csv: toCsv([["SKU", "Product name", "Category", "Requirements met", "Missing"], ...lines]) };
  },
});

export const listProducts = teamOperation({
  name: "products.list",
  roles: EVERYONE,
  input: z.strictObject({ search: z.string().max(100).default(""), page: z.int().min(1).max(10_000).default(1) }),
  run: async ({ tx, team }, { search, page }) => {
    const like = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    const where = and(eq(products.teamId, team.id), search ? or(ilike(products.name, like), ilike(products.sku, like), ilike(products.category, like)) : undefined);
    const [total] = await tx.select({ value: count() }).from(products).where(where);
    const rows = await tx
      .select({ id: products.id, sku: products.sku, name: products.name, category: products.category, fields: products.fields })
      .from(products)
      .where(where)
      .orderBy(asc(products.sku))
      .limit(PAGE)
      .offset((page - 1) * PAGE);
    return { total: total!.value, rows: rows.map(({ fields, ...row }) => ({ ...row, details: fields.length })) };
  },
});

export const listImports = teamOperation({
  name: "imports.list",
  roles: EVERYONE,
  input: z.strictObject({}),
  run: async ({ tx, team }) =>
    tx
      .select({ id: imports.id, filename: imports.filename, status: imports.status, report: imports.report, createdAt: imports.createdAt })
      .from(imports)
      .where(eq(imports.teamId, team.id))
      .orderBy(desc(imports.createdAt))
      .limit(20),
});
