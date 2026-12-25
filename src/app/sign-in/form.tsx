"use client";

import { useActionState } from "react";
import { Problem } from "@/ui/shell";
import { askForLink, type LinkState } from "./actions";

export function SignInForm({ localMail, problem }: { localMail: boolean; problem?: string | undefined }) {
  const [state, submit, busy] = useActionState<LinkState, FormData>(askForLink, problem ? { problem } : {});
  if (state.sentTo) {
    return (
      <div role="status">
        <p>
          A sign-in link is on its way to <strong>{state.sentTo}</strong>. It works once, for 10 minutes.
        </p>
        {localMail && (
          <p className="mt-4">
            This copy of Factseam sends no real mail. Open the{" "}
            <a className="link" href="http://localhost:8253" target="_blank" rel="noreferrer">
              local mailbox
            </a>{" "}
            to find it.
          </p>
        )}
      </div>
    );
  }
  return (
    <form action={submit} className="grid gap-4" noValidate>
      <p>Enter your e-mail address and you will get a link that signs you in. New here? The same link creates your account.</p>
      <Problem>{state.problem}</Problem>
      <div>
        <label className="label" htmlFor="email">
          E-mail address
        </label>
        <input className="field" id="email" name="email" type="email" autoComplete="email" required autoFocus />
      </div>
      <button className="button button-main" disabled={busy}>
        {busy ? "Sending" : "Send me a link"}
      </button>
    </form>
  );
}
