/**
 * Every read and write a person can cause is an operation, and every operation goes through execute().
 * Server Actions, pages and route handlers only translate: they hold no queries and no permission checks.
 *
 * execute() answers three questions in this order, inside the transaction that does the work:
 * who is this, do they belong to this team, may their role do this. Only then is the input parsed.
 */
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { cleanText } from "@/core/gate/text";
import { withScope, type Tx } from "../db";
import { OperationError } from "../errors";
import { auditEvents, memberships, teams, type Role } from "../schema";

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
  run(context: TeamContext, input: z.output<Schema>): Promise<Output>;
}
export type Operation = PersonOperation | TeamOperation;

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

export interface Caller {
  userId: string;
}

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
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
  return withScope({ userId }, async (tx) => {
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
      .where(and(eq(teams.slug, String(teamSlug)), eq(memberships.userId, userId)));
    // Same answer for "no such team" and "not your team", so names cannot be probed.
    if (!found) throw new OperationError("not_found", "This page does not exist, or you do not have access to it.");
    if (!operation.roles.includes(found.role)) {
      throw new OperationError("forbidden", `Your role in ${found.name} is ${found.role}. Ask an owner if you need to do this.`);
    }
    await tx.execute(sql`select set_config('app.team_id', ${found.id}, true)`);
    const { role, ...team } = found;
    const context: TeamContext = {
      tx,
      userId,
      team,
      role,
      audit: async (action, target, detail = {}) => {
        await tx.insert(auditEvents).values({ teamId: team.id, actorId: userId, action, target, detail });
      },
    };
    return operation.run(context, parse(operation.input, input));
  });
}

export const uuid = z.uuid("This link is not valid.");
export const gone = () => new OperationError("not_found", "This does not exist any more, or you do not have access to it.");

/** One line of text from a form, with the runs of spaces and the invisible characters taken out. */
export const line = (what: string, max: number) =>
  z
    .string()
    .transform(cleanText)
    .pipe(z.string().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters for ${what}.`));
