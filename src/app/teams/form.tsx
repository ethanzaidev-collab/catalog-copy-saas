"use client";

import { useActionState } from "react";
import { Problem } from "@/ui/shell";
import { answerInvitation, createTeam } from "./actions";

export function CreateTeamForm({ name }: { name: string }) {
  const [state, submit, busy] = useActionState(createTeam, {});
  return (
    <form action={submit} className="grid gap-4">
      <Problem>{state.problem}</Problem>
      <div>
        <label className="label" htmlFor="personName">
          Your name
        </label>
        <input className="field" id="personName" name="personName" defaultValue={name} autoComplete="name" spellCheck={false} maxLength={80} required />
        <p className="hint mt-1">Shown to your team next to what you approve and edit.</p>
      </div>
      <div>
        <label className="label" htmlFor="teamName">
          Team name
        </label>
        <input className="field" id="teamName" name="teamName" autoComplete="organization" spellCheck={false} maxLength={80} required />
      </div>
      <button className="button button-main" disabled={busy}>
        Create the team
      </button>
    </form>
  );
}

const ROLES = { owner: "an owner", editor: "an editor", reviewer: "a reviewer" };

export function Invitation({ id, team, role, name }: { id: string; team: string; role: keyof typeof ROLES; name: string }) {
  const [state, submit, busy] = useActionState(answerInvitation.bind(null, id), {});
  return (
    <form action={submit} className="grid gap-3 border-l-4 border-thread bg-paper px-4 py-4">
      <p>
        <strong>{team}</strong> invites you to join as {ROLES[role]}.
      </p>
      {!name && (
        <div>
          <label className="label" htmlFor={`name-${id}`}>
            Your name
          </label>
          <input className="field" id={`name-${id}`} name="personName" autoComplete="name" spellCheck={false} maxLength={80} />
          <p className="hint mt-1">Shown to the team next to what you approve and edit.</p>
        </div>
      )}
      <Problem>{state.problem}</Problem>
      <p className="flex gap-3">
        <button className="button button-main" name="answer" value="accept" disabled={busy}>
          Join the team
        </button>
        <button className="button" name="answer" value="decline" disabled={busy}>
          Decline
        </button>
      </p>
    </form>
  );
}
