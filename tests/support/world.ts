/** Two teams with members in every role and copy in every state, built through the real operations. */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { Copy } from "@/core/types";
import type { Writer } from "@/core/writer/types";
import { executeAsPerson, executeInTeam, type Caller } from "@/server/operations/core";
import { operations } from "@/server/operations";
import type { Role } from "@/server/schema";
import { writeItem } from "@/server/writing";

export async function admin<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function person(name: string): Promise<Caller> {
  const userId = randomUUID();
  await admin((client) =>
    client.query(`insert into auth."user" (id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, name, `${userId}@people.example`]),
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
export const writerOf = (copy: Copy): Writer => ({ provider: "offline", model: "test writer", write: async () => copy });

export const csvFor = (marker: string, count = 3) =>
  Buffer.from(
    `SKU,Name,Category,Material,Capacity,Description\n${Array.from({ length: count }, (_, i) => `${marker}-${i + 1},${marker} Mug,Drinkware,Cork,300 ml,Notes`).join("\n")}\n`,
  );

export interface World {
  slug: string;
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
}

export async function buildWorld(marker: string): Promise<World> {
  const owner = await person(`${marker} owner`);
  const { slug } = await executeAsPerson(operations.createTeam, owner, { personName: `${marker} owner`, teamName: `${marker} ${randomUUID().slice(0, 8)}` });
  const people = { owner, editor: await person(`${marker} editor`), reviewer: await person(`${marker} reviewer`) };
  await join(slug, people.editor, "editor");
  await join(slug, people.reviewer, "reviewer");

  const upload = (bytes: Buffer) => executeInTeam(operations.uploadFile, owner, slug, { filename: `${marker}.csv`, bytes: new Uint8Array(bytes) });
  const mapping = { sku: 0, name: 1, category: 2, description: 5, attributes: [3, 4] };
  const { id: importId } = await upload(csvFor(marker));
  await executeInTeam(operations.commitImport, owner, slug, { importId, mapping });
  const { id: openImportId } = await upload(csvFor(marker));

  const batchId = await startBatch(slug, owner, importId);
  const teamId = await admin(async (client) => (await client.query<{ id: string }>("select id from app.teams where slug = $1", [slug])).rows[0]!.id);
  const [readyItem, flaggedItem, approvedItem] = await itemsOf(batchId);
  await writeItem({ teamId, itemId: readyItem! }, writerOf(HONEST));
  await writeItem({ teamId, itemId: flaggedItem! }, writerOf(LYING));
  await writeItem({ teamId, itemId: approvedItem! }, writerOf(HONEST));
  await executeInTeam(operations.approveItem, owner, slug, { itemId: approvedItem!, version: 1 });
  return { slug, teamId, marker, people, importId, openImportId, batchId, readyItem: readyItem!, flaggedItem: flaggedItem!, approvedItem: approvedItem! };
}

export async function startBatch(slug: string, caller: Caller, importId: string | null): Promise<string> {
  const { id } = await executeInTeam(operations.createBatch, caller, slug, {
    channel: "storefront",
    importId,
    voice: { tone: "plain", avoid: [], sample: "" },
  });
  return id;
}

export const itemsOf = (batchId: string): Promise<string[]> =>
  admin(async (client) => (await client.query<{ id: string }>("select id from app.items where batch_id = $1 order by position", [batchId])).rows.map((row) => row.id));

/** Everything a team has, as one string: if this is the same before and after, nothing of theirs was changed. */
export const fingerprint = (teamId: string): Promise<string> =>
  admin(async (client) => {
    const tables = ["imports", "products", "batches", "items", "drafts", "decisions", "audit_events", "memberships"];
    const parts: string[] = [];
    for (const table of tables) {
      const { rows } = await client.query<{ hash: string }>(
        `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as hash from app.${table} t where team_id = $1`,
        [teamId],
      );
      parts.push(`${table}:${rows[0]!.hash}`);
    }
    return parts.join(" ");
  });
