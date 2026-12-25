"use client";

import { useState, useTransition } from "react";
import { segmentsOf, type Copy, type ProductFacts, type Report } from "@/core/types";
import { Marked, Tag, type Lit } from "@/ui/copy";
import { Problem } from "@/ui/shell";
import { Threads } from "@/ui/threads";
import { answerSpotCheck, drawSpotChecks } from "../actions";

export function Draw({ team, batchId, left, again }: { team: string; batchId: string; left: number; again: boolean }) {
  const sizes = [10, 20, 30, 60].filter((size) => size < left);
  const choices = left <= 200 ? [...sizes, left] : sizes;
  const [size, setSize] = useState(choices.includes(20) ? 20 : choices.at(-1)!);
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await drawSpotChecks(team, batchId, size);
          setProblem(result.ok ? "" : result.message);
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="size">
            How many to read
          </label>
          <select className="field w-40" id="size" value={size} onChange={(event) => setSize(Number(event.target.value))}>
            {choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice === left ? `All ${left}` : choice}
              </option>
            ))}
          </select>
        </div>
        <button className="button button-main" disabled={busy}>
          {busy ? "Drawing" : again ? "Draw some more" : "Draw a random sample"}
        </button>
      </div>
      <Problem>{problem}</Problem>
    </form>
  );
}

interface Check {
  id: string;
  copy: Copy;
  report: Report;
  facts: ProductFacts;
}

const PARTS = { title: "Title", bullets: "Bullets", description: "Description" };

export function ReadOne({ team, check, done, drawn }: { team: string; check: Check; done: number; drawn: number }) {
  const { copy, report, facts } = check;
  const [lit, setLit] = useState<Lit>({});
  const [wrong, setWrong] = useState<string>();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();
  const marks = new Map(report.segments.map((part) => [part.path, part.marks]));
  const used = new Set(report.segments.flatMap((part) => part.marks.flatMap((mark) => (mark.status === "supported" ? [mark.field] : []))));
  const send = (answer: Parameters<typeof answerSpotCheck>[1]) =>
    start(async () => {
      const result = await answerSpotCheck(team, answer);
      setProblem(result.ok ? "" : result.message);
    });
  const parts = segmentsOf(copy);
  return (
    <>
      <p role="status" className="mb-2">
        {done + 1} of {drawn}: <strong>{facts.name}</strong>
      </p>
      <progress value={done} max={drawn} aria-label="Texts read" className="mb-8 max-w-2xl" />
      <Threads lit={JSON.stringify(lit)} className="bench">
        <section aria-label="Product data" className="lg:sticky lg:top-6 lg:self-start">
          <Tag facts={facts} used={used} lit={lit.field} onPoint={(field) => setLit({ field })} />
        </section>
        <section aria-label="Copy" className="max-w-[46rem]">
          <h2 className="mb-1">Does any of these sentences say something the data does not?</h2>
          <p className="hint mb-4">Not only wrong figures: a promise counts too, such as how long it lasts or who it is for.</p>
          {(["title", "bullets", "description"] as const).map((group) => {
            const own = parts.filter(({ path }) => path.startsWith(group));
            if (own.length === 0) return null;
            return (
              <fieldset key={group} className="mb-5">
                <legend className="hint mb-1">{PARTS[group]}</legend>
                <div className="divide-y divide-line bg-paper" data-sheet="">
                  {own.map(({ path, segment }) => (
                    <label key={path} className="flex cursor-pointer gap-3 px-4 py-2.5 text-lg leading-[1.7] has-[:checked]:bg-missing-soft">
                      <input type="checkbox" checked={wrong === path} onChange={(event) => setWrong(event.target.checked ? path : undefined)} className="mt-2.5 self-start accent-missing" />
                      <span data-line="">
                        <Marked text={segment.text} marks={marks.get(path) ?? []} facts={facts} path={path} lit={lit} onPoint={setLit} threaded />
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
          <Problem>{problem}</Problem>
          {wrong === undefined ? (
            <p>
              <button type="button" className="button button-main" disabled={busy} onClick={() => send({ checkId: check.id, result: "fine" })}>
                Nothing wrong, next
              </button>
            </p>
          ) : (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                send({ checkId: check.id, result: "missed", sentence: parts.find(({ path }) => path === wrong)!.segment.text, reason });
              }}
            >
              <div>
                <label className="label" htmlFor="reason">
                  What is wrong with it?
                </label>
                <input className="field" id="reason" value={reason} maxLength={200} required autoFocus onChange={(event) => setReason(event.target.value)} placeholder="The data does not say how long it lasts" />
              </div>
              <p>
                <button className="button button-main" disabled={busy}>
                  Send it back to review, next
                </button>
              </p>
            </form>
          )}
        </section>
      </Threads>
    </>
  );
}
