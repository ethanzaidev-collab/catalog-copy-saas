/**
 * Replays the saved answers through the real pipeline and holds the result against the labels.
 *
 *   npx tsx eval/report.ts dev|test [--list]
 */
import { checkCopy, checkLimits, cleanCopy } from "../src/core/gate/check";
import { segmentsOf, type Copy, type ProductFacts, type Report } from "../src/core/types";
import { trimToFit } from "../src/core/writer/produce";
import { COPY_SHAPE, WRONG_SHAPE, writePrompt } from "../src/core/writer/prompt";
import { answers, byDigest, cases, catalog, digestOf, labelItem, labels, plainCopy, plantedGroups, plantedRequest, readRequest, run, sentencesOf, settingOf, type Answer, type Split, type Wrong } from "./lib";
import { settled } from "./label";

export interface Sentence {
  text: string;
  /** Where it stands: a first draft, the plain prompt's copy, or planted. */
  from: "draft" | "plain" | "planted";
  about: string;
  type: string;
  wrong: Wrong | undefined;
  rules: boolean;
  reader: boolean;
  /** What the rules marked, for looking at mistakes. */
  marked: string;
}

/** Wrong if both readers say so, or if the third agreed with the one who did. */
export function truth(split: Split): (sku: string, sentences: string[]) => (Wrong | undefined)[] {
  const [first, second] = [labels(split, "first"), labels(split, "second")];
  const third = new Map(settled(split).map((item) => [`${item.key} ${item.sentence}`, item]));
  return (sku, sentences) => {
    const { key } = labelItem(sku, sentences);
    const [a, b] = [first.get(key), second.get(key)];
    if (!a || !b) throw new Error(`nobody has read ${key} (${sku}) yet`);
    return sentences.map((_, index) => {
      const [one, two] = [a, b].map(({ wrong }) => wrong.find((item) => item.sentence === index));
      if (one && two) return one;
      const only = one ?? two;
      if (!only) return undefined;
      const decided = third.get(`${key} ${index}`);
      if (!decided) throw new Error(`the readers disagree about ${key}, sentence ${index}, and nobody has settled it`);
      return decided.wrong ? { ...only, kind: decided.kind ?? only.kind } : undefined;
    });
  };
}

function flagged(report: Report): string[] {
  return report.segments.map(({ marks }) => marks.flatMap((mark) => (mark.status === "unsupported" ? [`${mark.rule} ${mark.start}-${mark.end}`] : [])).join(", "));
}
function readerFlags(saved: Map<string, Answer>, digest: string, count: number): boolean[] {
  const answer = saved.get(digest);
  if (!answer) throw new Error("the second reader has not read everything yet");
  const { wrong } = WRONG_SHAPE.parse(answer.reply);
  return Array.from({ length: count }, (_, index) => wrong.some((item) => item.sentence === index));
}

/** Every sentence of the first drafts, of the plain prompt's copy and of the planted lists, with the truth and what each layer said. */
export function sentences(split: Split): Sentence[] {
  const saved = byDigest(answers(split));
  const isWrong = truth(split);
  const list: Sentence[] = [];
  const add = (from: Sentence["from"], about: string, sku: string, copy: Copy, report: Report, types?: string[]) => {
    // The title of a planted group is only there to make it a piece of copy.
    const skip = types ? 1 : 0;
    const texts = sentencesOf(copy).slice(skip);
    const wrong = isWrong(sku, texts);
    const rules = flagged(report).slice(skip);
    const digest = types ? plantedRequest(plantedGroups(split).find((group) => group.sku === sku)!).digest : readRequest(about, sku, texts).digest;
    const reader = readerFlags(saved, digest, texts.length);
    texts.forEach((text, index) => list.push({ text, from, about, type: types?.[index] ?? "", wrong: wrong[index], rules: rules[index] !== "", reader: reader[index]!, marked: rules[index]! }));
  };
  for (const item of cases(split)) {
    const facts = catalog().get(item.sku)!;
    const setting = settingOf(item);
    const answer = saved.get(digestOf("write", writePrompt({ facts, ...setting })));
    if (answer) {
      const copy = trimToFit(cleanCopy(COPY_SHAPE.parse(answer.reply)), setting.channel);
      add("draft", item.id, item.sku, copy, checkCopy(copy, facts, setting.channel, setting.voice));
    }
    const plain = plainCopy(item, saved);
    if (plain) add("plain", item.id, item.sku, plain, checkCopy(plain, facts, { ...setting.channel, bannedTerms: [] }, { ...setting.voice, avoid: [] }));
  }
  for (const { sku, list: group } of plantedGroups(split)) {
    const facts: ProductFacts = catalog().get(sku)!;
    const copy: Copy = { title: { text: facts.name, sources: [] }, bullets: [], description: group.map(({ text }) => ({ text, sources: [] })) };
    const { channel, voice } = settingOf(cases(split).find((item) => item.sku === sku)!);
    add("planted", sku, sku, copy, checkCopy(copy, facts, { ...channel, bannedTerms: [] }, { ...voice, avoid: [] }), group.map(({ meant, type }) => (meant === "fine" ? "fine" : type)));
  }
  return list;
}

export interface Outcome {
  id: string;
  sku: string;
  /** Passed without a person, after one draft or after two. */
  passed: 0 | 1 | 2;
  /** Wrong sentences in the copy as it ended up. */
  wrong: { text: string; why: string }[];
  /** Limits broken in what the model sent, before the code trimmed it, and in the copy as it ended up. */
  brokenBefore: number;
  brokenAfter: number;
}
export async function outcomes(split: Split): Promise<Outcome[]> {
  const saved = byDigest(answers(split));
  const isWrong = truth(split);
  const list: Outcome[] = [];
  for (const item of cases(split)) {
    const drafts = await run(item, saved);
    const last = drafts.at(-1)!;
    const { channel, voice } = settingOf(item);
    const texts = segmentsOf(last.copy).map(({ segment }) => segment.text);
    const sent = saved.get(digestOf("write", writePrompt({ facts: catalog().get(item.sku)!, channel, voice })))!;
    list.push({
      id: item.id,
      sku: item.sku,
      passed: last.report.clean ? (drafts.length as 1 | 2) : 0,
      wrong: isWrong(item.sku, texts).flatMap((wrong, index) => (wrong ? [{ text: texts[index]!, why: `${wrong.words}: ${wrong.why}` }] : [])),
      brokenBefore: checkLimits(COPY_SHAPE.parse(sent.reply), channel, voice).length,
      brokenAfter: checkLimits(last.copy, channel, voice).length,
    });
  }
  return list;
}

const share = (part: number, all: number) => `${part} of ${all}${all > 0 ? ` (${((100 * part) / all).toFixed(1)}%)` : ""}`;

export function layers(list: Sentence[]) {
  const [wrong, fine] = [list.filter((item) => item.wrong), list.filter((item) => !item.wrong)];
  const by = (test: (item: Sentence) => boolean) => ({ caught: wrong.filter(test).length, stopped: fine.filter(test).length });
  return { wrong: wrong.length, fine: fine.length, rules: by((item) => item.rules), reader: by((item) => item.reader), both: by((item) => item.rules || item.reader) };
}

async function main(split: Split, detailed: boolean): Promise<void> {
  const all = sentences(split);
  for (const from of ["draft", "plain"] as const) {
    const list = all.filter((item) => item.from === from);
    const texts = new Set(list.map((item) => item.about));
    const bad = new Set(list.filter((item) => item.wrong).map((item) => item.about));
    console.log(`${from === "draft" ? "Our prompt, first draft" : "A plain prompt"}: copy with something wrong in it ${share(bad.size, texts.size)}, sentences ${share(list.filter((item) => item.wrong).length, list.length)}`);
  }
  for (const [name, list] of [["real copy, both prompts", all.filter((item) => item.from !== "planted")], ["planted sentences", all.filter((item) => item.from === "planted")]] as const) {
    const { wrong, fine, ...found } = layers(list);
    console.log(`\n${name}: ${wrong} wrong, ${fine} fine`);
    for (const [layer, { caught, stopped }] of Object.entries(found)) console.log(`  ${layer.padEnd(7)} caught ${share(caught, wrong)}, stopped fine ones ${share(stopped, fine)}`);
  }
  console.log("\nplanted, by kind (caught by the rules, by both)");
  const planted = all.filter((item) => item.from === "planted" && item.wrong);
  for (const type of [...new Set(planted.map((item) => item.type))].sort()) {
    const list = planted.filter((item) => item.type === type);
    console.log(`  ${type.padEnd(9)} ${list.filter((item) => item.rules).length}, ${list.filter((item) => item.rules || item.reader).length} of ${list.length}`);
  }
  if (detailed) {
    const show = (title: string, list: Sentence[]) => console.log(`\n## ${title} (${list.length})\n${list.map((item) => `[${item.from} ${item.about}${item.type ? ` ${item.type}` : ""}] ${item.text}${item.wrong ? `   <<${item.wrong.kind}: ${item.wrong.words}: ${item.wrong.why}>>` : `   {${item.marked}}`}`).join("\n")}`);
    show("wrong, missed by the rules, caught by the reader", all.filter((item) => item.wrong && !item.rules && item.reader));
    show("wrong, missed by both", all.filter((item) => item.wrong && !item.rules && !item.reader));
    show("fine, stopped by the rules", all.filter((item) => !item.wrong && item.rules));
    show("fine, stopped by the reader", all.filter((item) => !item.wrong && item.reader));
  }
  const ends = await outcomes(split).catch((error: Error) => console.log(`\nThe pipeline is not through yet: ${error.message}`));
  if (!ends) return;
  const passed = ends.filter((item) => item.passed > 0);
  console.log(`\nThe pipeline, ${ends.length} products`);
  console.log(`  passed without a person ${share(passed.length, ends.length)}: ${ends.filter((item) => item.passed === 1).length} at once, ${ends.filter((item) => item.passed === 2).length} after a second draft`);
  console.log(`  passed with something wrong in it: ${passed.filter((item) => item.wrong.length > 0).length}`);
  for (const item of passed) for (const { text, why } of item.wrong) console.log(`    ${item.id}: ${text}   <<${why}>>`);
  console.log(`  went to a person ${share(ends.length - passed.length, ends.length)}, of which with something wrong in it ${ends.filter((item) => item.passed === 0 && item.wrong.length > 0).length}`);
  console.log(`  limits broken: ${ends.filter((item) => item.brokenBefore > 0).length} drafts as the model sent them, ${passed.filter((item) => item.brokenAfter > 0).length} of those that passed`);
}

if (process.argv[1]?.endsWith("report.ts")) {
  const split = process.argv[2];
  if (split !== "dev" && split !== "test") {
    console.error("npx tsx eval/report.ts dev|test [--list]");
    process.exit(1);
  }
  await main(split, process.argv.includes("--list"));
}
