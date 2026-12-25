"use server";

import { redirect } from "next/navigation";
import { OperationError } from "@/server/errors";
import { confirmLink, endSession, requestLink } from "@/server/session";

export interface LinkState {
  sentTo?: string;
  problem?: string;
}

export async function askForLink(_: LinkState, form: FormData): Promise<LinkState> {
  try {
    const { email } = await requestLink(form.get("email"));
    return { sentTo: email };
  } catch (error) {
    if (error instanceof OperationError) return { problem: error.message };
    console.error("sign-in mail:", (error as Error).message);
    return { problem: "The mail could not be sent. Check that the mail server is running, then try again." };
  }
}

export async function confirm(form: FormData): Promise<void> {
  const accepted = await confirmLink(String(form.get("token") ?? ""));
  redirect(accepted ? "/teams" : "/sign-in?link=used");
}

export async function signOut(): Promise<void> {
  await endSession();
  redirect("/");
}
