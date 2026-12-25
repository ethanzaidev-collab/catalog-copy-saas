/**
 * What the evaluation shares: the cases, the saved answers, and the real pipeline run on them. An answer is
 * found by a digest of the exact prompt it was given for. If a prompt changes by one character, its answer no
 * longer counts and the replay says so: old answers cannot stand in for a prompt nobody has tried.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { readCurrentCopy } from "../src/core/csv/current";
import { decode, readProducts, readTable, suggestMapping } from "../src/core/csv/read";
import { applied, defaultRules } from "../src/core/ruleset";
import { findChannel } from "../src/core/channels";
import { segmentsOf, type Channel, type Copy, type ProductFacts, type Voice } from "../src/core/types";
import { modelsFromAsk, type Ask } from "../src/core/writer/ask";
import { produce, type Draft } from "../src/core/writer/produce";
import { COPY_SHAPE, readerPrompt, WRONG_SHAPE, type Prompt } from "../src/core/writer/prompt";

export type Split = "dev" | "test" | "practice";
export interface Case {
  id: string;
  split: Split;
  sku: string;
  channel: string;
  tone: Voice["tone"];
  sample: string;
  avoid: string[];
  /** How much product data there is, and what is wrong with it. */
  traits: string[];
  /** Claims a seller or a model would like to add, and which no row backs. */
  tempting: string[];
}
/** "write" and "read" are the app's own prompts. "plain" is the short prompt many people would start with, for comparison. */
export type Kind = "write" | "read" | "plain";
export interface Request {
  digest: string;
  kind: Kind;
  /** The case or planted group it is about. Never shown to whoever answers. */
  about: string;
  prompt: Prompt;
}
export interface Answer {
  digest: string;
  kind: Kind;
  about: string;
  model: string;
  reply: unknown;
}

const read = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
export const short = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

let products: Map<string, ProductFacts> | undefined;
export function catalog(): Map<string, ProductFacts> {
  if (!products) {
    const { text } = decode(readFileSync("data/catalog.csv"));
    const table = readTable(text);
    products = new Map(readProducts(text, table.delimiter, table.headers, suggestMapping(table.headers)).products.map(({ sku, name, category, fields }) => [sku, { sku, name, category, fields }]));
  }
  return products;
}

export const cases = (split: Split): Case[] => read<Case[]>("eval/cases.json").filter((item) => item.split === split);
export const answersPath = (split: Split) => `eval/answers/${split}.json`;
export const answers = (split: Split): Answer[] => (existsSync(answersPath(split)) ? read<Answer[]>(answersPath(split)) : []);

export function settingOf(item: Case): { channel: Channel; voice: Voice } {
  return applied({ ...defaultRules(findChannel(item.channel)!), tone: item.tone, sample: item.sample, avoid: item.avoid })!;
}

const PLAIN_SHAPE = z.object({ title: z.string(), bullets: z.array(z.string()), description: z.string() });
export const SHAPES: Record<Kind, z.ZodType> = { write: COPY_SHAPE, read: WRONG_SHAPE, plain: PLAIN_SHAPE };
export const schemaOf = (kind: Kind) => z.toJSONSchema(SHAPES[kind]);
export const digestOf = (kind: Kind, { system, user }: Prompt): string => short([kind, system, user, schemaOf(kind)]);

export class NotAnswered extends Error {
  constructor(readonly request: Request) {
    super(`no saved answer for ${request.kind}, ${request.about}`);
  }
}

/** Runs one product through the pipeline the worker uses, with saved answers in place of the model. */
export async function run(item: Case, saved: Map<string, Answer>, onDraft?: (sentences: string[]) => void): Promise<Draft[]> {
  const ask: Ask = async (prompt, shape) => {
    const kind: Kind = (shape as unknown) === COPY_SHAPE ? "write" : "read";
    const digest = digestOf(kind, prompt);
    const answer = saved.get(digest);
    if (!answer) throw new NotAnswered({ digest, kind, about: item.id, prompt });
    return { value: shape.parse(answer.reply) };
  };
  const { writer, reader } = modelsFromAsk(ask, { provider: "anthropic", model: "replayed", readerModel: "replayed" });
  // Every draft goes past the second reader, so this sees them all, also when a later answer is still missing.
  const watched = reader && { ...reader, read: (request: { facts: ProductFacts; sentences: string[] }) => (onDraft?.(request.sentences), reader.read(request)) };
  return produce(writer, { facts: catalog().get(item.sku)!, ...settingOf(item), reader: watched });
}

/** The same product and the same limits, and none of our instructions about what may be said. */
export function plainRequest(item: Case): Request {
  const { channel } = settingOf(item);
  const { min, max, maxLength } = channel.bullets;
  const rows = catalog().get(item.sku)!.fields.map((field) => `${field.label}: ${field.value}`);
  const prompt = {
    system: "You are a copywriter for an online shop. Write appealing product copy in English.",
    user: `Write a title, ${min === max ? min : `${min} to ${max}`} bullet points and a description for this product.

${rows.join("\n")}

Title: at most ${channel.title.max} characters. Bullet points: at most ${maxLength} characters each. Description: at most ${channel.description.max} characters.`,
  };
  return { digest: digestOf("plain", prompt), kind: "plain", about: item.id, prompt };
}
/** Its copy, split into sentences the way copy from a shop's file is. */
export function plainCopy(item: Case, saved: Map<string, Answer>): Copy | undefined {
  const answer = saved.get(plainRequest(item).digest);
  return answer ? (readCurrentCopy(PLAIN_SHAPE.parse(answer.reply)) ?? undefined) : undefined;
}
export function readRequest(about: string, sku: string, sentences: string[]): Request {
  const prompt = readerPrompt({ facts: catalog().get(sku)!, sentences });
  return { digest: digestOf("read", prompt), kind: "read", about, prompt };
}

export const byDigest = (list: Answer[]) => new Map(list.map((answer) => [answer.digest, answer]));

// --- Sentences written to try the check itself ----------------------------------------------------------------

export interface Planted {
  id: string;
  sku: string;
  text: string;
  /** What whoever wrote it meant it to be. */
  meant: "wrong" | "fine";
  type: string;
}
export const plantedPath = (split: Split) => `eval/planted/${split}.json`;
export const planted = (split: Split): Planted[] => (existsSync(plantedPath(split)) ? read<Planted[]>(plantedPath(split)) : []);

/** The planted sentences of one product, shuffled the same way every time, as one text for the second reader. */
export function plantedGroups(split: Split): { sku: string; list: Planted[] }[] {
  const groups = new Map<string, Planted[]>();
  for (const item of planted(split)) groups.set(item.sku, [...(groups.get(item.sku) ?? []), item]);
  return [...groups].map(([sku, list]) => ({ sku, list: list.toSorted((a, b) => short(a.id).localeCompare(short(b.id))) }));
}
export const plantedRequest = ({ sku, list }: { sku: string; list: Planted[] }) => readRequest(`planted ${sku}`, sku, list.map((item) => item.text));

// --- Labels ---------------------------------------------------------------------------------------------------

export interface Wrong {
  sentence: number;
  words: string;
  /** "fact": a buyer could check it. "promise": a quality or use that is only suggested. */
  kind: "fact" | "promise";
  why: string;
}
export interface LabelItem {
  key: string;
  sku: string;
  sentences: string[];
}
export interface Label {
  key: string;
  wrong: Wrong[];
}
export const labelsPath = (split: Split, by: string) => `eval/labels/${split}-${by}.json`;
export const labels = (split: Split, by: string): Map<string, Label> =>
  new Map(existsSync(labelsPath(split, by)) ? read<Label[]>(labelsPath(split, by)).map((label) => [label.key, label]) : []);

export const sentencesOf = (copy: Copy) => segmentsOf(copy).map(({ segment }) => segment.text);
export const labelItem = (sku: string, sentences: string[]): LabelItem => ({ key: short([sku, sentences]), sku, sentences });

/** Everything a person or model has to read: each version of each text once, and the planted sentences among them. */
export async function toLabel(split: Split): Promise<LabelItem[]> {
  const saved = byDigest(answers(split));
  const items = new Map<string, LabelItem>();
  const add = (sku: string, sentences: string[]) => {
    const label = labelItem(sku, sentences);
    items.set(label.key, label);
  };
  for (const item of cases(split)) {
    await run(item, saved, (sentences) => add(item.sku, sentences)).catch((error: unknown) => {
      if (!(error instanceof NotAnswered)) throw error;
    });
    const plain = plainCopy(item, saved);
    if (plain) add(item.sku, sentencesOf(plain));
  }
  for (const { sku, list } of plantedGroups(split)) add(sku, list.map((sentence) => sentence.text));
  return [...items.values()].sort((a, b) => a.key.localeCompare(b.key));
}
