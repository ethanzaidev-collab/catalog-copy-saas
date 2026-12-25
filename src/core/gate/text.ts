/** Words, spelling variants and negation. Deliberately small: every rule here can be read and argued with. */

export interface Word {
  text: string;
  /** Lower case, one spelling, no possessive. */
  norm: string;
  start: number;
  end: number;
}

const SPELLING: Record<string, string> = {
  colour: "color",
  colours: "colors",
  coloured: "colored",
  grey: "gray",
  aluminium: "aluminum",
  fibre: "fiber",
  fibres: "fibers",
  centre: "center",
  litre: "liter",
  litres: "liters",
  metre: "meter",
  metres: "meters",
  moulded: "molded",
  jewellery: "jewelry",
};

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu;

export function normalizeWord(word: string): string {
  const lower = word.normalize("NFKC").toLowerCase().replaceAll("’", "'").replace(/'s$/, "");
  return SPELLING[lower] ?? lower;
}

export function words(text: string): Word[] {
  return [...text.matchAll(WORD)].map((match) => ({
    text: match[0],
    norm: normalizeWord(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/** Plural, -ed and -ing endings only. "washable" and "wash" stay different words on purpose. */
export function stems(word: string): string[] {
  const found = new Set([word]);
  const add = (stem: string) => {
    if (stem.length >= 3) found.add(stem);
  };
  if (word.endsWith("ies") && word.length > 4) add(`${word.slice(0, -3)}y`);
  if (/(?:s|x|z|ch|sh)es$/.test(word)) add(word.slice(0, -2));
  if (word.endsWith("s") && !/(?:ss|us|is)$/.test(word)) add(word.slice(0, -1));
  for (const ending of ["ed", "ing"]) {
    if (!word.endsWith(ending) || word.length < ending.length + 3) continue;
    const base = word.slice(0, -ending.length);
    add(base);
    add(`${base}e`);
    if (/([bdglmnprt])\1$/.test(base)) add(base.slice(0, -1));
  }
  return [...found];
}

export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const left = stems(a);
  return stems(b).some((stem) => left.includes(stem));
}

/** Where a term stands in a text, word by word: "new" is in "a new mug" and not in "stoneware". */
export function findTerm(list: Word[], term: string): { start: number; end: number }[] {
  const wanted = words(term);
  if (wanted.length === 0) return [];
  return list.flatMap((first, i) => {
    const last = list[i + wanted.length - 1];
    return last && wanted.every((word, offset) => sameWord(word.norm, list[i + offset]!.norm)) ? [{ start: first.start, end: last.end }] : [];
  });
}

export const NEGATIONS = new Set([
  "not",
  "no",
  "non",
  "never",
  "without",
  "cannot",
  "isn't",
  "aren't",
  "doesn't",
  "don't",
  "can't",
  "won't",
  "avoid",
  "nor",
]);

/** How far a negation reaches, in words, unless punctuation ends it first. */
const REACH = 5;

/** For each word: is it inside the reach of a "not", "no" or "without" before it? */
export function negated(text: string, list: Word[]): boolean[] {
  const flags = list.map(() => false);
  list.forEach((word, index) => {
    if (!NEGATIONS.has(word.norm)) return;
    for (let next = index + 1; next < list.length && next <= index + REACH; next++) {
      if (/[.;:!?,()]/.test(text.slice(list[next - 1]!.end, list[next]!.start))) break;
      flags[next] = true;
    }
  });
  return flags;
}

const NO_VALUE = /^(?:no|none|n\/?a|false|0|not (?:applicable|tested|rated|suitable|available|certified)|unknown|-+|–|—|\?|tbc|tbd)\.?$/i;
const YES_VALUE = /^(?:yes|y|true|✓|✔)\.?$/i;

export function valueKind(value: string): "yes" | "no" | "text" {
  const trimmed = value.trim();
  if (trimmed === "" || NO_VALUE.test(trimmed)) return "no";
  if (YES_VALUE.test(trimmed)) return "yes";
  return "text";
}

const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff]/gu;

/** Text as a reader sees it: compatibility forms folded, invisible and control characters gone, single spaces. */
export function cleanText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(/[\s\u2028\u2029]+/gu, " ")
    .trim();
}

const SHORTENED = /(?:^|\s)(?:approx|incl|excl|max|min|dia|no|nr|vs|e\.g|i\.e|fl)\.$/i;

/** Splits at sentence ends and line breaks, but not after "approx." before a figure or before a small letter. */
export function sentences(text: string): string[] {
  const parts: string[] = [];
  for (const line of text.split(/[\r\n\u2028\u2029]+/)) {
    let open = "";
    for (const piece of line.trim().split(/(?<=[.!?])\s+/)) {
      if (!piece) continue;
      if (open && !(/^\p{Ll}/u.test(piece) || (SHORTENED.test(open) && /^\d/.test(piece)))) {
        parts.push(open);
        open = "";
      }
      open = open ? `${open} ${piece}` : piece;
    }
    if (open) parts.push(open);
  }
  return parts;
}
