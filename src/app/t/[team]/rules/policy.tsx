"use client";

import { useActionState, useState } from "react";
import { Problem } from "@/ui/shell";
import { savePolicy, type FormState } from "./actions";

interface Props {
  team: string;
  approveTogether: boolean;
  secondPerson: boolean;
  mayChange: boolean;
}

export function PolicyForm({ team, mayChange, ...saved }: Props) {
  const [state, submit, busy] = useActionState<FormState & { saved?: boolean }, FormData>(savePolicy.bind(null, team), {});
  const [together, setTogether] = useState(saved.approveTogether);
  const [second, setSecond] = useState(saved.secondPerson);
  const changed = together !== saved.approveTogether || second !== saved.secondPerson;
  return (
    <form action={submit} className="grid gap-px bg-line">
      <label className="flex gap-3 bg-paper px-4 py-3">
        <input type="checkbox" name="approveTogether" checked={together} disabled={!mayChange} onChange={(event) => setTogether(event.target.checked)} className="mt-1.5 self-start accent-thread" />
        <span>
          Copy that passed every check may be approved in one go
          <span className="hint block">When this is off, somebody opens every single one.</span>
        </span>
      </label>
      <label className="flex gap-3 bg-paper px-4 py-3">
        <input type="checkbox" name="secondPerson" checked={second} disabled={!mayChange} onChange={(event) => setSecond(event.target.checked)} className="mt-1.5 self-start accent-thread" />
        <span>
          Nobody approves their own edit
          <span className="hint block">Whoever changed the wording last needs a second person. In a team of one, edited copy could then never be approved.</span>
        </span>
      </label>
      {mayChange ? (
        <div className="grid gap-3 bg-paper px-4 py-3">
          <Problem>{state.problem}</Problem>
          <p className="flex items-center gap-4">
            <button className="button" disabled={busy || !changed}>
              {busy ? "Saving" : "Save"}
            </button>
            {state.saved && !changed && <span role="status">Saved.</span>}
          </p>
        </div>
      ) : (
        <p className="hint bg-paper px-4 py-3">Only an owner can change this.</p>
      )}
    </form>
  );
}
