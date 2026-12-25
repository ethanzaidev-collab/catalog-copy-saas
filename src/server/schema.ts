/** The tables as Drizzle sees them. db/migrations is the source of truth; tests/db/schema.test.ts compares the two. */
import { bigint, boolean, integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ImportReport, Mapping } from "@/core/csv/read";
import type { PlanId } from "@/core/plans";
import type { RuleSet } from "@/core/ruleset";
import type { Copy, Field, Report } from "@/core/types";

const app = pgSchema("app");
const auth = pgSchema("auth");
const at = (name: string) => timestamp(name, { withTimezone: true });

export const ROLES = ["owner", "editor", "reviewer"] as const;
export type Role = (typeof ROLES)[number];
export type ItemStatus = "queued" | "generating" | "ready" | "flagged" | "approved" | "rejected" | "failed";
export type BatchStatus = "running" | "paused" | "finished";
/** "write": a model writes new copy. "check": the shop's own copy goes through the same check, no model involved. */
export type BatchKind = "write" | "check";
export type PauseReason = "person" | "credits";
export type Author = "model" | "person" | "file";

/** A fact that is not in the shop's file, with the name of the person who stands behind it. */
export interface ConfirmedFact {
  id: string;
  label: string;
  value: string;
  note: string;
  by: string;
  at: string;
}

/** Only the three columns the app's role may read. */
export const people = auth.table("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
});

export const teams = app.table("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  approveTogether: boolean("approve_together").notNull().default(true),
  secondPerson: boolean("second_person").notNull().default(false),
});

export const memberships = app.table(
  "memberships",
  {
    teamId: uuid("team_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").$type<Role>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
);

export const imports = app.table("imports", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  filename: text("filename").notNull(),
  encoding: text("encoding").notNull(),
  delimiter: text("delimiter").notNull(),
  headers: jsonb("headers").$type<string[]>().notNull(),
  rawText: text("raw_text"),
  mapping: jsonb("mapping").$type<Mapping>(),
  report: jsonb("report").$type<ImportReport>(),
  status: text("status").$type<"mapping" | "done">().notNull().default("mapping"),
  createdBy: text("created_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const products = app.table("products", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  importId: uuid("import_id"),
  sku: text("sku").notNull(),
  name: text("name").notNull(),
  category: text("category").notNull().default(""),
  fields: jsonb("fields").$type<Field[]>().notNull(),
  currentCopy: jsonb("current_copy").$type<Copy>(),
  confirmed: jsonb("confirmed").$type<ConfirmedFact[]>().notNull().default([]),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const rulesets = app.table("rulesets", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  name: text("name").notNull(),
  latestVersion: integer("latest_version").notNull().default(1),
  archivedAt: at("archived_at"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const rulesetVersions = app.table(
  "ruleset_versions",
  {
    teamId: uuid("team_id").notNull(),
    rulesetId: uuid("ruleset_id").notNull(),
    version: integer("version").notNull(),
    rules: jsonb("rules").$type<RuleSet>().notNull(),
    createdBy: text("created_by"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.rulesetId, table.version] })],
);

export const batches = app.table("batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  kind: text("kind").$type<BatchKind>().notNull().default("write"),
  rulesetId: uuid("ruleset_id").notNull(),
  rulesetVersion: integer("ruleset_version").notNull(),
  status: text("status").$type<BatchStatus>().notNull().default("running"),
  pauseReason: text("pause_reason").$type<PauseReason>(),
  total: integer("total").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  finishedAt: at("finished_at"),
});

export const items = app.table("items", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  batchId: uuid("batch_id").notNull(),
  productId: uuid("product_id").notNull(),
  position: integer("position").notNull(),
  status: text("status").$type<ItemStatus>().notNull().default("queued"),
  latestVersion: integer("latest_version").notNull().default(0),
  error: text("error"),
  findings: jsonb("findings").$type<string[]>().notNull().default([]),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const drafts = app.table("drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  itemId: uuid("item_id").notNull(),
  version: integer("version").notNull(),
  copy: jsonb("copy").$type<Copy>().notNull(),
  report: jsonb("report").$type<Report>().notNull(),
  author: text("author").$type<Author>().notNull(),
  model: text("model"),
  tokensIn: integer("tokens_in"),
  tokensOut: integer("tokens_out"),
  createdBy: text("created_by"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const decisions = app.table("decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  itemId: uuid("item_id").notNull(),
  draftId: uuid("draft_id").notNull(),
  action: text("action").$type<"approved" | "edited" | "rejected" | "reopened">().notNull(),
  userId: text("user_id").notNull(),
  note: text("note"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const spotChecks = app.table("spot_checks", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  batchId: uuid("batch_id").notNull(),
  itemId: uuid("item_id").notNull(),
  draftId: uuid("draft_id").notNull(),
  result: text("result").$type<"fine" | "missed">(),
  sentence: text("sentence"),
  reason: text("reason"),
  drawnBy: text("drawn_by").notNull(),
  drawnAt: at("drawn_at").notNull().defaultNow(),
  checkedBy: text("checked_by"),
  checkedAt: at("checked_at"),
});

export const auditEvents = app.table("audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  teamId: uuid("team_id").notNull(),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  target: text("target"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const subscriptions = app.table("subscriptions", {
  teamId: uuid("team_id").primaryKey(),
  plan: text("plan").$type<PlanId>().notNull().default("free"),
  status: text("status").notNull().default("none"),
  customerId: text("customer_id"),
  subscriptionId: text("subscription_id"),
  checkoutId: text("checkout_id"),
  periodStart: at("period_start"),
  periodEnd: at("period_end"),
  endsWithPeriod: boolean("ends_with_period").notNull().default(false),
  syncedAt: at("synced_at"),
  /** Somebody is changing this team's billing at the provider and may take until then. See hold() in operations/billing.ts. */
  busyUntil: at("busy_until"),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const usagePeriods = app.table(
  "usage_periods",
  {
    teamId: uuid("team_id").notNull(),
    periodStart: at("period_start").notNull(),
    allowance: integer("allowance").notNull(),
    used: integer("used").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.periodStart] })],
);

export const credits = app.table("credits", {
  itemId: uuid("item_id").primaryKey(),
  teamId: uuid("team_id").notNull(),
  periodStart: at("period_start").notNull(),
  chargedAt: at("charged_at").notNull().defaultNow(),
  returnedAt: at("returned_at"),
});

export const paymentEvents = app.table("payment_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  objectId: text("object_id"),
  receivedAt: at("received_at").notNull().defaultNow(),
  processedAt: at("processed_at"),
  outcome: text("outcome"),
});

export const invitations = app.table("invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  email: text("email").notNull(),
  role: text("role").$type<Role>().notNull(),
  invitedBy: text("invited_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  expiresAt: at("expires_at").notNull(),
  sentAt: at("sent_at"),
  answer: text("answer").$type<"accepted" | "declined" | "withdrawn">(),
  answeredAt: at("answered_at"),
});

export const deliveries = app.table("deliveries", {
  draftId: uuid("draft_id").primaryKey(),
  teamId: uuid("team_id").notNull(),
  batchId: uuid("batch_id").notNull(),
  itemId: uuid("item_id").notNull(),
  state: text("state").$type<"waiting" | "sent" | "failed">().notNull().default("waiting"),
  error: text("error"),
  createdBy: text("created_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

export const apiKeys = app.table("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  teamId: uuid("team_id").notNull(),
  name: text("name").notNull(),
  /** The first characters, so that a person can tell their keys apart. */
  shown: text("shown").notNull(),
  hash: text("hash").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  lastUsedAt: at("last_used_at"),
  revokedAt: at("revoked_at"),
});

export const rateLimits = app.table(
  "rate_limits",
  {
    bucket: text("bucket").notNull(),
    windowStart: at("window_start").notNull(),
    hits: integer("hits").notNull().default(1),
  },
  (table) => [primaryKey({ columns: [table.bucket, table.windowStart] })],
);
