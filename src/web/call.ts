/** How pages, actions and route handlers reach an operation. Three small translations, no logic. */
import "server-only";
import { notFound, redirect } from "next/navigation";
import type { z } from "zod";
import { HTTP_STATUS, OperationError } from "@/server/errors";
import { executeAsOperator, executeAsPerson, executeInTeam, executeWithKey, type OperatorOperation, type PersonOperation, type TeamOperation } from "@/server/operations/core";
import { currentCaller } from "@/server/session";
import { limitedText } from "./body";

export type Result<T> = { ok: true; data: T } | { ok: false; message: string };

function turnAway(error: unknown): never {
  if (error instanceof OperationError) {
    if (error.code === "unauthenticated") redirect("/sign-in");
    // Missing, not yours and not allowed look the same in an address bar.
    if (error.code !== "conflict" && error.code !== "limited") notFound();
  }
  throw error;
}

export async function read<Schema extends z.ZodType, Output>(
  operation: TeamOperation<Schema, Output>,
  team: string,
  input: z.input<Schema>,
): Promise<Output> {
  try {
    return await executeInTeam(operation, await currentCaller(), team, input);
  } catch (error) {
    turnAway(error);
  }
}

export async function readOwn<Schema extends z.ZodType, Output>(operation: PersonOperation<Schema, Output>, input: z.input<Schema>): Promise<Output> {
  try {
    return await executeAsPerson(operation, await currentCaller(), input);
  } catch (error) {
    turnAway(error);
  }
}

export async function readOperator<Schema extends z.ZodType, Output>(operation: OperatorOperation<Schema, Output>, input: z.input<Schema>): Promise<Output> {
  try {
    return await executeAsOperator(operation, await currentCaller(), input);
  } catch (error) {
    turnAway(error);
  }
}

async function result<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await work() };
  } catch (error) {
    if (error instanceof OperationError) {
      if (error.code === "unauthenticated") redirect("/sign-in");
      return { ok: false, message: error.message };
    }
    throw error;
  }
}

export function act<Schema extends z.ZodType, Output>(
  operation: TeamOperation<Schema, Output>,
  team: string,
  input: z.input<Schema>,
): Promise<Result<Output>> {
  return result(async () => executeInTeam(operation, await currentCaller(), team, input));
}

export function actOwn<Schema extends z.ZodType, Output>(operation: PersonOperation<Schema, Output>, input: z.input<Schema>): Promise<Result<Output>> {
  return result(async () => executeAsPerson(operation, await currentCaller(), input));
}

export function actAsOperator<Schema extends z.ZodType, Output>(operation: OperatorOperation<Schema, Output>, input: z.input<Schema>): Promise<Result<Output>> {
  return result(async () => executeAsOperator(operation, await currentCaller(), input));
}

const API_BODY = 200_000;

async function bodyOf(request: Request): Promise<unknown> {
  const text = await limitedText(request, API_BODY);
  if (text === undefined) throw new OperationError("invalid", `Send at most ${API_BODY.toLocaleString("en-US")} bytes.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new OperationError("invalid", "The request body is not valid JSON.");
  }
}

/** The API: a key instead of a session, JSON in and out, and the same operations behind it. Without an input, the body is the input. */
export async function respondToKey<Schema extends z.ZodType, Output>(operation: TeamOperation<Schema, Output>, request: Request, input?: z.input<Schema>): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  try {
    return Response.json(await executeWithKey(operation, request.headers.get("authorization"), input ?? (await bodyOf(request))), { headers });
  } catch (error) {
    if (error instanceof OperationError) return Response.json({ message: error.message }, { status: HTTP_STATUS[error.code], headers });
    throw error;
  }
}

export async function respond<Schema extends z.ZodType, Output>(
  operation: TeamOperation<Schema, Output>,
  team: string,
  input: z.input<Schema>,
  render: (output: Output) => Response,
): Promise<Response> {
  try {
    return render(await executeInTeam(operation, await currentCaller(), team, input));
  } catch (error) {
    if (error instanceof OperationError) return Response.json({ message: error.message }, { status: HTTP_STATUS[error.code] });
    throw error;
  }
}

export function download(filename: string, type: string, text: string): Response {
  return new Response(text, {
    headers: {
      "Content-Type": `${type}; charset=utf-8`,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
