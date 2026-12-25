/**
 * The fact check. Plain code, no model: it reads the finished copy and decides, word by word,
 * which row of the product data each statement comes from.
 *
 * The default is "no". A word that is neither in the data nor on the reviewed list of words that state
 * nothing is marked, and marked copy cannot pass without a person.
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
  type ProductFacts,
  type Report,
  type RuleId,
  type Segment,
  type Voice,
} from "../types";
import { quantities, sameQuantity, type Quantity } from "./measure";
import {
  claimRules,
  COUNT_NOUNS,
  FUNCTION_WORDS,
  GENERIC_PARTS,
  MATERIALS,
  measureNamed,
  neutralWords,
  type ClaimRule,
} from "./rules";
import { cleanText, negated, sameWord, stems, valueKind, words, type Word } from "./text";

interface SourceRow {
  field: Field;
  /** What the row asserts: "Dishwasher safe" for a yes, "Capacity: 650 ml" for a value, "" for a no. */
  asserts: string;
  stems: Set<string>;
  /** Words the row says are not true of the product. */
  denies: Set<string>;
  quantities: Quantity[];
  measure: string | undefined;
  rank: number;
}

const LINK =
  /https?:\S*|www\.\S*|[\w.+-]+@[\w-]+\.\w+|\b[\w-]+\.(?:com|net|org|io|co|shop|store|info|biz|app|dev|example|test)\b\S*|<[^>]*>|\[[^\]]*\]\([^)]*\)|(?<!\d)\+?\d[\d ().-]{8,}\d(?!\d)/giu;

function readRow(field: Field, facts: ProductFacts): SourceRow {
  const value = cleanText(field.value);
  const label = cleanText(field.label);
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
    asserts: kind === "no" || !saysSomething ? "" : kind === "yes" ? label : `${label}: ${kept}`,
    stems: positive,
    denies,
    quantities: kind === "no" ? [] : [...quantities(kept), ...(kind === "yes" ? quantities(label) : [])],
    measure: words(label).map((word) => measureNamed(word.norm)).find(Boolean),
    rank: field.kind === "text" ? 0 : isCategory ? 1 : isName ? 2 : 3,
  };
}

const squash = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

class SegmentCheck {
  readonly marks: Mark[] = [];
  private readonly list: Word[];
  private readonly negatedWords: boolean[];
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
  }

  private free(start: number, end: number): boolean {
    return !this.taken.some((span) => start < span.end && end > span.start);
  }

  private support(start: number, end: number, row: SourceRow): void {
    this.taken.push({ start, end });
    this.marks.push({ start, end, status: "supported", field: row.field.id });
  }

  private refuse(start: number, end: number, rule: RuleId, message: string): void {
    this.taken.push({ start, end });
    this.marks.push({ start, end, status: "unsupported", rule, message });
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
    this.checkClaims();
    this.checkParts();
    this.checkQuantities();
    this.checkWords();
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

  private checkBannedTerms(): void {
    for (const term of this.banned) {
      const wanted = words(term);
      if (wanted.length === 0) continue;
      for (let i = 0; i + wanted.length <= this.list.length; i++) {
        if (!wanted.every((word, offset) => sameWord(word.norm, this.list[i + offset]!.norm))) continue;
        const start = this.list[i]!.start;
        const end = this.list[i + wanted.length - 1]!.end;
        if (this.free(start, end)) this.refuse(start, end, "banned-term", `“${term}” is not allowed here.`);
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
        const denial = this.rows.find((row) => row.denies.size > 0 && this.wordsIn(start, end).some((word) => this.has(row.denies, word)));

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
          this.refuse(start, end, "contradiction", `Row ${this.rowNumber(denial)} says “${denial.field.label}: ${denial.field.value}”.`);
        else if (rule.backedBy?.length === 0)
          this.refuse(start, end, "risk-claim", `Claims about ${rule.label} are never allowed in generated copy.`);
        else this.refuse(start, end, "risk-claim", `No row of the product data backs this claim about ${rule.label}.`);
      }
    }
  }

  private wordsIn(start: number, end: number): Word[] {
    return this.list.filter((word) => word.start >= start && word.end <= end && !FUNCTION_WORDS.has(word.norm));
  }

  private has(found: Set<string>, word: Word): boolean {
    return stems(word.norm).some((stem) => found.has(stem));
  }

  /** "Steel lid" when the lid row says bamboo: both words are in the data, the statement is not. */
  private checkParts(): void {
    const parts = this.rows
      .filter((row) => row.field.kind === "structured" && row.asserts !== "" && valueKind(row.field.value) === "text")
      .map((row) => ({
        row,
        names: words(row.field.label).filter((word) => !GENERIC_PARTS.has(word.norm) && !FUNCTION_WORDS.has(word.norm)),
        materials: words(row.field.value).filter((word) => MATERIALS.has(word.norm)),
      }))
      .filter((part) => part.names.length > 0 && part.materials.length > 0);

    for (const { row, names, materials } of parts) {
      this.list.forEach((word, index) => {
        if (!names.some((name) => sameWord(name.norm, word.norm))) return;
        const material = this.materialOf(index);
        if (!material || materials.some((own) => sameWord(own.norm, material.norm))) return;
        const start = Math.min(material.start, word.start);
        const end = Math.max(material.end, word.end);
        if (this.free(start, end)) {
          this.refuse(start, end, "wrong-part", `Row ${this.rowNumber(row)} says “${row.field.label}: ${row.field.value}”.`);
        }
      });
    }
  }

  /** The material said of the word at this index: "steel lid", "lid made of steel", "lid in steel". */
  private materialOf(index: number): Word | undefined {
    const sameClause = (a: Word, b: Word) => !/[.;:,!?]/.test(this.segment.text.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)));
    const word = this.list[index]!;
    for (let i = index - 1; i >= Math.max(0, index - 2); i--) {
      if (FUNCTION_WORDS.has(this.list[i]!.norm)) break;
      if (MATERIALS.has(this.list[i]!.norm) && sameClause(this.list[i]!, word)) return this.list[i];
    }
    let linked = false;
    for (let i = index + 1; i < Math.min(this.list.length, index + 6); i++) {
      const next = this.list[i]!;
      if (!sameClause(word, next)) break;
      if (["of", "in", "from", "is"].includes(next.norm)) linked = true;
      else if (["and", "with", "for", "on"].includes(next.norm)) break;
      else if (linked && MATERIALS.has(next.norm)) return next;
    }
    return undefined;
  }

  private checkQuantities(): void {
    const all = quantities(this.segment.text);
    for (const claim of all) {
      if (!this.free(claim.start, claim.end)) continue;
      const shown = this.segment.text.slice(claim.start, claim.end);
      const named = claim.dimension === "count" ? undefined : this.measureNear(claim, all);
      const matches = this.preferred(this.rows.filter((row) => row.quantities.some((own) => sameQuantity(claim, own))));
      const fitting = matches.find((row) =>
        claim.dimension === "count" ? this.countFits(claim, row) : !named || !row.measure || row.measure === named,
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
        );
      } else {
        this.refuse(claim.start, claim.end, claim.dimension === "count" ? "number" : "measurement", `“${shown}” is not in the product data.`);
      }
    }
  }

  /** Which measure is this figure said to be? "30 cm wide", "a height of 30 cm", "30 cm in diameter". */
  private measureNear(claim: Quantity, all: Quantity[]): string | undefined {
    const blocked = (from: number, to: number) =>
      /[.;:,!?]/.test(this.segment.text.slice(from, to)) || all.some((other) => other !== claim && other.start >= from && other.end <= to);
    const after = this.list.filter((word) => word.start >= claim.end).slice(0, 3);
    const before = this.list.filter((word) => word.end <= claim.start).slice(-4).reverse();
    if (after[0] && !blocked(claim.end, after[0].start) && measureNamed(after[0].norm)) return measureNamed(after[0].norm);
    const inMeasure = after[0]?.norm === "in" && after[1] && !blocked(claim.end, after[1].start) ? measureNamed(after[1].norm) : undefined;
    if (inMeasure) return inMeasure;
    for (const word of before) if (!blocked(word.end, claim.start) && measureNamed(word.norm)) return measureNamed(word.norm);
    return undefined;
  }

  /** A bare number needs a neighbour from the same row: "12 pieces" is not backed by "Colors: 12". */
  private countFits(claim: Quantity, row: SourceRow): boolean {
    const next = this.list.find((word) => word.start >= claim.end && !FUNCTION_WORDS.has(word.norm));
    const previous = this.list.findLast((word) => word.end <= claim.start && !FUNCTION_WORDS.has(word.norm));
    const nextNear = next && !/[.;:!?]/.test(this.segment.text.slice(claim.end, next.start)) ? next : undefined;
    // A colon is fine on this side: "Pockets: 4".
    const previousNear = previous && !/[.;!?]/.test(this.segment.text.slice(previous.end, claim.start)) ? previous : undefined;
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
    return previousNear !== undefined && this.has(row.stems, previousNear);
  }

  private checkWords(): void {
    let i = 0;
    while (i < this.list.length) {
      const word = this.list[i]!;
      if (!this.free(word.start, word.end) || FUNCTION_WORDS.has(word.norm)) {
        i++;
        continue;
      }
      const candidates = this.preferred(this.rows.filter((row) => this.has(row.stems, word)));
      const isNegated = this.negatedWords[i]!;
      const denial = this.rows.find((row) => this.has(row.denies, word));

      if (this.neutral.has(word.norm) && candidates.length === 0) {
        i++;
      } else if (isNegated && denial) {
        this.support(word.start, word.end, denial);
        i++;
      } else if (candidates.length > 0 && isNegated && !this.neutral.has(word.norm)) {
        const row = candidates[0]!;
        this.refuse(word.start, word.end, "contradiction", `Row ${this.rowNumber(row)} says “${row.field.label}: ${row.field.value}”.`);
        i++;
      } else if (candidates.length > 0) {
        const { row, last } = this.longestRun(i, candidates);
        this.support(word.start, this.list[last]!.end, row);
        i = last + 1;
      } else if (denial && !this.neutral.has(word.norm)) {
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
      const known = FUNCTION_WORDS.has(word.norm) || this.neutral.has(word.norm) || this.rows.some((row) => this.has(row.stems, word) || this.has(row.denies, word));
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
  for (const { path, segment } of segmentsOf(copy)) {
    const list = words(segment.text);
    for (const term of terms) {
      const wanted = words(term);
      const hit =
        wanted.length > 0 &&
        list.some((_, i) => wanted.every((word, offset) => list[i + offset] && sameWord(word.norm, list[i + offset]!.norm)));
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

export function checkCopy(copy: Copy, facts: ProductFacts, channel: Channel, voice: Voice): Report {
  const rows = facts.fields.map((field) => readRow(field, facts));
  const rules = claimRules(facts.category);
  const neutral = neutralWords(facts.category);
  const banned = [...channel.bannedTerms, ...voice.avoid];
  const segments = segmentsOf(copy).map(({ path, segment }) => ({
    path,
    marks: new SegmentCheck(segment, facts, rows, neutral, rules, banned).run(),
  }));
  const limits = checkLimits(copy, channel, voice);
  const unsupported = segments.reduce((sum, part) => sum + part.marks.filter((mark) => mark.status === "unsupported").length, 0);
  return { clean: unsupported === 0 && limits.length === 0, unsupported, segments, limits };
}
