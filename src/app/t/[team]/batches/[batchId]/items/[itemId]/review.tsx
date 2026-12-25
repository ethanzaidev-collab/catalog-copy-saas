"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { descriptionText, lengthOf, segmentsOf, type Copy, type Mark, type SegmentPath } from "@/core/types";
import type { getItem } from "@/server/operations/review";
import { Marked, Tag, type Lit } from "@/ui/copy";
import { PageHead, Problem } from "@/ui/shell";
import { Status } from "@/ui/status";
import { approveItem, editItem, rejectItem } from "../../actions";

type Item = Awaited<ReturnType<(typeof getItem)["run"]>>;

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const ACTIONS = { approved: "approved this copy", edited: "edited this copy", rejected: "rejected this copy", reopened: "opened this copy again" };

/** Everything wrong with one sentence, so that it is shown, and removed, once. */
interface Finding {
  path: SegmentPath;
  reasons: { id: string; words: string; message: string }[];
}

export function Review({ team, item }: { team: string; item: Item }) {
  const router = useRouter();
  const [lit, setLit] = useState<Lit>({});
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();
  const noteField = useRef<HTMLInputElement>(null);

  const { draft, facts } = item;
  const marksAt = useMemo(() => new Map(draft?.report.segments.map((part) => [part.path, part.marks])), [draft]);
  const used = useMemo(
    () => new Set(draft?.report.segments.flatMap((part) => part.marks.flatMap((mark) => (mark.status === "supported" ? [mark.field] : [])))),
    [draft],
  );
  const findings = useMemo<Finding[]>(() => {
    if (!draft) return [];
    const texts = new Map(segmentsOf(draft.copy).map(({ path, segment }) => [path, segment.text]));
    return draft.report.segments
      .map((part) => ({
        path: part.path,
        reasons: part.marks.flatMap((mark: Mark) =>
          mark.status === "unsupported"
            ? [{ id: `${part.path}:${mark.start}`, words: (texts.get(part.path) ?? "").slice(mark.start, mark.end), message: mark.message }]
            : [],
        ),
      }))
      .filter((finding) => finding.reasons.length > 0);
  }, [draft]);

  const base = `/t/${team}/batches/${item.batchId}`;
  const open = item.status === "ready" || item.status === "flagged" || item.status === "rejected";
  const blocked = (draft?.report.limits.length ?? 0) > 0;
  const needsReason = findings.length > 0;

  const run = (work: () => Promise<{ ok: boolean; message?: string }>, then?: () => void) =>
    start(async () => {
      const result = await work();
      if (result.ok) {
        setProblem("");
        then?.();
      } else setProblem(result.message ?? "");
    });
  const onward = () => {
    if (item.next) router.push(`${base}/items/${item.next}`);
  };
  const approve = () => {
    if (!draft) return;
    if (needsReason && note.trim().length < 5) {
      setProblem("Fix the marked words, or write down why they are true.");
      noteField.current?.focus();
      return;
    }
    run(() => approveItem(team, item.id, draft.version, note), onward);
  };
  const reject = () => draft && run(() => rejectItem(team, item.id, draft.version, note), onward);
  const save = (copy: Copy) => draft && run(() => editItem(team, item.id, draft.version, copy), () => setEditing(false));
  const removeSentence = (path: SegmentPath) => {
    if (!draft) return;
    const [part, index] = path.split(".");
    const without = <T,>(list: T[]) => list.filter((_, position) => position !== Number(index));
    save({
      ...draft.copy,
      bullets: part === "bullets" ? without(draft.copy.bullets) : draft.copy.bullets,
      description: part === "description" ? without(draft.copy.description) : draft.copy.description,
    });
  };

  const keys = useRef<Record<string, () => void>>({});
  useEffect(() => {
    keys.current = {
      j: onward,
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

  return (
    <>
      <PageHead
        title={facts.name}
        below={
          <>
            <Link className="link" href={base}>
              {item.channel?.name ?? "Batch"}
            </Link>
            , {item.position} of {item.total}
          </>
        }
      >
        <Status status={item.status} />
      </PageHead>

      <div className="grid gap-8 pb-28 lg:grid-cols-[24rem_1fr] lg:gap-12">
        <section aria-label="Product data" className="lg:sticky lg:top-6 lg:self-start">
          <Tag facts={facts} used={used} lit={lit.field} onPoint={(field) => setLit({ field })} />
        </section>

        <section aria-label="Copy" className="min-w-0">
          {!draft ? (
            <p>{item.error ?? "This copy is still being written."}</p>
          ) : editing ? (
            <Editor copy={draft.copy} channel={item.channel} busy={busy} onSave={save} onCancel={() => setEditing(false)} />
          ) : (
            <div className="grid max-w-[46rem] gap-7">
              <h2 className="text-[1.625rem] leading-[1.45]">
                <Marked text={draft.copy.title.text} marks={marksAt.get("title") ?? []} facts={facts} path="title" lit={lit} onPoint={setLit} />
              </h2>
              {draft.copy.bullets.length > 0 && (
                <ul className="grid list-[square] gap-2 pl-5 text-lg leading-[1.7] marker:text-line">
                  {draft.copy.bullets.map((bullet, index) => (
                    <li key={index}>
                      <Marked text={bullet.text} marks={marksAt.get(`bullets.${index}`) ?? []} facts={facts} path={`bullets.${index}`} lit={lit} onPoint={setLit} />
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-lg leading-[1.8]">
                {draft.copy.description.map((sentence, index) => (
                  <span key={index}>
                    <Marked text={sentence.text} marks={marksAt.get(`description.${index}`) ?? []} facts={facts} path={`description.${index}`} lit={lit} onPoint={setLit} />{" "}
                  </span>
                ))}
              </p>
              {item.channel && (
                <p className="hint">
                  Title {lengthOf(draft.copy.title.text)} of {item.channel.title.max} characters, description {lengthOf(descriptionText(draft.copy))} of{" "}
                  {item.channel.description.max}. Written by {draft.author === "person" ? "a person" : draft.model}, version {draft.version}.
                </p>
              )}

              {(findings.length > 0 || blocked) && (
                <section aria-label="What to look at" className="border-l-4 border-missing bg-paper">
                  <h3 className="px-4 pt-3 pb-1 font-semibold">
                    {blocked ? "This cannot be approved as it is" : "Your product data does not say this"}
                  </h3>
                  <ul>
                    {draft.report.limits.map((limit) => (
                      <li key={limit.message} className="px-4 py-2">
                        {limit.message}
                      </li>
                    ))}
                    {findings.map((finding) => (
                      <li key={finding.path} className="flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-line px-4 py-2.5 first:border-0">
                        <ul className="grid min-w-0 flex-1 basis-72 gap-1.5">
                          {finding.reasons.map((reason) => (
                            <li key={reason.id} onPointerEnter={() => setLit({ mark: reason.id })} onPointerLeave={() => setLit({})}>
                              <strong className="text-missing">{reason.words}</strong>
                              <span className="block">{reason.message}</span>
                            </li>
                          ))}
                        </ul>
                        {finding.path !== "title" && open && (
                          <button type="button" className="button" disabled={busy} onClick={() => removeSentence(finding.path)}>
                            {finding.path.startsWith("bullets") ? "Remove this bullet" : "Remove this sentence"}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {item.history.length > 0 && (
                <section aria-label="History">
                  <h3 className="mb-1 font-semibold">History</h3>
                  <ul className="hint grid gap-1">
                    {item.history.map((entry) => (
                      <li key={entry.id}>
                        {when.format(entry.at)}: {entry.by || "A former member"} {ACTIONS[entry.action]}
                        {entry.note ? `. Note: ${entry.note}` : ""}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </section>
      </div>

      {!editing && (
        <div className="fixed inset-x-0 bottom-0 border-t border-line bg-paper">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-6 py-3">
            {open && draft && (
              <>
                <button type="button" className="button button-main" onClick={approve} disabled={busy || blocked}>
                  Approve <span className="key">A</span>
                </button>
                <button type="button" className="button" onClick={() => setEditing(true)} disabled={busy}>
                  Edit <span className="key">E</span>
                </button>
                <button type="button" className="button" onClick={reject} disabled={busy}>
                  Reject <span className="key">R</span>
                </button>
                {needsReason && !blocked && (
                  <div className="flex min-w-64 flex-1 items-center gap-2">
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
                )}
              </>
            )}
            <div className="ml-auto flex gap-3">
              {item.previous && (
                <Link className="button" href={`${base}/items/${item.previous}`}>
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

/** Splits on sentence ends, so that a mark after the edit still points at one sentence. */
const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);

interface EditorProps {
  copy: Copy;
  channel: Item["channel"];
  busy: boolean;
  onSave: (copy: Copy) => void;
  onCancel: () => void;
}

function Editor({ copy, channel, busy, onSave, onCancel }: EditorProps) {
  const [title, setTitle] = useState(copy.title.text);
  const [bullets, setBullets] = useState(copy.bullets.map((bullet) => bullet.text).join("\n"));
  const [description, setDescription] = useState(descriptionText(copy));
  const list = bullets.split("\n").map((line) => line.trim()).filter(Boolean);
  const count = (length: number, max: number | undefined) => (
    <p className={`hint mt-1 ${max !== undefined && length > max ? "font-semibold text-missing" : ""}`}>
      {length} of {max} characters
    </p>
  );
  const longest = Math.max(0, ...list.map(lengthOf));
  return (
    <form
      className="grid max-w-[46rem] gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const plain = (text: string) => ({ text, sources: [] });
        onSave({ title: plain(title), bullets: list.map(plain), description: sentences(description).map(plain) });
      }}
    >
      <div>
        <label className="label" htmlFor="title">
          Title
        </label>
        <input id="title" className="field text-lg" value={title} onChange={(event) => setTitle(event.target.value)} autoFocus />
        {count(lengthOf(title), channel?.title.max)}
      </div>
      <div>
        <label className="label" htmlFor="bullets">
          Bullets, one per line
        </label>
        <textarea id="bullets" className="field" rows={Math.max(3, list.length + 1)} value={bullets} onChange={(event) => setBullets(event.target.value)} />
        <p className={`hint mt-1 ${channel && (longest > channel.bullets.maxLength || list.length > channel.bullets.max) ? "font-semibold text-missing" : ""}`}>
          {list.length} of {channel?.bullets.max} bullets, the longest has {longest} of {channel?.bullets.maxLength} characters
        </p>
      </div>
      <div>
        <label className="label" htmlFor="description">
          Description
        </label>
        <textarea id="description" className="field" rows={6} value={description} onChange={(event) => setDescription(event.target.value)} />
        {count(lengthOf(description), channel?.description.max)}
      </div>
      <p className="hint">What you write goes through the same check.</p>
      <p className="flex gap-3">
        <button className="button button-main" disabled={busy}>
          {busy ? "Checking" : "Save and check"}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </p>
    </form>
  );
}
