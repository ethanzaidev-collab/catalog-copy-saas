/** One product, one channel: write, check, rewrite once with the reasons, check again. */
import { checkCopy, cleanCopy, withObjections } from "../gate/check";
import { cleanText } from "../gate/text";
import {
  descriptionText,
  lengthOf,
  segmentsOf,
  withPart,
  type Channel,
  type Copy,
  type Objection,
  type ProductFacts,
  type Report,
  type SegmentPath,
  type Voice,
} from "../types";
import type { SecondReader, Tokens, Writer } from "./types";

export interface Draft {
  copy: Copy;
  report: Report;
  tokens?: Tokens;
}

export interface Assignment {
  facts: ProductFacts;
  channel: Channel;
  voice: Voice;
  reader?: SecondReader | undefined;
}

/** What a rewrite is told: the exact words that failed and why. */
export function problemsOf({ copy, report }: Draft): string[] {
  const found = report.limits.map((limit) => limit.message);
  const segments = segmentsOf(copy);
  for (const part of report.segments) {
    const text = segments.find((item) => item.path === part.path)?.segment.text ?? "";
    for (const mark of part.marks) {
      if (mark.status === "unsupported") found.push(`${part.path}: “${text.slice(mark.start, mark.end)}”. ${mark.message}`);
    }
  }
  return found;
}

/** Whole sentences at the end can go without changing what the rest says. Nothing is ever cut mid-sentence. */
export function trimToFit(copy: Copy, channel: Channel): Copy {
  const description = [...copy.description];
  while (description.length > 1 && lengthOf(descriptionText({ ...copy, description })) > channel.description.max) description.pop();
  const bullets = copy.bullets.filter((bullet) => lengthOf(bullet.text) <= channel.bullets.maxLength);
  return { ...copy, bullets: (bullets.length >= channel.bullets.min ? bullets : copy.bullets).slice(0, channel.bullets.max), description };
}

const added = (...parts: (Tokens | undefined)[]): { tokens?: Tokens } => {
  const known = parts.filter((part) => part !== undefined);
  if (known.length === 0) return {};
  return { tokens: { input: known.reduce((sum, part) => sum + part.input, 0), output: known.reduce((sum, part) => sum + part.output, 0) } };
};

const short = (text: string, max: number) => [...cleanText(text)].slice(0, max).join("");

/** The reader's answer is untrusted: an objection to a sentence that is not there is dropped, and nothing else is read from it. */
export async function secondReading(reader: SecondReader, facts: ProductFacts, copy: Copy): Promise<{ objections: Objection[]; tokens?: Tokens }> {
  const sentences = segmentsOf(copy).map(({ segment }) => segment.text);
  const { wrong, tokens } = await reader.read({ facts, sentences });
  const objections = wrong.flatMap(({ sentence, words, reason }) => {
    const text = sentences[sentence];
    return text ? [{ sentence: text, words: text.includes(words) ? words : "", reason: short(reason, 200) || "No reason given.", by: "model" as const }] : [];
  });
  return { objections, ...(tokens ? { tokens } : {}) };
}

/** Earlier objections stay with the sentences they were made about. */
async function checked(copy: Copy, { facts, channel, voice, reader }: Assignment, spent: Tokens | undefined, earlier: Objection[] = []): Promise<Draft> {
  const second = reader ? await secondReading(reader, facts, copy) : undefined;
  const report = withObjections(checkCopy(copy, facts, channel, voice), copy, [...earlier, ...(second?.objections ?? [])]);
  return { copy, report, ...added(spent, second?.tokens) };
}

export async function produce(writer: Writer, assignment: Assignment): Promise<Draft[]> {
  const { facts, channel, voice } = assignment;
  const attempt = async (previous?: Draft): Promise<Draft> => {
    const { copy, tokens } = await writer.write({ facts, channel, voice, ...(previous ? { previous: previous.copy, problems: problemsOf(previous) } : {}) });
    return checked(trimToFit(cleanCopy(copy), channel), assignment, tokens);
  };
  const first = await attempt();
  if (first.report.clean) return [first];
  return [first, await attempt(first)];
}

/** Writes one part again and leaves the rest alone. Gives nothing back when no other wording was found. */
export async function produceRewrite(writer: Writer, assignment: Assignment, previous: Draft, path: SegmentPath): Promise<Draft | undefined> {
  const { facts, channel, voice } = assignment;
  let current = previous;
  let best: Draft | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { segment, tokens } = await writer.rewrite({ facts, channel, voice, previous: current.copy, path, problems: problemsOf(current).filter((line) => line.startsWith(`${path}:`)) });
    const text = cleanText(segment.text);
    if (!text || segmentsOf(current.copy).some((part) => part.segment.text === text)) break;
    const next = await checked(withPart(current.copy, path, { text, sources: [...new Set(segment.sources)] }), assignment, tokens, previous.report.objections);
    current = { ...next, ...added(best?.tokens, next.tokens) };
    best = current;
    if (current.report.segments.find((part) => part.path === path)!.marks.every((mark) => mark.status === "supported")) break;
  }
  return best;
}
