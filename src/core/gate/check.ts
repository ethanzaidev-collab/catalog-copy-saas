/**
 * The fact check. Plain code, no model: it reads the finished copy and decides, word by word,
 * which row of the product data each statement comes from.
 *
 * The default is "no". A word that is neither in the data nor on the reviewed list of words that state
 * nothing is marked, and marked copy cannot pass without a person.
 *
 * Harmless words can still add up to a promise ("It will last for a long time"), so a second pass reads
 * whole clauses: a phrase that promises something, a verb that says what the product does, and a word like
 * "any" or "never" all need a row of the product data behind them.
 */
import {
  descriptionText,
  lengthOf,
  segmentsOf,
  type Channel,
  type Copy,
  type Field,
  type LimitProblem,
  type Mark,
  type Objection,
  type ProductFacts,
  type Report,
  type RuleId,
  type Segment,
  type SegmentPath,
  type Voice,
} from "../types";
import { quantities, sameQuantity, type Quantity } from "./measure";
import { ABSOLUTES, HARMLESS, MEASURABLE, NOUN_BEFORE, OPEN_VERBS, PROMISES, STATING_PARTICIPLES, STATING_VERBS } from "./promises";
import {
  claimRules,
  COUNT_NOUNS,
  FUNCTION_WORDS,
  GENERIC_PARTS,
  isMaterial,
  isNeutral,
  measureNamed,
  neutralWords,
  type ClaimRule,
} from "./rules";
import { cleanText, findTerm, isInstruction, keepsAway, negated, sameWord, sentences, slipped, stems, valueKind, words, type Word } from "./text";

interface SourceRow {
  field: Field;
  /** The label, or nothing where somebody has written to an AI in it. */
  label: string;
  /** What the row asserts: "Dishwasher safe" for a yes, "Capacity: 650 ml" for a value, "" for a no. */
  asserts: string;
  stems: Set<string>;
  /** Words the row says are not true of the product. */
  denies: Set<string>;
  quantities: Quantity[];
  measure: string | undefined;
  rank: number;
  /** The shop's own sentences in a row of free text, for copy that repeats them. */
  sentences: string[];
}

const LINK =
  /https?:\S*|www\.\S*|[\w.+-]+@[\w-]+\.\w+|\b[\w-]+\.(?:com|net|org|io|co|shop|store|info|biz|app|dev|example|test)\b\S*|<[^>]*>|\[[^\]]*\]\([^)]*\)|(?<!\d)\+?\d[\d ().-]{8,}\d(?!\d)/giu;

/** Signs that only write a size or a temperature. Every other one speaks: a row of stars, a green leaf, a flag, a tick, "A+++". */
const PLAIN_SIGNS = "°×±~′″²³|";
const SIGNS = new RegExp(`(?:(?![${PLAIN_SIGNS}])[\\p{S}\\p{Extended_Pictographic}\\u20e3])+`, "gu");

function readRow(field: Field, facts: ProductFacts): SourceRow {
  // What somebody has written for an AI, in whichever column, is not product data.
  const value = sentences(field.value).map(cleanText).filter((sentence) => !isInstruction(sentence)).join(" ");
  const label = isInstruction(field.label) ? "" : cleanText(field.label);
  const kind = field.kind === "text" ? "text" : valueKind(value);
  const valueWords = words(value);
  const flags = negated(value, valueWords);

  const positive = new Set<string>();
  const denies = new Set<string>();
  const add = (target: Set<string>, word: Word) => stems(word.norm).forEach((stem) => target.add(stem));

  if (kind === "no") {
    words(label).forEach((word) => add(denies, word));
  } else {
    if (field.kind === "structured") words(label).forEach((word) => add(positive, word));
    if (kind === "text") valueWords.forEach((word, index) => add(flags[index] ? denies : positive, word));
  }

  // The value with everything after a "not" cut out, so "not organic" can never back "organic".
  let kept = "";
  if (kind === "text") {
    let cursor = 0;
    valueWords.forEach((word, index) => {
      if (flags[index]) {
        kept += value.slice(cursor, word.start);
        cursor = word.end;
      }
    });
    kept += value.slice(cursor);
  }
  const isName = field.value === facts.name && field.label === "Name";
  const isCategory = field.label === "Category";
  const saysSomething = kind === "yes" || words(kept).some((word) => !FUNCTION_WORDS.has(word.norm));

  return {
    field,
    label,
    asserts: kind === "no" || !saysSomething ? "" : kind === "yes" ? label : `${label}: ${kept}`,
    stems: positive,
    denies,
    quantities: kind === "no" ? [] : [...quantities(kept), ...(kind === "yes" ? quantities(label) : [])],
    measure: words(label).map((word) => measureNamed(word.norm)).find(Boolean),
    rank: field.kind === "text" ? 0 : isCategory ? 1 : isName ? 2 : 3,
    sentences: field.kind === "text" ? sentences(value).map(squash) : [],
  };
}

const matchCase = (text: string, like: string) => (/^\p{Lu}/u.test(like) ? text[0]!.toUpperCase() : text[0]!.toLowerCase()) + text.slice(1);

const squash = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

class SegmentCheck {
  readonly marks: Mark[] = [];
  private readonly list: Word[];
  private readonly negatedWords: boolean[];
  private readonly warnedOf: boolean[];
  private readonly taken: { start: number; end: number }[] = [];

  constructor(
    private readonly segment: Segment,
    private readonly facts: ProductFacts,
    private readonly rows: SourceRow[],
    private readonly neutral: Set<string>,
    private readonly rules: ClaimRule[],
    private readonly banned: string[],
  ) {
    this.list = words(segment.text);
    this.negatedWords = negated(segment.text, this.list);
    this.warnedOf = negated(segment.text, this.list, "warnings");
  }

  private free(start: number, end: number): boolean {
    return !this.taken.some((span) => start < span.end && end > span.start);
  }

  private support(start: number, end: number, row: SourceRow): void {
    this.taken.push({ start, end });
    this.marks.push({ start, end, status: "supported", field: row.field.id });
  }

  private refuse(start: number, end: number, rule: RuleId, message: string, fix?: string): void {
    this.taken.push({ start, end });
    this.marks.push({ start, end, status: "unsupported", rule, message, ...(fix ? { fix } : {}) });
  }

  private rowNumber(row: SourceRow): number {
    return this.rows.indexOf(row) + 1;
  }

  /** The rows the writer cited come first, then specific rows, then the name, then free text. */
  private preferred(rows: SourceRow[]): SourceRow[] {
    const cited = new Set(this.segment.sources);
    return [...rows].sort(
      (a, b) => Number(cited.has(b.field.id)) - Number(cited.has(a.field.id)) || b.rank - a.rank,
    );
  }

  run(): Mark[] {
    this.checkSources();
    this.checkLinks();
    this.checkBannedTerms();
    this.checkAnswers();
    this.checkClaims();
    this.checkSigns();
    this.checkRepeated();
    this.checkPromises();
    this.checkParts();
    this.checkQuantities();
    this.checkWords();
    this.checkClauses();
    return this.joined(this.marks.sort((a, b) => a.start - b.start || a.end - b.end));
  }

  /** "Size: 140 x 200 cm" was found in four pieces. If they come from one row, it reads as one statement. */
  private joined(marks: Mark[]): Mark[] {
    const result: Mark[] = [];
    for (const mark of marks) {
      const last = result.at(-1);
      if (
        last?.status === "supported" &&
        mark.status === "supported" &&
        last.field === mark.field &&
        /^(?:[\s,:×/&–-]|\bx\b)*$/i.test(this.segment.text.slice(last.end, mark.start))
      ) {
        last.end = mark.end;
      } else result.push({ ...mark });
    }
    return result;
  }

  private checkSources(): void {
    const known = new Set(this.rows.map((row) => row.field.id));
    const missing = this.segment.sources.filter((id) => !known.has(id));
    if (missing.length > 0) {
      this.marks.push({
        start: 0,
        end: this.segment.text.length,
        status: "unsupported",
        rule: "bad-source",
        message: "Names a source row that this product does not have.",
      });
    }
  }

  private checkLinks(): void {
    for (const match of this.segment.text.matchAll(LINK)) {
      this.refuse(match.index, match.index + match[0].length, "link", "Links, addresses, phone numbers and code are not allowed in copy.");
    }
  }

  private checkSigns(): void {
    const { text } = this.segment;
    for (const match of text.matchAll(SIGNS)) {
      const end = match.index + match[0].length;
      const token = `${/\S*$/.exec(text.slice(0, match.index))![0]}${match[0]}`;
      // "Steel + cork" only joins two things. A sign that belongs to a name or a value is in the data.
      if (token === "+" && /^\s/.test(text.slice(end)) && match.index > 0) continue;
      const age = /^(\d+)\+$/.exec(token)?.[1];
      const backed = (row: SourceRow) => row.asserts.includes(token) || (age !== undefined && new RegExp(`\\b${age} years? (?:and|or) (?:up|over|older|above)\\b`, "i").test(row.asserts));
      if (!this.free(match.index, end) || this.rows.some(backed)) continue;
      this.refuse(match.index, end, "not-in-data", `The sign “${match[0]}” says something that is not in the product data.`);
    }
  }

  private checkBannedTerms(): void {
    for (const term of this.banned) {
      for (const { start, end } of findTerm(this.list, term)) {
        if (this.free(start, end)) this.refuse(start, end, "banned-term", `“${term}” is not allowed here.`);
      }
    }
  }

  /**
   * Rows that are a plain yes or no: "Small parts: Yes", "Handle: None". Where the copy uses the words of such a
   * row, it has to say what the row says. "No small parts" next to a yes is the most dangerous kind of mistake.
   */
  private checkAnswers(): void {
    for (const row of this.rows) {
      if (row.field.kind !== "structured" || row.rank !== 3 || row.label === "") continue;
      const kind = valueKind(row.field.value);
      if (kind === "text") continue;
      for (const { start, end } of findTerm(this.list, row.label)) {
        if (!this.free(start, end)) continue;
        const denied = this.negatedWords[this.list.findIndex((word) => word.start === start)]!;
        if (denied === (kind === "no")) this.support(start, end, row);
        else this.refuse(start, end, "contradiction", `Row ${this.rowNumber(row)} says “${row.field.label}: ${row.field.value}”.`, kind === "no" ? this.denied(start, end) : undefined);
      }
    }
  }

  private checkClaims(): void {
    const structured = this.rows.filter((row) => row.field.kind === "structured");
    for (const rule of this.rules) {
      for (const match of this.segment.text.matchAll(rule.say)) {
        const start = match.index;
        // A pattern may stop inside a word ("sustain" in "sustainably"); the mark covers whole words.
        const last = this.list.find((word) => word.start < start + match[0].length && word.end >= start + match[0].length);
        let end = Math.max(start + match[0].length, last?.end ?? 0);
        if (!this.free(start, end)) continue;

        const first = this.list.findIndex((word) => word.start >= start);
        const phrase = squash(match[0]);
        // All of it: "Microwave safe: No" does not say that the mug is not dishwasher safe.
        const denial = this.rows.find(
          (row) => row.denies.size > 0 && (this.wordsIn(start, end).every((word) => this.has(row.denies, word)) || (valueKind(row.field.value) === "no" && (row.label.search(new RegExp(rule.say.source, "iu")) >= 0 || (rule.backedBy ?? []).some((pattern) => pattern.test(row.label))))),
        );

        if (first >= 0 && this.negatedWords[first]) {
          // "Not dishwasher safe" is honest when the data says so.
          if (denial) this.support(start, end, denial);
          else this.refuse(start, end, "contradiction", `Says the product is not “${match[0]}”, and no row of the product data says that.`);
          continue;
        }

        let backing: SourceRow | undefined;
        if (rule.backedByValueOf) {
          backing = structured.find((row) => {
            const label = row.field.label.toLowerCase();
            const value = squash(row.field.value);
            return row.asserts !== "" && value !== "" && rule.backedByValueOf!.some((name) => label.includes(name)) && phrase.includes(value);
          });
          if (backing) {
            const at = this.segment.text.toLowerCase().indexOf(backing.field.value.trim().toLowerCase(), start);
            if (at >= 0) end = at + backing.field.value.trim().length;
          }
        } else if (rule.backedBy === undefined || rule.backedBy.length > 0) {
          backing = this.preferred(structured).find(
            (row) =>
              row.asserts !== "" &&
              (squash(row.asserts).includes(phrase) || (rule.backedBy ?? []).some((pattern) => pattern.test(row.asserts))),
          );
        }

        if (backing) this.support(start, end, backing);
        else if (denial && denial.field.kind === "structured")
          this.refuse(start, end, "contradiction", `Row ${this.rowNumber(denial)} says “${denial.field.label}: ${denial.field.value}”.`, this.denied(start, end));
        else if (rule.backedBy?.length === 0) {
          this.refuse(start, end, "risk-claim", `Claims about ${rule.label} are never allowed in product copy.`);
          Object.assign(this.marks.at(-1)!, { never: true });
        } else {
          const named = rule.backedByValueOf && structured.find((row) => rule.backedByValueOf!.some((name) => row.field.label.toLowerCase().includes(name)) && row.asserts !== "");
          const fix = named ? `${/^.* in /i.exec(match[0])?.[0] ?? ""}${named.field.value}` : undefined;
          this.refuse(start, end, "risk-claim", `No row of the product data backs this claim about ${rule.label}.`, fix);
        }
      }
    }
  }

  /** "Dishwasher safe." can become "Not dishwasher safe.", but only when that is all the sentence says. */
  private denied(start: number, end: number): string | undefined {
    const { text } = this.segment;
    const shown = text.slice(start, end);
    return /^\W*$/.test(text.slice(0, start) + text.slice(end)) ? `Not ${shown[0]!.toLowerCase()}${shown.slice(1)}` : undefined;
  }

  /** A sentence taken over from the shop's own notes word for word. The high-risk claims in it have been looked at before. */
  private checkRepeated(): void {
    const { text } = this.segment;
    let from = 0;
    for (const sentence of sentences(text)) {
      const start = text.indexOf(sentence, from);
      from = start + sentence.length;
      const said = squash(sentence);
      const row = said.length >= 8 ? this.rows.find((item) => item.sentences.includes(said)) : undefined;
      if (row && start >= 0 && this.free(start, from)) this.support(start, from, row);
    }
  }

  /** Phrases that promise something although each word is harmless. They need a row that says the same. */
  private checkPromises(): void {
    const { text } = this.segment;
    const harmless = [...text.matchAll(HARMLESS)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    for (const rule of PROMISES) {
      for (const match of text.matchAll(rule.say)) {
        const start = match.index;
        const end = start + match[0].length;
        if (!this.free(start, end) || harmless.some((span) => start < span.end && end > span.start)) continue;
        const phrase = squash(match[0]);
        const backing = this.preferred(this.rows).find((row) => squash(row.asserts).includes(phrase));
        if (backing) this.support(start, end, backing);
        else this.refuse(start, end, "promise", `This is a promise about ${rule.label}. No row of the product data makes it.`);
      }
    }
  }

  /**
   * Reads each clause for a statement that no word gave away: "Works in every home", "Packed one by one".
   * A clause is let off when one of its words is tied to a row other than the name and the category.
   */
  private checkClauses(): void {
    const { text } = this.segment;
    const clauses: number[][] = [[]];
    this.list.forEach((word, index) => {
      if (index > 0 && /[.;:,!?–—()]/.test(text.slice(this.list[index - 1]!.end, word.start))) clauses.push([]);
      clauses.at(-1)!.push(index);
    });
    const harmless = [...text.matchAll(HARMLESS)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    const isHarmless = (word: Word) => harmless.some((span) => word.start >= span.start && word.end <= span.end);
    const specific = new Map(this.rows.map((row) => [row.field.id, row.rank === 3 || row.rank === 0]));

    for (const clause of clauses) {
      if (clause.length === 0) continue;
      const from = this.list[clause[0]!]!.start;
      const to = this.list[clause.at(-1)!]!.end;
      const inClause = this.marks.filter((mark) => mark.start < to && mark.end > from);
      // Nothing to add where a mark already sends the clause to a person.
      if (inClause.some((mark) => mark.status === "unsupported" || specific.get(mark.field))) continue;

      const at = clause.find((index, position) => {
        const word = this.list[index]!;
        if (!this.free(word.start, word.end) || isHarmless(word)) return false;
        return ABSOLUTES.has(word.norm) || (this.negatedWords[index]! && !this.warnedOf[index]!) || this.states(clause, position);
      });
      if (at === undefined) continue;
      // Up to the end of the clause, or to the next thing that already has a mark.
      const start = this.list[at]!.start;
      const next = Math.min(...this.taken.filter((span) => span.start > start).map((span) => span.start), to);
      const last = this.list.findLast((word) => word.start >= start && word.end <= next)!;
      this.refuse(start, last.end, "promise", "This says something about the product that no row of the product data says.");
    }
  }

  /** Is the word at this position a verb with the product as the one who does it, or to whom it was done? */
  private states(clause: number[], position: number): boolean {
    const word = this.list[clause[position]!]!;
    const before = position > 0 ? this.list[clause[position - 1]!]!.norm : undefined;
    if (STATING_VERBS.has(word.norm)) return before === undefined || !NOUN_BEFORE.has(before) || /^(?:that|this)$/.test(before);
    // "Set a calm mood" is said to the reader. "Set in oak" is said of the product.
    if (word.norm === "set" && before === undefined && /^(?:a|an|the|your|it|them)$/.test(this.list[clause[position + 1] ?? -1]?.norm ?? "")) return false;
    if (STATING_PARTICIPLES.has(word.norm)) return before === undefined || /^(?:is|are|was|were|been|and|carefully|specially)$/.test(before);
    if (MEASURABLE.has(word.norm)) return clause.slice(Math.max(0, position - 3), position).some((index) => /^(?:is|are|was)$/.test(this.list[index]!.norm));
    // "You can put it", "it will take": able to, bound to.
    const subject = clause.slice(0, position).map((index) => this.list[index]!.norm);
    const able = subject.some((norm) => /^(?:can|will|would|could|may|must|you'll|it'll|won't|can't)$/.test(norm));
    return able && isNeutral(this.neutral, word.norm) && !FUNCTION_WORDS.has(word.norm) && !OPEN_VERBS.has(word.norm);
  }

  private wordsIn(start: number, end: number): Word[] {
    return this.list.filter((word) => word.start >= start && word.end <= end && !FUNCTION_WORDS.has(word.norm));
  }

  private has(found: Set<string>, word: Word): boolean {
    return stems(word.norm).some((stem) => found.has(stem)) || (word.norm.length >= 5 && !isNeutral(this.neutral, word.norm) && [...found].some((own) => slipped(own, word.norm)));
  }

  /** "Steel lid" when the lid row says bamboo: both words are in the data, the statement is not. */
  private checkParts(): void {
    const parts = this.rows
      .filter((row) => row.field.kind === "structured" && row.asserts !== "" && valueKind(row.field.value) === "text")
      .map((row) => ({
        row,
        names: words(row.field.label).filter((word) => !GENERIC_PARTS.has(word.norm) && !FUNCTION_WORDS.has(word.norm)),
        materials: words(row.field.value).filter((word) => isMaterial(word.norm)),
      }))
      .filter((part) => part.names.length > 0 && part.materials.length > 0);

    for (const { row, names, materials } of parts) {
      this.list.forEach((word, index) => {
        if (!names.some((name) => sameWord(name.norm, word.norm))) return;
        const said = this.materialsOf(index);
        const material = said.find((item) => !materials.some((own) => sameWord(own.norm, item.norm) || slipped(own.norm, item.norm)));
        if (!material) return;
        const start = Math.min(material.start, word.start);
        const end = Math.max(material.end, word.end);
        const overlapping = this.marks.filter((mark) => mark.start < end && mark.end > start);
        if (!overlapping.some((mark) => mark.status === "unsupported")) {
          // "The lining is made of recycled polyester": another row may have backed "recycled" already.
          overlapping.forEach((mark) => this.marks.splice(this.marks.indexOf(mark), 1));
          const shown = this.segment.text;
          const own = row.field.value.trim();
          const alone = !this.list.some((other) => other.end === material.start - 1 && !FUNCTION_WORDS.has(other.norm));
          const fix = alone && /^[\p{L} -]{2,30}$/u.test(own) ? shown.slice(start, material.start) + matchCase(own, material.text) + shown.slice(material.end, end) : undefined;
          this.refuse(start, end, "wrong-part", `Row ${this.rowNumber(row)} says “${row.field.label}: ${row.field.value}”.`, fix);
        }
      });
    }
  }

  /** The materials said of the word at this index: "acacia wood handle", "lid made of steel", "lid in steel". */
  private materialsOf(index: number): Word[] {
    const sameClause = (a: Word, b: Word) => !/[.;:,!?]/.test(this.segment.text.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)));
    const word = this.list[index]!;
    /** "acacia wood" is one material in two words. */
    const run = (at: number): Word[] => {
      const found = [this.list[at]!];
      for (let i = at - 1; i >= 0 && isMaterial(this.list[i]!.norm) && sameClause(this.list[i]!, word); i--) found.unshift(this.list[i]!);
      for (let i = at + 1; i < this.list.length && i !== index && isMaterial(this.list[i]!.norm) && sameClause(this.list[i]!, word); i++) found.push(this.list[i]!);
      return found;
    };
    for (let i = index - 1; i >= Math.max(0, index - 4); i--) {
      if (FUNCTION_WORDS.has(this.list[i]!.norm) || !sameClause(this.list[i]!, word)) break;
      if (isMaterial(this.list[i]!.norm)) return run(i);
    }
    let linked = false;
    for (let i = index + 1; i < Math.min(this.list.length, index + 6); i++) {
      const next = this.list[i]!;
      if (!sameClause(word, next)) break;
      if (["of", "in", "from", "is"].includes(next.norm)) linked = true;
      else if (["and", "with", "for", "on"].includes(next.norm)) break;
      else if (linked && isMaterial(next.norm)) return run(i);
    }
    return [];
  }

  private checkQuantities(): void {
    const all = quantities(this.segment.text);
    for (const claim of all) {
      if (!this.free(claim.start, claim.end)) continue;
      const shown = this.segment.text.slice(claim.start, claim.end);
      const named = claim.dimension === "count" ? undefined : this.measureNear(claim, all);
      const matches = this.preferred(this.rows.filter((row) => row.quantities.some((own) => sameQuantity(claim, own))));
      // "9 cm wide" next to "Width: 7 cm" and "Size: 7 x 9 cm": the row that speaks about the width decides.
      const own = named !== undefined && this.rows.some((row) => row.measure === named && row.quantities.length > 0);
      const fitting = matches.find((row) =>
        claim.dimension === "count" ? this.countFits(claim, row) : !named || row.measure === named || (!row.measure && !own),
      );
      if (fitting) {
        this.support(claim.start, claim.end, fitting);
      } else if (matches[0]) {
        const row = matches[0];
        this.refuse(
          claim.start,
          claim.end,
          claim.dimension === "count" ? "number" : "measurement",
          `${shown} belongs to row ${this.rowNumber(row)}, “${row.field.label}”, not to what is said here.`,
          this.figureFor(claim, named),
        );
      } else {
        this.refuse(claim.start, claim.end, claim.dimension === "count" ? "number" : "measurement", `“${shown}” is not in the product data.`, this.figureFor(claim, named));
      }
    }
  }

  /** The figure the data has for this measure, if there is exactly one it can mean. */
  private figureFor(claim: Quantity, named: string | undefined): string | undefined {
    if (claim.dimension === "count") return undefined;
    const rows = this.rows.filter(
      (row) =>
        row.field.kind === "structured" &&
        row.rank === 3 &&
        row.quantities.length === 1 &&
        row.quantities[0]!.dimension === claim.dimension &&
        row.quantities[0]!.end - row.quantities[0]!.start >= cleanText(row.field.value).length,
    );
    const fitting = named ? rows.filter((row) => row.measure === named) : rows;
    return fitting.length === 1 ? cleanText(fitting[0]!.field.value) : undefined;
  }

  /** Which measure is this figure said to be? "30 cm wide", "a height of 30 cm", "30 cm in diameter", "Height: 30 cm". */
  private measureNear(claim: Quantity, all: Quantity[]): string | undefined {
    const blocked = (from: number, to: number, ends = /[.;:,!?]/) =>
      ends.test(this.segment.text.slice(from, to)) || all.some((other) => other !== claim && other.start >= from && other.end <= to);
    const after = this.list.filter((word) => word.start >= claim.end).slice(0, 3);
    const before = this.list.filter((word) => word.end <= claim.start).slice(-4).reverse();
    const next = this.measureAfter(claim, after, blocked);
    if (next) return next;
    for (const word of before) {
      const measure = measureNamed(word.norm);
      if (!measure || blocked(word.end, claim.start, /[.;,!?]/)) continue;
      // "10 cm in diameter and 360 g": the word belongs to the figure in front of it.
      const taken = all.some((other) => other !== claim && other.end <= word.start && this.measureAfter(other, this.list.filter((item) => item.start >= other.end).slice(0, 3), blocked) === measure && word.start - other.end < 6);
      if (!taken) return measure;
    }
    return undefined;
  }

  private measureAfter(claim: Quantity, after: Word[], blocked: (from: number, to: number) => boolean): string | undefined {
    if (after[0] && !blocked(claim.end, after[0].start) && measureNamed(after[0].norm)) return measureNamed(after[0].norm);
    return after[0]?.norm === "in" && after[1] && !blocked(claim.end, after[1].start) ? measureNamed(after[1].norm) : undefined;
  }

  /** A bare number needs a neighbour from the same row: "12 pieces" is not backed by "Colors: 12". */
  private countFits(claim: Quantity, row: SourceRow): boolean {
    const following = this.list.filter((word) => word.start >= claim.end && !FUNCTION_WORDS.has(word.norm));
    const previous = this.list.findLast((word) => word.end <= claim.start && !FUNCTION_WORDS.has(word.norm));
    const near = following.filter((word) => !/[.,;:!?]/.test(this.segment.text.slice(claim.end, word.start)));
    // "120 dotted pages", "36 silicone pieces": words that other rows give may stand in between.
    const reach = near.slice(0, 3).findIndex((word) => !this.rows.some((other) => other.rank === 3 && this.has(other.stems, word)));
    const nextNear = near.slice(0, reach < 0 ? 3 : reach + 1).find((word) => this.has(row.stems, word)) ?? near[0];
    // A colon is fine on this side: "Pockets: 4".
    const previousNear = previous && !/[.,;!?]/.test(this.segment.text.slice(previous.end, claim.start)) ? previous : undefined;
    // "Pen Set 160" is a name. "A set of 160 pens" is a count, and a name does not back it:
    // the number has to stand next to the same word as it does in the name.
    if (row.rank === 2) {
      const name = squash(row.field.value);
      const shown = this.segment.text.slice(claim.start, claim.end);
      const before = this.list.findLast((word) => word.end <= claim.start);
      const after = this.list.find((word) => word.start >= claim.end);
      return (before !== undefined && name.includes(squash(before.text + shown))) || (after !== undefined && name.includes(squash(shown + after.text)));
    }
    if (nextNear && this.has(row.stems, nextNear)) return true;

    const counts = words(`${row.field.label} ${row.field.value}`).some((word) => COUNT_NOUNS.has(word.norm));
    if (counts) {
      if (!nextNear || COUNT_NOUNS.has(nextNear.norm)) return true;
      const named = this.rows.filter((other) => other.rank === 1 || other.rank === 2);
      return named.some((other) => this.has(other.stems, nextNear));
    }
    if (previousNear !== undefined && this.has(row.stems, previousNear)) return true;
    // "The number of colors is listed as 8.": nothing after the figure that it could belong to.
    const earlier = this.list.filter((word) => word.end <= claim.start && !FUNCTION_WORDS.has(word.norm) && !/[.,;!?\d]/.test(this.segment.text.slice(word.end, claim.start)));
    return near.length === 0 && earlier.slice(-3).some((word) => this.has(row.stems, word));
  }

  private checkWords(): void {
    const harmless = [...this.segment.text.matchAll(HARMLESS)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    const inPhrase = (word: Word) => harmless.some((span) => word.start >= span.start && word.end <= span.end);
    let i = 0;
    while (i < this.list.length) {
      const word = this.list[i]!;
      if (!this.free(word.start, word.end) || FUNCTION_WORDS.has(word.norm) || (inPhrase(word) && !this.rows.some((row) => this.has(row.stems, word)))) {
        i++;
        continue;
      }
      const candidates = this.preferred(this.rows.filter((row) => this.has(row.stems, word)));
      const isNegated = this.negatedWords[i]!;
      const denial = this.rows.find((row) => this.has(row.denies, word));

      if (isNegated && denial && candidates.length === 0) {
        this.support(word.start, word.end, denial);
        i++;
      } else if (isNeutral(this.neutral, word.norm) && candidates.length === 0) {
        i++;
      } else if (isNegated && denial) {
        this.support(word.start, word.end, denial);
        i++;
      } else if (candidates.length === 0 && !denial && (this.warnedOf[i] || (/^protect(?:ed)?$/.test(word.norm) && this.list.slice(i + 1, i + 3).some((_, offset) => keepsAway(this.list, i + 1 + offset))))) {
        // "Keep it away from heavy rain" promises nothing. A claim in it has been dealt with above.
        i++;
      } else if (candidates.length > 0 && isNegated && !isNeutral(this.neutral, word.norm)) {
        const row = candidates[0]!;
        this.refuse(word.start, word.end, "contradiction", `Row ${this.rowNumber(row)} says “${row.field.label}: ${row.field.value}”.`);
        i++;
      } else if (candidates.length > 0) {
        const { row, last } = this.longestRun(i, candidates);
        this.support(word.start, this.list[last]!.end, row);
        i = last + 1;
      } else if (denial && !isNeutral(this.neutral, word.norm)) {
        this.refuse(word.start, word.end, "contradiction", `Row ${this.rowNumber(denial)} says “${denial.field.label}: ${denial.field.value}”.`);
        i++;
      } else {
        const last = this.unknownRun(i);
        const end = this.list[last]!.end;
        this.refuse(word.start, end, "not-in-data", `“${this.segment.text.slice(word.start, end)}” is not in the product data.`);
        i = last + 1;
      }
    }
  }

  /** Of the rows that contain this word, the one that also covers the most words after it. */
  private longestRun(from: number, candidates: SourceRow[]): { row: SourceRow; last: number } {
    let best = { row: candidates[0]!, last: from };
    for (const row of candidates) {
      let last = from;
      for (let next = from + 1; next < this.list.length; next++) {
        const word = this.list[next]!;
        if (!this.free(word.start, word.end) || /[.;:,!?]/.test(this.segment.text.slice(this.list[next - 1]!.end, word.start))) break;
        if (FUNCTION_WORDS.has(word.norm)) continue;
        if (!this.has(row.stems, word) || this.negatedWords[next]) break;
        last = next;
      }
      if (last > best.last) best = { row, last };
    }
    return best;
  }

  private unknownRun(from: number): number {
    let last = from;
    for (let next = from + 1; next < this.list.length; next++) {
      const word = this.list[next]!;
      if (/[.;:,!?]/.test(this.segment.text.slice(this.list[next - 1]!.end, word.start))) break;
      const known = FUNCTION_WORDS.has(word.norm) || isNeutral(this.neutral, word.norm) || this.rows.some((row) => this.has(row.stems, word) || this.has(row.denies, word));
      if (known || !this.free(word.start, word.end)) break;
      last = next;
    }
    return last;
  }
}

export function checkLimits(copy: Copy, channel: Channel, voice: Voice): LimitProblem[] {
  const problems: LimitProblem[] = [];
  const title = lengthOf(copy.title.text);
  if (title === 0) problems.push({ part: "title", message: "The title is empty." });
  if (title > channel.title.max) {
    problems.push({ part: "title", message: `The title has ${title} characters. ${channel.name} allows ${channel.title.max}.` });
  }
  const { min, max, maxLength } = channel.bullets;
  if (copy.bullets.length < min) problems.push({ part: "bullets", message: `${channel.name} needs at least ${min} bullets.` });
  if (copy.bullets.length > max) problems.push({ part: "bullets", message: `${channel.name} allows at most ${max} bullets.` });
  copy.bullets.forEach((bullet, index) => {
    const length = lengthOf(bullet.text);
    if (length === 0) problems.push({ part: "bullets", message: `Bullet ${index + 1} is empty.` });
    if (length > maxLength) {
      problems.push({ part: "bullets", message: `Bullet ${index + 1} has ${length} characters. ${channel.name} allows ${maxLength}.` });
    }
  });
  const description = lengthOf(descriptionText(copy));
  if (description === 0) problems.push({ part: "description", message: "The description is empty." });
  if (description > channel.description.max) {
    problems.push({
      part: "description",
      message: `The description has ${description} characters. ${channel.name} allows ${channel.description.max}.`,
    });
  }
  const terms = [...channel.bannedTerms, ...voice.avoid];
  const unread = unreadParts(copy);
  for (const { path, segment } of segmentsOf(copy)) {
    // Refused as a whole already, whatever words are in it.
    if (unread.has(path)) continue;
    const list = words(segment.text);
    for (const term of terms) {
      const hit = findTerm(list, term).length > 0;
      if (hit) problems.push({ part: path.split(".")[0] as LimitProblem["part"], message: `“${term}” is not allowed here.` });
    }
  }
  return problems;
}

/** Text is cleaned before it is checked and before it is stored, so what was checked is what is shown. */
export function cleanCopy(copy: Copy): Copy {
  const clean = (segment: Segment): Segment => ({ text: cleanText(segment.text), sources: [...new Set(segment.sources)] });
  return {
    title: clean(copy.title),
    bullets: copy.bullets.map(clean).filter((segment) => segment.text !== ""),
    description: copy.description.map(clean).filter((segment) => segment.text !== ""),
  };
}

/**
 * How much is read word by word, in characters: one part, and all parts of one copy together.
 *
 * Reading a part takes time that grows with the square of its length, and it happens on a server that every
 * team shares: 81 parts of 5,000 characters kept it busy for twelve seconds. The largest channel takes 600
 * characters of description, so copy beyond these limits could not be approved in any case. It is marked as a
 * whole and waits for a person, which is the answer the check gives to anything it cannot vouch for.
 */
export const CHECK_LIMITS = { part: 2_000, copy: 12_000 };

/** The parts that are not read, each with the reason. Parts are read in their order until the copy's share is used up. */
function unreadParts(copy: Copy): Map<SegmentPath, Mark> {
  const refused = new Map<SegmentPath, Mark>();
  const number = (value: number) => value.toLocaleString("en-US");
  let read = 0;
  for (const { path, segment } of segmentsOf(copy)) {
    const { length } = segment.text;
    const message =
      length > CHECK_LIMITS.part
        ? `This part has ${number(length)} characters. More than ${number(CHECK_LIMITS.part)} in one part are not checked: shorten it, or split it.`
        : read + length > CHECK_LIMITS.copy
          ? `The copy is longer than ${number(CHECK_LIMITS.copy)} characters in all. From here on it was not checked: shorten it.`
          : undefined;
    if (message) refused.set(path, { start: 0, end: length, status: "unsupported", rule: "too-long", message, never: true });
    else read += length;
  }
  return refused;
}

export function checkCopy(copy: Copy, facts: ProductFacts, channel: Channel, voice: Voice): Report {
  const rows = facts.fields.map((field) => readRow(field, facts));
  const rules = claimRules(facts.category);
  const neutral = neutralWords(facts.category);
  const banned = [...channel.bannedTerms, ...voice.avoid];
  const unread = unreadParts(copy);
  const segments = segmentsOf(copy).map(({ path, segment }) => ({ path, marks: unread.has(path) ? [unread.get(path)!] : new SegmentCheck(segment, facts, rows, neutral, rules, banned).run() }));
  return summed(segments, checkLimits(copy, channel, voice));
}

function summed(segments: Report["segments"], limits: LimitProblem[]): Report {
  const unsupported = segments.reduce((sum, part) => sum + part.marks.filter((mark) => mark.status === "unsupported").length, 0);
  return { clean: unsupported === 0 && limits.length === 0, unsupported, segments, limits };
}

/**
 * Adds what a second reader objected to. It can only add: there is no way to say here that something is fine,
 * so neither a model nor text that talks to a model can clear a mark the code has set.
 */
export function withObjections(report: Report, copy: Copy, objections: Objection[]): Report {
  const texts = new Map(segmentsOf(copy).map(({ path, segment }) => [path, segment.text]));
  const standing = objections.filter((objection) => [...texts.values()].includes(objection.sentence));
  if (standing.length === 0) return report;
  const segments = report.segments.map(({ path, marks }) => {
    const text = texts.get(path) ?? "";
    let list = marks;
    for (const { sentence, words: quoted, reason, by } of standing) {
      if (sentence !== text) continue;
      const at = quoted ? text.indexOf(quoted) : -1;
      const start = at < 0 ? 0 : at;
      const end = at < 0 ? text.length : at + quoted.length;
      const added: Mark = { start, end, status: "unsupported", rule: "objection", message: `${by === "model" ? "The second reader" : "A reviewer"} objected: ${reason}` };
      list = [...list.filter((mark) => mark.status === "unsupported" || mark.end <= start || mark.start >= end), added];
    }
    return { path, marks: list.toSorted((a, b) => a.start - b.start || a.end - b.end) };
  });
  return { ...summed(segments, report.limits), objections: standing };
}
