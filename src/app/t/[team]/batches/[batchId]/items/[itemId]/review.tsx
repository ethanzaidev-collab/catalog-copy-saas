"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { segmentsOf, withPart, type Copy, type Mark, type SegmentPath } from "@/core/types";
import type { OutputOf } from "@/server/operations/core";
import type { getItem } from "@/server/operations/review";
import { batchTitle } from "@/ui/batch";
import { Marked, Tag, type Lit } from "@/ui/copy";
import { PageHead, Problem } from "@/ui/shell";
import { Status } from "@/ui/status";
import { Threads } from "@/ui/threads";
import { approveItem, confirmFact, editItem, rejectItem, rewritePart, withdrawFact } from "../../actions";
import { Editor } from "./editor";
import { Timeline } from "./timeline";

export type Item = OutputOf<typeof getItem>;
type Unbacked = Extract<Mark, { status: "unsupported" }>;
type Outcome = { ok: boolean; message?: string };

export function Review({ team, item }: { team: string; item: Item }) {
  const router = useRouter();
  const [lit, setLit] = useState<Lit>({});
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  /** On a phone the field for a reason only comes when it is needed: the bar would hide half the page. */
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();
  const noteField = useRef<HTMLInputElement>(null);

  const { draft, facts, before } = item;
  const marksAt = useMemo(() => new Map(draft?.report.segments.map((part) => [part.path, part.marks])), [draft]);
  const used = useMemo(
    () => new Set(draft?.report.segments.flatMap((part) => part.marks.flatMap((mark) => (mark.status === "supported" ? [mark.field] : [])))),
    [draft],
  );

  const base = `/t/${team}/batches/${item.batchId}`;
  const working = item.status === "generating" || item.status === "queued";
  const open = item.status === "ready" || item.status === "flagged" || item.status === "rejected";
  const limits = draft?.report.limits ?? [];
  const needsReason = (draft?.report.unsupported ?? 0) > 0;
  const mayApprove = open && limits.length === 0 && !item.needsSomebodyElse;

  // A part that is being written again, or copy that is not there yet: look again until it is.
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => router.refresh(), 1000);
    return () => clearInterval(timer);
  }, [working, router]);

  const run = (work: () => Promise<Outcome>, then?: () => void) =>
    start(async () => {
      const result = await work();
      if (result.ok) {
        setProblem("");
        then?.();
      } else setProblem(result.message ?? "");
    });
  const onward = () => {
    if (item.onward) router.push(`${base}/items/${item.onward}`);
  };
  const approve = () => {
    if (!draft || !mayApprove) return;
    if (needsReason && note.trim().length < 5) {
      setProblem("Fix the marked words, or write down why they are true.");
      setAsked(true);
      requestAnimationFrame(() => noteField.current?.focus());
      return;
    }
    run(() => approveItem(team, item.id, draft.version, note), onward);
  };
  const reject = () => draft && run(() => rejectItem(team, item.id, draft.version, note), onward);
  const save = (copy: Copy) => draft && run(() => editItem(team, item.id, draft.version, copy), () => setEditing(false));
  const replace = (path: SegmentPath, text: string | null) => draft && save(withPart(draft.copy, path, text === null ? null : { text, sources: [] }));
  const rewrite = (path: SegmentPath) => draft && run(() => rewritePart(team, item.id, draft.version, path));

  const keys = useRef<Record<string, () => void>>({});
  useEffect(() => {
    keys.current = {
      j: () => item.next && router.push(`${base}/items/${item.next}`),
      k: () => item.previous && router.push(`${base}/items/${item.previous}`),
      ...(open && !busy ? { a: approve, r: reject, e: () => setEditing(true) } : {}),
    };
  });
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]")) return;
      const action = keys.current[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);

  const notes = Object.fromEntries(
    item.confirmed.map((fact) => [
      fact.id,
      <span key={fact.id}>
        Confirmed by {fact.by}: {fact.note}.{" "}
        {item.mayChangeData && (
          <button type="button" className="link" disabled={busy} onClick={() => run(() => withdrawFact(team, item.productId, fact.id))}>
            Take back
          </button>
        )}
      </span>,
    ]),
  );

  const part = (path: SegmentPath, text: string, size: string) => (
    <Part
      key={path}
      path={path}
      size={size}
      marks={marksAt.get(path) ?? []}
      busy={busy}
      actions={
        open
          ? {
            rewrite: () => rewrite(path),
            ...(path === "title" ? {} : { remove: () => replace(path, null) }),
            ...(path === "title" && before && item.kind === "write" && before.copy.title.text && before.copy.title.text !== text
                ? { useOld: () => replace(path, before.copy.title.text) }
                : {}),
            fix: (mark) => replace(path, text.slice(0, mark.start) + mark.fix! + text.slice(mark.end)),
            ...(item.mayChangeData ? { confirm: (fact) => confirmFact(team, item.productId, fact) } : {}),
          }
          : undefined
      }
      onPoint={setLit}
      text={text}
    >
      <Marked text={text} marks={marksAt.get(path) ?? []} facts={facts} path={path} lit={lit} onPoint={setLit} threaded />
    </Part>
  );

  return (
    <>
      <PageHead
        title={facts.name}
        below={
          <>
            <Link className="link" href={base}>
              {batchTitle({ kind: item.kind, rules: { name: item.rulesName } })}
            </Link>
            , {item.position} of {item.total}
          </>
        }
      >
        <Status status={item.status} />
      </PageHead>

      <Threads lit={JSON.stringify(lit)} className={`bench pb-28 ${before && !editing ? "bench-three" : ""}`}>
        <section aria-label="Product data" className="lg:sticky lg:top-6 lg:self-start">
          <Tag facts={facts} used={used} lit={lit.field} onPoint={(field) => setLit({ field })} notes={notes} />
        </section>

        <section aria-label="Copy" data-sheet="" className="sheet min-w-0 px-5 py-6 sm:px-8 sm:py-7">
          {!draft ? (
            <p role="status">{item.error ?? "This copy is still being written."}</p>
          ) : editing ? (
            <Editor copy={draft.copy} channel={item.channel} busy={busy} onSave={save} onCancel={() => setEditing(false)} />
          ) : (
            <div className="grid gap-5">
              {working && (
                <p role="status" className="border-l-4 border-thread bg-thread-soft px-4 py-2.5">
                  One part is being written again. The rest stays as it is.
                </p>
              )}
              {item.error && open && <p className="border-l-4 border-ink bg-table px-4 py-2.5">{item.error}</p>}
              {limits.length > 0 && (
                <section aria-label="Limits" className="border-l-4 border-missing bg-missing-soft px-4 py-2.5">
                  <h3 className="font-semibold">This cannot be approved as it is</h3>
                  <ul>
                    {limits.map((limit) => (
                      <li key={`${limit.part} ${limit.message}`}>{limit.message}</li>
                    ))}
                  </ul>
                </section>
              )}
              <h2 className="sr-only">{item.kind === "check" ? "Shop copy" : "New copy"}</h2>
              {part("title", draft.copy.title.text, "text-2xl font-semibold leading-[1.45] [font-stretch:112%]")}
              {draft.copy.bullets.length > 0 && (
                <ul className="grid list-[square] gap-1 pl-5 marker:text-line">
                  {draft.copy.bullets.map((bullet, index) => (
                    <li key={index}>{part(`bullets.${index}`, bullet.text, "text-lg leading-[1.7]")}</li>
                  ))}
                </ul>
              )}
              <div className="grid gap-1">{draft.copy.description.map((sentence, index) => part(`description.${index}`, sentence.text, "text-lg leading-[1.7]"))}</div>
              <Timeline item={item} mayRestore={open && !busy} onRestore={save} />
            </div>
          )}
        </section>

        {before && !editing && <Before item={item} before={before} />}
      </Threads>

      {!editing && (
        <div className="fixed inset-x-0 bottom-0 border-t border-line bg-paper">
          <div className="mx-auto flex max-w-page flex-wrap items-center gap-2 px-6 py-2.5 max-sm:[&_.button]:px-3 sm:gap-3">
            {open && draft && (
              <>
                <button type="button" className="button button-main" onClick={approve} disabled={busy || !mayApprove}>
                  Approve <span className="key">A</span>
                </button>
                <button type="button" className="button" onClick={() => setEditing(true)} disabled={busy}>
                  Edit <span className="key">E</span>
                </button>
                <button type="button" className="button" onClick={reject} disabled={busy}>
                  Reject <span className="key">R</span>
                </button>
                {item.needsSomebodyElse ? (
                  <p className="hint min-w-64 flex-1">You made the last edit. In this team somebody else has to approve it.</p>
                ) : (
                  needsReason &&
                  limits.length === 0 && (
                    <div className={`min-w-64 flex-1 max-sm:order-first max-sm:basis-full ${asked ? "" : "max-sm:hidden"}`}>
                      <label htmlFor="note" className="sr-only">
                        Why is it true?
                      </label>
                      <input
                        ref={noteField}
                        id="note"
                        className="field"
                        placeholder="To approve anyway, write why it is true"
                        maxLength={500}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                      />
                    </div>
                  )
                )}
              </>
            )}
            <div className="ml-auto flex gap-3">
              {item.previous && (
                <Link className="button max-sm:hidden" href={`${base}/items/${item.previous}`}>
                  Previous <span className="key">K</span>
                </Link>
              )}
              {item.next && (
                <Link className="button" href={`${base}/items/${item.next}`}>
                  Next <span className="key">J</span>
                </Link>
              )}
            </div>
            {problem && (
              <div className="basis-full">
                <Problem>{problem}</Problem>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

interface Actions {
  rewrite: () => void;
  remove?: () => void;
  useOld?: () => void;
  fix: (mark: Unbacked) => void;
  confirm?: (fact: { label: string; value: string; note: string }) => Promise<Outcome>;
}

interface PartProps {
  path: SegmentPath;
  text: string;
  size: string;
  marks: Mark[];
  busy: boolean;
  actions: Actions | undefined;
  onPoint: (lit: Lit) => void;
  children: React.ReactNode;
}

/** One title, bullet or sentence. What is wrong with it, and what can be done about it, stands right under it. */
function Part({ path, text, size, marks, busy, actions, onPoint, children }: PartProps) {
  const [confirming, setConfirming] = useState<Unbacked>();
  const wrong = marks.filter((mark): mark is Unbacked => mark.status === "unsupported");
  const what = path === "title" ? "title" : path.startsWith("bullets") ? "bullet" : "sentence";
  // Where something is wrong, these are what to do next. Elsewhere they stay quiet.
  const look = wrong.length > 0 ? "button button-small" : "link";
  const rest = <span className={wrong.length > 0 ? "" : "sr-only"}> this {what}</span>;
  const buttons = actions && (
    <>
      {actions.remove && (
        <button type="button" className={look} disabled={busy} onClick={actions.remove}>
          <span>Remove{rest}</span>
        </button>
      )}
      <button type="button" className={look} disabled={busy} onClick={actions.rewrite}>
        <span>Rewrite{rest}</span>
      </button>
      {actions.useOld && (
        <button type="button" className={look} disabled={busy} onClick={actions.useOld}>
          Keep the shop’s title
        </button>
      )}
    </>
  );
  if (wrong.length === 0) {
    return (
      <div className="part" data-path={path}>
        <p className={size} data-line="">
          {children}
        </p>
        {buttons && <div className="part-actions hint">{buttons}</div>}
      </div>
    );
  }
  return (
    <div role="group" aria-label={`Needs a look: ${text}`} className="my-1.5">
      <p className={size} data-line="">
        {children}
      </p>
      <div className="mt-1.5 border-l-4 border-missing bg-missing-soft">
        <ul className="divide-y divide-paper">
          {wrong.map((mark) => {
            const words = text.slice(mark.start, mark.end);
            return (
              <li
                key={`${mark.start}-${mark.end}-${mark.rule}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2"
                onPointerEnter={() => onPoint({ mark: `${path}:${mark.start}` })}
                onPointerLeave={() => onPoint({})}
              >
                <span className="min-w-0 flex-1 basis-60">
                  <strong className="text-missing">{words}</strong>
                  <span className="block">{mark.message}</span>
                </span>
                {actions && mark.fix && (
                  <button type="button" className="button button-main button-small" disabled={busy} onClick={() => actions.fix(mark)}>
                    Change to “{mark.fix}”
                  </button>
                )}
                {actions?.confirm && !mark.never && ["risk-claim", "not-in-data", "measurement", "number", "promise"].includes(mark.rule) && (
                  <button type="button" className="link" disabled={busy} aria-expanded={confirming === mark} onClick={() => setConfirming(confirming === mark ? undefined : mark)}>
                    It is true
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {confirming && actions?.confirm && <Confirm words={text.slice(confirming.start, confirming.end)} confirm={actions.confirm} onCancel={() => setConfirming(undefined)} />}
        {buttons && <div className="flex flex-wrap gap-2 border-t border-paper px-4 py-2.5">{buttons}</div>}
      </div>
    </div>
  );
}

function Confirm({ words, confirm, onCancel }: { words: string; confirm: NonNullable<Actions["confirm"]>; onCancel: () => void }) {
  const [fact, setFact] = useState({ label: "", value: words, note: "" });
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();
  const field = (key: keyof typeof fact, label: string, placeholder: string, max: number) => (
    <div>
      <label className="label" htmlFor={`fact-${key}`}>
        {label}
      </label>
      <input className="field" id={`fact-${key}`} value={fact[key]} placeholder={placeholder} required maxLength={max} onChange={(event) => setFact({ ...fact, [key]: event.target.value })} />
    </div>
  );
  return (
    <form
      className="grid gap-3 border-t border-paper px-4 py-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await confirm(fact);
          if (result.ok) onCancel();
          else setProblem(result.message ?? "");
        });
      }}
    >
      <p className="sm:col-span-2">Then it belongs on the tag. It becomes a row of this product, with your name on it, and backs this copy and any other.</p>
      {field("label", "Row", "Material, Burn time, Warranty", 80)}
      {field("value", "Value", "", 500)}
      <div className="sm:col-span-2">{field("note", "How do you know?", "Label on the box, supplier’s data sheet", 200)}</div>
      {problem && (
        <div className="sm:col-span-2">
          <Problem>{problem}</Problem>
        </div>
      )}
      <p className="flex gap-3 sm:col-span-2">
        <button className="button button-main" disabled={busy}>
          {busy ? "Adding" : "Add it to the product data"}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </p>
    </form>
  );
}

/** What the shop shows today, or what came in with the file, with the same marks. */
function Before({ item, before }: { item: Item; before: NonNullable<Item["before"]> }) {
  const { copy, report } = before;
  const marks = new Map(report.segments.map((part) => [part.path, part.marks]));
  const show = (path: SegmentPath, text: string) => <Marked text={text} marks={marks.get(path) ?? []} facts={item.facts} path={`before ${path}`} />;
  const parts = segmentsOf(copy);
  const of = (group: string) => parts.filter(({ path }) => path.startsWith(group));
  return (
    <section aria-label="Before" className="min-w-0 pt-1 lg:col-start-2 xl:col-start-auto">
      <h2 className="text-base">{item.kind === "check" ? "As it came in" : "Your shop today"}</h2>
      <p className="hint mb-4">
        {report.unsupported === 0
          ? "The product data backs all of it."
          : `${report.unsupported} ${report.unsupported === 1 ? "statement" : "statements"} the product data does not back.`}
      </p>
      <div className="grid gap-3 leading-[1.7]">
        {copy.title.text && <p className="font-semibold">{show("title", copy.title.text)}</p>}
        {copy.bullets.length > 0 && (
          <ul className="grid list-[square] gap-0.5 pl-5 marker:text-line">
            {of("bullets").map(({ path, segment }) => (
              <li key={path}>{show(path, segment.text)}</li>
            ))}
          </ul>
        )}
        <p>
          {of("description").map(({ path, segment }) => (
            <span key={path}>{show(path, segment.text)} </span>
          ))}
        </p>
      </div>
    </section>
  );
}
