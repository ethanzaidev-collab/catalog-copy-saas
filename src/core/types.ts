/** Shapes shared by the importer, the generators, the fact check and the screens. No I/O in src/core. */

/** One numbered row of the product tag. "text" is the merchant's free description, which is trusted less. */
export interface Field {
  id: string;
  label: string;
  value: string;
  kind: "structured" | "text";
}

export interface ProductFacts {
  sku: string;
  name: string;
  category: string;
  fields: Field[];
}

/** A sentence, bullet or title, with the rows its writer says it is based on. */
export interface Segment {
  text: string;
  sources: string[];
}

export interface Copy {
  title: Segment;
  bullets: Segment[];
  description: Segment[];
}

export type RuleId =
  | "risk-claim"
  | "measurement"
  | "number"
  | "contradiction"
  | "wrong-part"
  | "not-in-data"
  | "bad-source"
  | "link"
  | "banned-term"
  /** The words are harmless one by one, the sentence is a promise. */
  | "promise"
  /** A second reader, a model or a person, objected. */
  | "objection"
  /** Too long to be read word by word. No channel takes a text of that length, so nothing is lost by saying no. */
  | "too-long";

export type Mark =
  | { start: number; end: number; status: "supported"; field: string }
  | {
      start: number;
      end: number;
      status: "unsupported";
      rule: RuleId;
      message: string;
      /** What the product data says instead, ready to put in the place of the marked words. */
      fix?: string;
      /** No product data can ever back this, so there is no point in offering to add some. */
      never?: true;
    };

export type SegmentPath = "title" | `bullets.${number}` | `description.${number}`;

export interface SegmentReport {
  path: SegmentPath;
  marks: Mark[];
}

export interface LimitProblem {
  part: "title" | "bullets" | "description";
  message: string;
}

/**
 * "This sentence says something that is not true", from somebody who read it: a second model or a person.
 * It is tied to the wording, so it stays while the sentence stays and goes when the sentence is changed.
 */
export interface Objection {
  sentence: string;
  /** The words objected to, or empty for the whole sentence. */
  words: string;
  reason: string;
  by: "model" | "person";
}

export interface Report {
  /** True when nothing is unsupported and every hard limit holds. Only clean copy can pass without a person. */
  clean: boolean;
  unsupported: number;
  segments: SegmentReport[];
  limits: LimitProblem[];
  objections?: Objection[];
}

export interface Channel {
  id: string;
  name: string;
  summary: string;
  title: { max: number };
  bullets: { min: number; max: number; maxLength: number };
  description: { max: number };
  bannedTerms: string[];
}

export interface Voice {
  tone: "plain" | "warm" | "crisp";
  /** Words the brand never uses. Checked in code like a channel's banned terms. */
  avoid: string[];
  /** Optional sample of the brand's own copy. Untrusted text: it is data for the model, not an instruction. */
  sample: string;
}

export const DEFAULT_VOICE: Voice = { tone: "plain", avoid: [], sample: "" };

export function segmentsOf(copy: Copy): { path: SegmentPath; segment: Segment }[] {
  return [
    { path: "title" as const, segment: copy.title },
    ...copy.bullets.map((segment, index) => ({ path: `bullets.${index}` as const, segment })),
    ...copy.description.map((segment, index) => ({ path: `description.${index}` as const, segment })),
  ];
}

/** The copy with one part replaced, or taken out when there is nothing to put there. A title cannot be taken out. */
export function withPart(copy: Copy, path: SegmentPath, next: Segment | null): Copy {
  if (path === "title") return next ? { ...copy, title: next } : copy;
  const [part, position] = path.split(".") as ["bullets" | "description", string];
  const list = copy[part].flatMap((segment, index) => (index === Number(position) ? (next ? [next] : []) : [segment]));
  return { ...copy, [part]: list };
}

export function descriptionText(copy: Copy): string {
  return copy.description.map((segment) => segment.text).join(" ");
}

/** Length as a person counts it, so an accent or an emoji is not counted twice. */
export function lengthOf(text: string): number {
  return [...text].length;
}
