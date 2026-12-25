import "server-only";
import { headers } from "next/headers";
import { cache } from "react";
import { z } from "zod";
import { auth } from "./auth";
import { OperationError } from "./errors";
import { limit } from "./limits";
import type { Caller } from "./operations/core";

/** Who is making this request. Read from the session table every time, so a revoked session ends at once. */
export const currentCaller = cache(async (): Promise<Caller | null> => {
  const session = await auth().api.getSession({ headers: await headers() });
  return session ? { userId: session.user.id } : null;
});

const address = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** Says the same thing whether or not the address has an account, so it cannot be used to find out. */
export async function requestLink(input: unknown): Promise<{ email: string }> {
  const parsed = address.safeParse(input);
  if (!parsed.success) throw new OperationError("invalid", "Enter a complete e-mail address, like name@company.example.");
  const email = parsed.data;
  await limit("sign-in address", email, 5, 15 * 60, "Too many links were requested for this address. Try again in 15 minutes.");
  await limit("sign-in total", "", 500, 60 * 60, "Too many people are signing in right now. Try again in a few minutes.");
  await auth().api.signInMagicLink({ body: { email }, headers: await headers() });
  return { email };
}

export async function confirmLink(token: string): Promise<boolean> {
  if (!/^[A-Za-z]{32}$/.test(token)) return false;
  try {
    await auth().api.magicLinkVerify({ query: { token }, headers: await headers() });
    return true;
  } catch (error) {
    // The library answers a used, expired or invented token with a redirect.
    if (error && typeof error === "object" && "status" in error && error.status === "FOUND") return false;
    throw error;
  }
}

export async function endSession(): Promise<void> {
  await auth().api.signOut({ headers: await headers() });
}
