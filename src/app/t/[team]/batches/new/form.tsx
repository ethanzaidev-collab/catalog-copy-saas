"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { RuleSet } from "@/core/ruleset";
import { rulesInWords } from "@/ui/rules";
import { Problem } from "@/ui/shell";
import { startBatch } from "./actions";

interface Props {
  team: string;
  importId: string | null;
  products: number;
  withCopy: number;
  creditsLeft: number;
  plan: string;
  sets: { id: string; name: string; channel: string; rules: RuleSet; ready: number }[];
}

const number = (value: number) => value.toLocaleString("en-US");
const some = (value: number) => `${number(value)} ${value === 1 ? "product" : "products"}`;

export function BatchForm({ team, importId, products, withCopy, creditsLeft, plan, sets }: Props) {
  const [state, submit, busy] = useActionState(startBatch.bind(null, team, importId), {});
  const [kind, setKind] = useState<"write" | "check">("write");
  const [chosen, setChosen] = useState(sets[0]!.id);
  const [readyOnly, setReadyOnly] = useState(false);
  const { ready, id, name } = sets.find((set) => set.id === chosen) ?? sets[0]!;
  const lacking = products - ready;
  const covered = kind === "check" ? withCopy : readyOnly ? ready : products;
  const summary: [string, string][] = [
    ["Products", number(covered)],
    ["Rules", name],
    ...(kind === "write"
      ? ([
        ["Takes", `${number(covered)} ${covered === 1 ? "credit" : "credits"}`],
        ["Left now", `${number(creditsLeft)} on the ${plan} plan`],
      ] as [string, string][])
      : ([["Takes", "No credits"]] as [string, string][])),
  ];
  return (
    <form action={submit} className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:gap-14">
      <div className="grid gap-8">
        <fieldset>
          <legend className="mb-2 text-lg font-semibold">What should happen?</legend>
          <div className="grid gap-px bg-line sm:grid-cols-2">
            <label className="flex cursor-pointer gap-3 bg-paper px-4 py-3 has-[:checked]:bg-thread-soft">
              <input type="radio" name="kind" value="write" checked={kind === "write"} onChange={() => setKind("write")} className="mt-1.5 self-start accent-thread" />
              <span>
                <span className="font-semibold">Write new copy</span>
                <span className="hint block">From the product data, checked before you see it.</span>
              </span>
            </label>
            <label className="flex cursor-pointer gap-3 bg-paper px-4 py-3 has-[:checked]:bg-thread-soft has-[:disabled]:cursor-default">
              <input
                type="radio"
                name="kind"
                value="check"
                checked={kind === "check"}
                disabled={withCopy === 0}
                onChange={() => setKind("check")}
                className="mt-1.5 self-start accent-thread"
              />
              <span>
                <span className="font-semibold">Check the copy your shop has</span>
                <span className="hint block">
                  {withCopy > 0 ? `${some(withCopy)} came with shop copy. No model is involved.` : "None of these products came with shop copy. Map its columns when you import."}
                </span>
              </span>
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-lg font-semibold">By which rules?</legend>
          <div className="divide-y divide-line bg-paper">
            {sets.map((set) => (
              <label key={set.id} className="grid cursor-pointer grid-cols-[auto_1fr] gap-x-3 px-4 py-3 has-[:checked]:bg-thread-soft">
                <input type="radio" name="rules" value={set.id} checked={set.id === chosen} onChange={() => setChosen(set.id)} className="mt-1.5 self-start accent-thread" />
                <span>
                  <span className="font-semibold">{set.name}</span>
                  <span className="hint block">{rulesInWords(set.rules)}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="mt-2">
            <Link className="link" href={`/t/${team}/rules`}>
              Change the rules
            </Link>
          </p>
        </fieldset>
        {kind === "write" && lacking > 0 && (
          <section aria-label="Product data" className="border-l-4 border-ink bg-paper px-4 py-3">
            <p>
              <strong>
                {some(lacking)} of {number(products)}
              </strong>{" "}
              {lacking === 1 ? "misses" : "miss"} something these rules need.{" "}
              <Link className="link" href={`/t/${team}/products/readiness?${new URLSearchParams({ rules: id, ...(importId ? { import: importId } : {}) })}`}>
                See what is missing
              </Link>
            </p>
            {ready > 0 && (
              <label className="mt-2 flex cursor-pointer items-center gap-2">
                <input type="checkbox" name="readyOnly" checked={readyOnly} onChange={(event) => setReadyOnly(event.target.checked)} className="accent-thread" />
              Leave them out for now
              </label>
            )}
          </section>
        )}
      </div>
      <section aria-label="This batch" className="grid gap-4 lg:sticky lg:top-6">
        <dl className="tag">
          {summary.map(([label, value], index) => (
            <div key={label} className="tag-row">
              <span className="tag-number" aria-hidden="true">
                {index + 1}
              </span>
              <dt>{label}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {kind === "write" && covered > creditsLeft && (
          <p className="border-l-4 border-missing bg-paper px-4 py-3">
            {creditsLeft > 0 ? `The first ${number(creditsLeft)} will be written and the rest waits for new credits.` : "The batch will wait for new credits."}{" "}
            <Link className="link" href={`/t/${team}/usage`}>
              See the plans
            </Link>
          </p>
        )}
        <Problem>{state.problem}</Problem>
        <button className="button button-main" disabled={busy}>
          {busy ? "Starting" : kind === "write" ? `Write copy for ${some(covered)}` : `Check the copy of ${some(covered)}`}
        </button>
      </section>
    </form>
  );
}
