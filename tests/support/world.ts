/** Two teams with members in every role and copy in every state, built through the real operations. */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { Copy } from "@/core/types";
import type { Writer } from "@/core/writer/types";
import { executeAsPerson, executeInTeam, type Caller } from "@/server/operations/core";
import { operations } from "@/server/operations";
import type { Role } from "@/server/schema";
import { giveUp, writeItem } from "@/server/writing";

export async function admin<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function person(name: string, email?: string): Promise<Caller> {
  const userId = randomUUID();
  await admin((client) =>
    client.query(`insert into auth."user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, name, email ?? `${userId}@people.example`]),
  );
  return { userId };
}

export async function join(slug: string, caller: Caller, role: Role): Promise<void> {
  await admin((client) =>
    client.query("insert into app.memberships (team_id, user_id, role) select id, $2, $3 from app.teams where slug = $1", [slug, caller.userId, role]),
  );
}

export async function leave(slug: string, caller: Caller): Promise<void> {
  await admin((client) =>
    client.query("delete from app.memberships where user_id = $2 and team_id = (select id from app.teams where slug = $1)", [slug, caller.userId]),
  );
}

const seg = (text: string) => ({ text, sources: [] as string[] });
/** Says only what the test products say. */
export const HONEST: Copy = { title: seg("Mug"), bullets: [seg("Made of cork."), seg("For every day."), seg("A simple shape.")], description: [seg("Holds 300 ml.")] };
/** Adds a claim no product has. */
export const LYING: Copy = { ...HONEST, description: [seg("Holds 300 ml."), seg("Fully waterproof.")] };
export const writerOf = (copy: Copy, rewritten = "A calm shape."): Writer => ({
  provider: "offline",
  model: "test writer",
  write: async () => ({ copy }),
  rewrite: async () => ({ segment: { text: rewritten, sources: [] } }),
});

export const csvFor = (marker: string, count = 3) =>
  Buffer.from(
    `SKU,Name,Category,Material,Capacity,Description,Current title,Current description\n${Array.from({ length: count }, (_, i) => `${marker}-${i + 1},${marker} Mug,Drinkware,Cork,300 ml,Notes,${marker} Mug,Holds 300 ml. Fully waterproof.`).join("\n")}\n`,
  );
export const MAPPING = { sku: 0, name: 1, category: 2, description: 5, attributes: [3, 4], currentTitle: 6, currentBullets: [], currentDescription: 7 };
/** For files that hold no copy of the shop's own. */
export const PLAIN_MAPPING = { ...MAPPING, currentTitle: null, currentDescription: null };

export interface World {
  slug: string;
  name: string;
  /** A second owner, so that the first one can go. */
  coOwner: Caller;
  teamId: string;
  marker: string;
  people: Record<Role, Caller>;
  importId: string;
  openImportId: string;
  batchId: string;
  /** Passed the check. */
  readyItem: string;
  /** Has an unsupported claim. */
  flaggedItem: string;
  approvedItem: string;
  productId: string;
  /** Three rule sets come with a team; this is the one for its own storefront. */
  rulesetId: string;
  /** Drawn for a spot check and not read yet: the approved item. */
  spotCheckId: string;
  /** Started and paused by a person; nothing in it is written yet. */
  pausedBatchId: string;
  /** Running, with one product that failed. */
  failedBatchId: string;
  invitationId: string;
  keyId: string;
  key: string;
}

export async function buildWorld(marker: string): Promise<World> {
  const owner = await person(`${marker} owner`);
  const name = `${marker} ${randomUUID().slice(0, 8)}`;
  const { slug } = await executeAsPerson(operations.createTeam, owner, { personName: `${marker} owner`, teamName: name });
  const coOwner = await person(`${marker} co-owner`);
  await join(slug, coOwner, "owner");
  const people = { owner, editor: await person(`${marker} editor`), reviewer: await person(`${marker} reviewer`) };
  await join(slug, people.editor, "editor");
  await join(slug, people.reviewer, "reviewer");

  const upload = (bytes: Buffer) => executeInTeam(operations.uploadFile, owner, slug, { filename: `${marker}.csv`, bytes: new Uint8Array(bytes) });
  const { id: importId } = await upload(csvFor(marker));
  await executeInTeam(operations.commitImport, owner, slug, { importId, mapping: MAPPING });
  const { id: openImportId } = await upload(csvFor(marker));

  const batchId = await startBatch(slug, owner, importId);
  const teamId = await admin(async (client) => (await client.query<{ id: string }>("select id from app.teams where slug = $1", [slug])).rows[0]!.id);
  const [readyItem, flaggedItem, approvedItem] = await itemsOf(batchId);
  await writeItem({ teamId, itemId: readyItem! }, writerOf(HONEST));
  await writeItem({ teamId, itemId: flaggedItem! }, writerOf(LYING));
  await writeItem({ teamId, itemId: approvedItem! }, writerOf(HONEST));
  await executeInTeam(operations.approveItem, owner, slug, { itemId: approvedItem!, version: 1 });
  // A confirmed row and a drawn spot check, so that every table has something in it that belongs to this team.
  const { productId } = await executeInTeam(operations.getItem, owner, slug, { itemId: readyItem! });
  await executeInTeam(operations.confirmFact, people.editor, slug, { productId, label: "Handle", value: "Oak", note: "label on the box" });
  await executeInTeam(operations.drawSpotChecks, people.reviewer, slug, { batchId, count: 1 });
  const spotCheckId = await admin(async (client) => (await client.query<{ id: string }>("select id from app.spot_checks where batch_id = $1", [batchId])).rows[0]!.id);
  const rulesetId = await storefront(slug, owner);
  const pausedBatchId = await startBatch(slug, owner, importId);
  await executeInTeam(operations.pauseBatch, owner, slug, { batchId: pausedBatchId });
  const failedBatchId = await startBatch(slug, owner, importId);
  const [broken] = await itemsOf(failedBatchId);
  await writeItem({ teamId, itemId: broken! }, { ...writerOf(HONEST), write: async () => Promise.reject(new Error("no answer")) }).catch(() => {});
  await giveUp({ teamId, itemId: broken! }, "no answer");
  await executeInTeam(operations.deliverBatch, owner, slug, { batchId });
  await admin((client) => client.query("update app.deliveries set state = 'failed', error = 'busy' where batch_id = $1", [batchId]));
  await executeInTeam(operations.choosePlan, owner, slug, { plan: "studio" });
  const { id: invitationId } = await executeInTeam(operations.invite, owner, slug, { email: `${marker.toLowerCase()}-guest-${randomUUID().slice(0, 8)}@people.example`, role: "reviewer" });
  const { id: keyId, key } = await executeInTeam(operations.createKey, owner, slug, { name: `${marker} key` });
  return {
    slug,
    name,
    coOwner,
    teamId,
    marker,
    people,
    importId,
    openImportId,
    batchId,
    readyItem: readyItem!,
    flaggedItem: flaggedItem!,
    approvedItem: approvedItem!,
    productId,
    rulesetId,
    spotCheckId,
    pausedBatchId,
    failedBatchId,
    invitationId,
    keyId,
    key,
  };
}

export async function storefront(slug: string, caller: Caller): Promise<string> {
  return (await executeInTeam(operations.listRulesets, caller, slug, {})).find((set) => set.name === "Own storefront")!.id;
}

export async function startBatch(slug: string, caller: Caller, importId: string | null, kind: "write" | "check" = "write"): Promise<string> {
  const { id } = await executeInTeam(operations.createBatch, caller, slug, { kind, rulesetId: await storefront(slug, caller), importId });
  return id;
}

export const itemsOf = (batchId: string): Promise<string[]> =>
  admin(async (client) => (await client.query<{ id: string }>("select id from app.items where batch_id = $1 order by position", [batchId])).rows.map((row) => row.id));

/** Everything a team has, as one string: if this is the same before and after, nothing of theirs was changed. */
export const fingerprint = (teamId: string): Promise<string> =>
  admin(async (client) => {
    const tables = ["imports", "products", "batches", "items", "drafts", "decisions", "audit_events", "memberships", "rulesets", "ruleset_versions", "spot_checks", "subscriptions", "usage_periods", "credits", "invitations", "deliveries", "api_keys"];
    const parts: string[] = [];
    for (const table of tables) {
      const { rows } = await client.query<{ hash: string }>(
        `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as hash from app.${table} t where team_id = $1`,
        [teamId],
      );
      parts.push(`${table}:${rows[0]!.hash}`);
    }
    const { rows } = await client.query<{ line: string }>("select t::text as line from app.teams t where id = $1", [teamId]);
    parts.push(rows[0]!.line);
    return parts.join(" ");
  });
