import "server-only";
import { and, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { toCsv } from "@/core/csv/write";
import { auditEvents, people } from "../schema";
import { OWNER, teamOperation } from "./core";

const PAGE = 50;
const EXPORT = 20_000;

const columns = {
  id: auditEvents.id,
  at: auditEvents.createdAt,
  by: people.name,
  email: people.email,
  known: auditEvents.actorId,
  action: auditEvents.action,
  target: auditEvents.target,
  detail: auditEvents.detail,
};

export const listRecord = teamOperation({
  name: "record.list",
  roles: OWNER,
  input: z.strictObject({ before: z.int().positive().nullable().default(null) }),
  run: async ({ tx, team }, { before }) => {
    const rows = await tx
      .select(columns)
      .from(auditEvents)
      .leftJoin(people, eq(people.id, auditEvents.actorId))
      .where(and(eq(auditEvents.teamId, team.id), before ? lt(auditEvents.id, before) : undefined))
      .orderBy(desc(auditEvents.id))
      .limit(PAGE + 1);
    const shown = rows.slice(0, PAGE).map(({ known, by, email, ...row }) => ({ ...row, by: known === null ? "Factseam" : known.startsWith("key:") ? "An API key" : by || email || "A former member" }));
    return { rows: shown, older: rows.length > PAGE ? shown.at(-1)!.id : null };
  },
});

export const exportRecord = teamOperation({
  name: "record.export",
  roles: OWNER,
  input: z.strictObject({}),
  run: async ({ tx, team, audit }) => {
    const rows = await tx
      .select(columns)
      .from(auditEvents)
      .leftJoin(people, eq(people.id, auditEvents.actorId))
      .where(eq(auditEvents.teamId, team.id))
      .orderBy(desc(auditEvents.id))
      .limit(EXPORT);
    await audit("record.exported", null, { lines: rows.length });
    return {
      filename: "factseam-record.csv",
      csv: toCsv([
        ["Time (UTC)", "Person", "E-mail", "Action", "Target", "Detail"],
        ...rows.map((row) => [row.at.toISOString(), row.known === null ? "Factseam" : (row.by ?? ""), row.email ?? "", row.action, row.target ?? "", JSON.stringify(row.detail)]),
      ]),
    };
  },
});
