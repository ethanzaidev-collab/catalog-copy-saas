/**
 * The tag and the stitched copy. Text from files and models is only ever rendered as text:
 * nothing in this project uses dangerouslySetInnerHTML or a Markdown renderer (tests/unit/boundaries.test.ts).
 */
import { compare } from "@/core/diff";
import type { Mark, ProductFacts } from "@/core/types";

export interface Lit {
  field?: string | undefined;
  mark?: string | undefined;
}

interface TagProps {
  facts: ProductFacts;
  used: Set<string>;
  lit?: string | undefined;
  onPoint?: (field: string | undefined) => void;
  /** Shown under the value of a row, for example who confirmed it. */
  notes?: Record<string, React.ReactNode>;
}

export function Tag({ facts, used, lit, onPoint, notes = {} }: TagProps) {
  return (
    <dl className="tag" data-tag="">
      {facts.fields.map((field, index) => (
        <div
          key={field.id}
          className="tag-row"
          data-row={field.id}
          data-used={used.has(field.id)}
          data-lit={lit === field.id}
          {...(onPoint ? { onPointerEnter: () => onPoint(field.id), onPointerLeave: () => onPoint(undefined) } : {})}
        >
          <span className="tag-number" aria-hidden="true">
            {index + 1}
          </span>
          <dt>{field.label}</dt>
          <dd>
            {field.value}
            {notes[field.id] && <span className="hint block">{notes[field.id]}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface MarkedProps {
  text: string;
  marks: Mark[];
  facts: ProductFacts;
  /** Set where statements can be pointed at; without it they are plain text with a line under them. */
  path?: string;
  lit?: Lit;
  onPoint?: (lit: Lit) => void;
  /** Set where threads run from the statements to a tag next to them. */
  threaded?: boolean;
}

export function Marked({ text, marks, facts, path = "", lit, onPoint, threaded = false }: MarkedProps) {
  const pieces: React.ReactNode[] = [];
  let cursor = 0;
  for (const mark of marks) {
    // A mark that covers a whole segment can enclose others; the text is still shown once.
    if (mark.start < cursor) continue;
    if (mark.start > cursor) pieces.push(text.slice(cursor, mark.start));
    const id = `${path}:${mark.start}`;
    const shown = text.slice(mark.start, mark.end);
    if (mark.status === "supported") {
      const number = facts.fields.findIndex((field) => field.id === mark.field) + 1;
      const row = facts.fields[number - 1];
      const label = row ? `, row ${number}, ${row.label}: ${row.value}` : "";
      pieces.push(
        <span
          key={id}
          className="stitch"
          data-lit={lit?.field === mark.field}
          {...(threaded ? { "data-thread": mark.field } : {})}
          {...(onPoint ? { onPointerEnter: () => onPoint({ field: mark.field }), onPointerLeave: () => onPoint({}) } : {})}
        >
          {shown}
          <sup aria-hidden="true">{number}</sup>
          <span className="sr-only">{label}</span>
        </span>,
      );
    } else {
      pieces.push(
        <span key={id} className="stitch stitch-broken" data-lit={lit?.mark === id} {...(threaded ? { "data-thread": "" } : {})}>
          {shown}
          <span className="sr-only">, not backed by the product data: {mark.message}</span>
        </span>,
      );
    }
    cursor = mark.end;
  }
  pieces.push(text.slice(cursor));
  return <>{pieces}</>;
}

/** What an edit changed: words taken out are struck through, new ones underlined. */
export function Changes({ before, after }: { before: string; after: string }) {
  return (
    <p className="whitespace-pre-line">
      {compare(before, after).map((piece, index) =>
        piece.kind === "added" ? (
          <ins key={index} className="bg-thread-soft decoration-thread">
            {piece.text}
          </ins>
        ) : piece.kind === "removed" ? (
          <del key={index} className="bg-missing-soft text-missing">
            {piece.text}
          </del>
        ) : (
          piece.text
        ),
      )}
    </p>
  );
}
