"use client";

import { useActionState } from "react";
import { Problem } from "@/ui/shell";
import { createTeam } from "./actions";

export function CreateTeamForm({ name }: { name: string }) {
  const [state, submit, busy] = useActionState(createTeam, {});
  return (
    <form action={submit} className="grid gap-4">
      <Problem>{state.problem}</Problem>
      <div>
        <label className="label" htmlFor="personName">
          Your name
        </label>
        <input className="field" id="personName" name="personName" defaultValue={name} autoComplete="name" maxLength={80} required />
        <p className="hint mt-1">Shown to your team next to what you approve and edit.</p>
      </div>
      <div>
        <label className="label" htmlFor="teamName">
          Team name
        </label>
        <input className="field" id="teamName" name="teamName" autoComplete="organization" maxLength={80} required />
      </div>
      <button className="button button-main" disabled={busy}>
        Create the team
      </button>
    </form>
  );
}
