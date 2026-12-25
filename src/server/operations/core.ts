/**
 * Every read and write a person can cause is an operation, and every operation goes through execute().
 * Server Actions, pages and route handlers only translate: they hold no queries and no permission checks.
 *
 * execute() answers three questions in this order, inside the transaction that does the work:
 * who is this, do they belong to this team, may their role do this. Only then is the input parsed.
 */
import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { cleanText } from "@/core/gate/text";
import { withScope, type Tx } from "../db";
import { OperationError } from "../errors";
import { env } from "../env";
import { limit } from "../limits";
import { apiKeys, auditEvents, memberships, people, teams, type Role } from "../schema";

export interface PersonContext {
  tx: Tx;
  userId: string;
}

export interface TeamContext extends PersonContext {
  team: { id: string; slug: string; name: string; approveTogether: boolean; secondPerson: boolean };
  role: Role;
  /** Adds a line to the team's record, in the same transaction as the change it describes. */
  audit(action: string, target: string | null, detail?: Record<string, unknown>): Promise<void>;
}

/** What each role may do is spelled out per operation; there is no "admin can do anything" shortcut. */
export const OWNER: readonly Role[] = ["owner"];
export const EDITOR: readonly Role[] = ["owner", "editor"];
export const EVERYONE: readonly Role[] = ["owner", "editor", "reviewer"];

interface Base<Schema extends z.ZodType> {
  name: string;
  input: Schema;
}
export interface PersonOperation<Schema extends z.ZodType = z.ZodType, Output = unknown> extends Base<Schema> {
  scope: "person";
  run(context: PersonContext, input: z.output<Schema>): Promise<Output>;
}
export interface TeamOperation<Schema extends z.ZodType = z.ZodType, Output = unknown> extends Base<Schema> {
  scope: "team";
  roles: readonly Role[];
  /** May also be called with a team's API key. */
  api?: true;
  run(context: TeamContext, input: z.output<Schema>): Promise<Output | Outside<Output>>;
}

/**
 * A transaction keeps one of the few database connections for as long as it lasts, so it must not wait for
 * another service: a payment provider that answers slowly would otherwise bring every team's pages to a halt.
 * An operation that has to call one ends its transaction first. Its run() gives back outside(...), and what is
 * in there runs after the commit. To write down what came of the call it asks for `again`: a new transaction,
 * in which the same three questions are answered once more, because time has passed.
 */
const LATER = Symbol("outside the transaction");
export type Again = <T>(work: (context: TeamContext) => Promise<T>) => Promise<T>;
export interface Outside<Output> {
  [LATER]: (again: Again) => Promise<Output>;
}
export const outside = <Output>(work: (again: Again) => Promise<Output>): Outside<Output> => ({ [LATER]: work });
/** What an operation gives back to whoever called it. */
export type OutputOf<Op> = Op extends { run(...args: never[]): Promise<infer Output | Outside<infer Output>> } ? Output : never;
const isOutside = <Output>(value: Output | Outside<Output>): value is Outside<Output> => typeof value === "object" && value !== null && LATER in value;
/** For whoever runs the service. Holds no transaction: it reads through a database role of its own. */
export interface OperatorOperation<Schema extends z.ZodType = z.ZodType, Output = unknown> extends Base<Schema> {
  scope: "operator";
  run(context: { userId: string }, input: z.output<Schema>): Promise<Output>;
}
export type Operation = PersonOperation | TeamOperation | OperatorOperation;

export function personOperation<Schema extends z.ZodType, Output>(
  definition: Omit<PersonOperation<Schema, Output>, "scope">,
): PersonOperation<Schema, Output> {
  return { scope: "person", ...definition };
}
export function teamOperation<Schema extends z.ZodType, Output>(
  definition: Omit<TeamOperation<Schema, Output>, "scope">,
): TeamOperation<Schema, Output> {
  return { scope: "team", ...definition };
}

export function operatorOperation<Schema extends z.ZodType, Output>(
  definition: Omit<OperatorOperation<Schema, Output>, "scope">,
): OperatorOperation<Schema, Output> {
  return { scope: "operator", ...definition };
}

export interface Caller {
  userId: string;
}

/** PostgreSQL stores neither a zero byte nor half a surrogate pair, so both are gone before anything looks at the input. */
const storable = (text: string): string => text.replaceAll("\0", "").toWellFormed();
function tidy(input: unknown): unknown {
  if (typeof input === "string") return storable(input);
  if (Array.isArray(input)) return input.map(tidy);
  if (input === null || typeof input !== "object" || ArrayBuffer.isView(input)) return input;
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [storable(key), tidy(value)]));
}

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(tidy(input));
  if (!parsed.success) throw new OperationError("invalid", parsed.error.issues[0]?.message ?? "This input is not valid.");
  return parsed.data;
}

function signedIn(caller: Caller | null): string {
  if (!caller) throw new OperationError("unauthenticated", "Sign in to continue.");
  return caller.userId;
}

export async function executeAsPerson<Schema extends z.ZodType, Output>(
  operation: PersonOperation<Schema, Output>,
  caller: Caller | null,
  input: z.input<Schema>,
): Promise<Output> {
  const userId = signedIn(caller);
  return withScope({ userId }, (tx) => operation.run({ tx, userId }, parse(operation.input, input)));
}

export async function executeInTeam<Schema extends z.ZodType, Output>(
  operation: TeamOperation<Schema, Output>,
  caller: Caller | null,
  teamSlug: string,
  input: z.input<Schema>,
): Promise<Output> {
  const userId = signedIn(caller);
  // The first time the team is found by the name in the address, after that by what was found then.
  let teamId: string | undefined;
  const inTeam: Again = (work) =>
    withScope({ userId }, async (tx) => {
      const [found] = await tx
        .select({
          id: teams.id,
          slug: teams.slug,
          name: teams.name,
          approveTogether: teams.approveTogether,
          secondPerson: teams.secondPerson,
          role: memberships.role,
        })
        .from(teams)
        .innerJoin(memberships, eq(memberships.teamId, teams.id))
        .where(and(teamId === undefined ? eq(teams.slug, storable(String(teamSlug))) : eq(teams.id, teamId), eq(memberships.userId, userId)));
      // Same answer for "no such team" and "not your team", so names cannot be probed.
      if (!found) throw new OperationError("not_found", "This page does not exist, or you do not have access to it.");
      if (!operation.roles.includes(found.role)) {
        throw new OperationError("forbidden", `Your role in ${found.name} is ${found.role}. Ask an owner if you need to do this.`);
      }
      await tx.execute(sql`select set_config('app.team_id', ${found.id}, true)`);
      teamId = found.id;
      const { role, ...team } = found;
      return work({ tx, userId, team, role, audit: recorder(tx, team.id, userId) });
    });
  const result = await inTeam((context) => operation.run(context, parse(operation.input, input)));
  return isOutside(result) ? result[LATER](inTeam) : result;
}

export const keyHash = (key: string): string => createHash("sha256").update(key).digest("hex");

/** A program instead of a person: the key says which team, and only operations marked for it can be reached. */
export async function executeWithKey<Schema extends z.ZodType, Output>(operation: TeamOperation<Schema, Output>, authorization: string | null, input: unknown): Promise<Output> {
  // A key is no more than a reviewer. Marking an operation for the API must not hand it more than that.
  if (!operation.api || !operation.roles.includes("reviewer")) throw new Error(`${operation.name} is not part of the API`);
  const refused = () => new OperationError("unauthenticated", "Send a valid API key as “Authorization: Bearer fsk_…”.");
  const key = /^Bearer (fsk_[\w-]{32})$/.exec(authorization ?? "")?.[1];
  if (!key) throw refused();
  const hash = keyHash(key);
  const find = async (tx: Tx) => {
    await tx.execute(sql`select set_config('app.key_hash', ${hash}, true)`);
    const [found] = await tx.select({ id: apiKeys.id, teamId: apiKeys.teamId }).from(apiKeys).where(and(eq(apiKeys.hash, hash), isNull(apiKeys.revokedAt)));
    if (!found) throw refused();
    return found;
  };
  // Looked up before it is counted: an invented key leaves nothing in the table of counts.
  await withScope({}, find);
  await limit("api", hash, 120, 60, "This key was used more than 120 times in a minute. Slow down a little.");
  return withScope({}, async (tx) => {
    const found = await find(tx);
    await tx.execute(sql`select set_config('app.team_id', ${found.teamId}, true)`);
    await tx.update(apiKeys).set({ lastUsedAt: sql`now()` }).where(eq(apiKeys.id, found.id));
    const [team] = await tx.select().from(teams).where(eq(teams.id, found.teamId));
    const actorId = `key:${found.id}`;
    const context: TeamContext = { tx, userId: actorId, team: team!, role: "reviewer", audit: recorder(tx, team!.id, actorId) };
    const result = await operation.run(context, parse(operation.input, input));
    // Coming back for a second transaction means being asked again who one is, and a key was asked once.
    if (isOutside(result)) throw new Error(`${operation.name} leaves its transaction, which a call with a key cannot`);
    return result;
  });
}

/** Nobody is told that these pages exist: whoever is not on the list gets the answer for an address that does not. */
export async function executeAsOperator<Schema extends z.ZodType, Output>(
  operation: OperatorOperation<Schema, Output>,
  caller: Caller | null,
  input: z.input<Schema>,
): Promise<Output> {
  const userId = signedIn(caller);
  if (!(await isOperator(userId))) throw new OperationError("not_found", "This page does not exist, or you do not have access to it.");
  return operation.run({ userId }, parse(operation.input, input));
}

/** The address comes from the account, and an account only exists for an address somebody has proved to read. */
export async function isOperator(userId: string): Promise<boolean> {
  const { emails, databaseUrl } = env().operator;
  if (emails.length === 0 || !databaseUrl) return false;
  const [person] = await withScope({ userId }, (tx) => tx.select({ email: people.email }).from(people).where(eq(people.id, userId)));
  return person !== undefined && emails.includes(person.email.toLowerCase());
}

const recorder =
  (tx: Tx, teamId: string, actorId: string): TeamContext["audit"] =>
  async (action, target, detail = {}) => {
    await tx.insert(auditEvents).values({ teamId, actorId, action, target, detail });
  };

export const uuid = z.uuid("This link is not valid.");
export const gone = () => new OperationError("not_found", "This does not exist any more, or you do not have access to it.");

/** One line of text from a form, with the runs of spaces and the invisible characters taken out. */
export const line = (what: string, max: number) =>
  z
    .string()
    .transform(cleanText)
    .pipe(z.string().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters for ${what}.`));
