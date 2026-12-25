"use client";

import { useActionState, useState, useTransition } from "react";
import type { Role } from "@/server/schema";
import { Problem } from "@/ui/shell";
import { createKey, deleteTeam, invite, leaveTeam, removeMember, revokeKey, setRole, withdrawInvitation, type FormState } from "./actions";

const ROLES: { value: Role; name: string; may: string }[] = [
  { value: "owner", name: "Owner", may: "Everything, including members, plan and deleting the team" },
  { value: "editor", name: "Editor", may: "Imports, writes, reviews, changes rules and exports" },
  { value: "reviewer", name: "Reviewer", may: "Reads, edits, approves and rejects copy" },
];

/** Runs one action and shows what went wrong next to the button that was pressed. */
function useAct() {
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState("");
  const run = (work: () => Promise<FormState>) =>
    start(async () => {
      setProblem((await work())?.problem ?? "");
    });
  return { busy, problem, run };
}

/** A second press on a button of its own, instead of a window that asks. */
function Twice({ label, sure, busy, onSure }: { label: string; sure: string; busy: boolean; onSure: () => void }) {
  const [asked, setAsked] = useState(false);
  if (!asked) {
    return (
      <button type="button" className="link" disabled={busy} onClick={() => setAsked(true)}>
        {label}
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-3">
      <button type="button" className="button" disabled={busy} onClick={onSure} autoFocus>
        {sure}
      </button>
      <button type="button" className="link" disabled={busy} onClick={() => setAsked(false)}>
        Cancel
      </button>
    </span>
  );
}

export function MemberActions({ team, userId, role, name, self }: { team: string; userId: string; role: Role; name: string; self: boolean }) {
  const { busy, problem, run } = useAct();
  return (
    <>
      <label className="sr-only" htmlFor={`role-${userId}`}>
        Role of {name}
      </label>
      <select id={`role-${userId}`} className="field min-h-0 w-36 py-1" value={role} disabled={busy} onChange={(event) => run(() => setRole(team, userId, event.target.value as Role))}>
        {ROLES.map((item) => (
          <option key={item.value} value={item.value}>
            {item.name}
          </option>
        ))}
      </select>
      <span className="w-20">{!self && <Twice label="Remove" sure={`Remove ${name}`} busy={busy} onSure={() => run(() => removeMember(team, userId))} />}</span>
      {problem && (
        <div className="basis-full">
          <Problem>{problem}</Problem>
        </div>
      )}
    </>
  );
}

export function Withdraw({ team, invitationId, email }: { team: string; invitationId: string; email: string }) {
  const { busy, problem, run } = useAct();
  return (
    <>
      <button type="button" className="link" disabled={busy} onClick={() => run(() => withdrawInvitation(team, invitationId))}>
        Withdraw<span className="sr-only"> the invitation to {email}</span>
      </button>
      {problem && <Problem>{problem}</Problem>}
    </>
  );
}

export function InviteForm({ team }: { team: string }) {
  const [state, submit, busy] = useActionState<FormState & { invited?: string }, FormData>(invite.bind(null, team), {});
  return (
    <form action={submit} className="grid content-start gap-4">
      <h2>Invite somebody</h2>
      <div>
        <label className="label" htmlFor="email">
          E-mail address
        </label>
        <input className="field" id="email" name="email" type="email" required maxLength={254} autoComplete="off" />
        <p className="hint mt-1">Only whoever can read this mailbox can answer the invitation.</p>
      </div>
      <fieldset>
        <legend className="label">Role</legend>
        <div className="grid gap-px bg-line">
          {ROLES.toReversed().map((role, index) => (
            <label key={role.value} className="flex cursor-pointer gap-3 bg-paper px-4 py-2.5 has-[:checked]:bg-thread-soft">
              <input type="radio" name="role" value={role.value} defaultChecked={index === 0} className="mt-1.5 self-start accent-thread" />
              <span>
                <span className="font-semibold">{role.name}</span>
                <span className="hint block">{role.may}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <Problem>{state.problem}</Problem>
      <p className="flex flex-wrap items-center gap-4">
        <button className="button button-main" disabled={busy}>
          {busy ? "Sending" : "Send the invitation"}
        </button>
        {state.invited && <span role="status">Sent to {state.invited}.</span>}
      </p>
    </form>
  );
}

export function Leave({ team }: { team: string }) {
  const { busy, problem, run } = useAct();
  return (
    <div className="grid gap-2">
      <Twice label="Leave this team" sure="Leave now" busy={busy} onSure={() => run(() => leaveTeam(team))} />
      <Problem>{problem}</Problem>
    </div>
  );
}

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function Keys({ team, keys }: { team: string; keys: { id: string; name: string; shown: string; createdAt: Date; lastUsedAt: Date | null }[] }) {
  const [state, submit, busy] = useActionState<FormState & { key?: string }, FormData>(createKey.bind(null, team), {});
  const { busy: revoking, problem, run } = useAct();
  return (
    <section aria-labelledby="keys">
      <h2 id="keys" className="mb-1">
        API keys
      </h2>
      <p className="mb-4 max-w-[60ch] text-muted">For your own programs: check copy against product data, and read what has been approved. A key cannot change anything.</p>
      {state.key && (
        <div role="status" className="mb-4 border-l-4 border-thread bg-paper px-4 py-3">
          <p>Copy the new key now. It is not shown again.</p>
          <code className="mt-1 block break-all">{state.key}</code>
        </div>
      )}
      {keys.length > 0 && (
        <ul className="mb-4 divide-y divide-line bg-paper">
          {keys.map((key) => (
            <li key={key.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1 basis-48">
                <span className="font-semibold">{key.name}</span>
                <span className="hint block">
                  {key.shown}…, made on {day.format(key.createdAt)}, {key.lastUsedAt ? `last used on ${day.format(key.lastUsedAt)}` : "not used yet"}
                </span>
              </span>
              <Twice label="Revoke" sure={`Revoke ${key.name}`} busy={revoking} onSure={() => run(() => revokeKey(team, key.id))} />
            </li>
          ))}
        </ul>
      )}
      <Problem>{state.problem ?? problem}</Problem>
      <form action={submit} className="flex max-w-md items-end gap-3">
        <div className="flex-1">
          <label className="label" htmlFor="key-name">
            Name of a new key
          </label>
          <input className="field" id="key-name" name="name" required maxLength={60} placeholder="Shop import" />
        </div>
        <button className="button" disabled={busy}>
          Make a key
        </button>
      </form>
    </section>
  );
}

export function DeleteTeam({ team, name }: { team: string; name: string }) {
  const [state, submit, busy] = useActionState<FormState, FormData>(deleteTeam.bind(null, team), {});
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="link" onClick={() => setOpen(true)}>
        Delete the team and all its data
      </button>
    );
  }
  return (
    <form action={submit} className="grid gap-4 border-l-4 border-missing bg-paper px-4 py-4">
      <p>
        This ends the plan and deletes every product, all copy and the record of <strong>{name}</strong>. It cannot be undone, and we keep no copy.
      </p>
      <div>
        <label className="label" htmlFor="confirm">
          Write the name of the team to go on
        </label>
        <input className="field" id="confirm" name="confirm" autoComplete="off" required autoFocus />
      </div>
      <Problem>{state.problem}</Problem>
      <p className="flex gap-3">
        <button className="button" disabled={busy}>
          {busy ? "Deleting" : "Delete everything"}
        </button>
        <button type="button" className="button" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </button>
      </p>
    </form>
  );
}
