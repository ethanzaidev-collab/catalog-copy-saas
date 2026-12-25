/**
 * The blind run. A stand-in for the model API, a fresh session that has seen neither this code nor any label,
 * answers the prompts the app would send, word for word.
 *
 *   npx tsx eval/blind.ts next dev [--size 24]     writes the prompts nobody has answered yet to .data/blind/
 *   npx tsx eval/blind.ts save <answers.json> --model "<name>"   files the answers under the digest of their prompt
 *
 * "next" runs the real pipeline until it wants to ask something new. The first round is one draft per product,
 * then comes the second reader, then the second drafts of those that did not pass, and the reader again.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { answers, answersPath, byDigest, cases, NotAnswered, plainCopy, plainRequest, plantedGroups, plantedRequest, readRequest, run, schemaOf, sentencesOf, SHAPES, short, type Answer, type Kind, type Request, type Split } from "./lib";

const OUT = ".data/blind";

export async function pending(split: Split): Promise<Request[]> {
  const saved = byDigest(answers(split));
  const open: Request[] = [];
  for (const item of cases(split)) {
    try {
      await run(item, saved);
    } catch (error) {
      if (!(error instanceof NotAnswered)) throw error;
      open.push(error.request);
    }
    const plain = plainRequest(item);
    const copy = plainCopy(item, saved);
    const reading = copy && readRequest(item.id, item.sku, sentencesOf(copy));
    if (!copy) open.push(plain);
    else if (!saved.has(reading!.digest)) open.push(reading!);
  }
  for (const group of plantedGroups(split)) {
    const request = plantedRequest(group);
    if (!saved.has(request.digest)) open.push(request);
  }
  // In an order that says nothing about the category or the kind of product.
  return open.sort((a, b) => a.digest.localeCompare(b.digest));
}

export function blindText(kind: Kind, list: Request[]): string {
  const systems = [...new Set(list.map((request) => request.prompt.system))];
  return `You are standing in for a language model API in a blind test of an application. What you answer is graded, so the test is only worth something if you answer from this text alone.

RULES
- Use no tools except to read this file and to write your answers. Do not look at any other file, do not search, do not run code.
- There are ${list.length} separate API requests below. Treat each one as if it were the only one: imagine you received its system prompt as the system prompt and its user message as the whole conversation. Do not let one request influence another, and do not compare them.
- Write each answer yourself, one by one, the way you would answer a real request. Do not write a script that makes them.
- Every answer is one JSON object that follows this JSON Schema, which the API enforces:
${JSON.stringify(schemaOf(kind))}

${systems.map((system, index) => `===== SYSTEM PROMPT ${index + 1} =====\n${system}`).join("\n\n")}

===== ${list.length} REQUESTS =====
${list.map(({ prompt }, index) => `\n--- request ${index + 1}, system prompt ${systems.indexOf(prompt.system) + 1}, user message:\n${prompt.user}`).join("\n")}

===== HOW TO HAND IN =====
Write one JSON file: an array of ${list.length} elements in the order of the requests, each {"request": <number>, "answer": <the JSON object>}. Nothing else in the file.
`;
}

async function next(split: Split, size: number): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const open = await pending(split);
  if (open.length === 0) return console.log(`${split}: everything is answered`);
  for (const kind of ["write", "plain", "read"] as const) {
    const list = open.filter((request) => request.kind === kind);
    const parts = Math.ceil(list.length / size);
    for (let part = 0; part < parts; part++) {
      const batch = list.filter((_, index) => index % parts === part);
      const name = `${split}-${kind}-${short(batch.map((request) => request.digest)).slice(0, 6)}`;
      writeFileSync(`${OUT}/${name}.txt`, blindText(kind, batch));
      writeFileSync(`${OUT}/${name}.map.json`, JSON.stringify({ split, kind, requests: batch.map(({ digest, about }) => ({ digest, about })) }));
      console.log(`${OUT}/${name}.txt: ${batch.length} requests`);
    }
  }
}

function save(file: string, model: string): void {
  const { split, kind, requests } = JSON.parse(readFileSync(file.replace(/(?:\.answers)?\.json$/, ".map.json"), "utf8")) as { split: Split; kind: Kind; requests: { digest: string; about: string }[] };
  const given = JSON.parse(readFileSync(file, "utf8")) as { request: number; answer: unknown }[];
  const list = answers(split);
  const known = new Set(list.map((answer) => answer.digest));
  let added = 0;
  requests.forEach(({ digest, about }, index) => {
    const answer = given.find((item) => item.request === index + 1);
    if (!answer) return console.log(`request ${index + 1} has no answer`);
    const parsed = SHAPES[kind].safeParse(answer.answer);
    if (!parsed.success) return console.log(`request ${index + 1} does not have the shape the API enforces: ${parsed.error.issues[0]?.message}`);
    if (known.has(digest)) return console.log(`request ${index + 1} is answered already; the first answer stays`);
    list.push({ digest, kind, about, model, reply: answer.answer } satisfies Answer);
    added++;
  });
  mkdirSync(path.dirname(answersPath(split)), { recursive: true });
  writeFileSync(answersPath(split), `[\n${list.map((answer) => JSON.stringify(answer)).join(",\n")}\n]\n`);
  console.log(`${added} of ${requests.length} answers saved`);
}

if (process.argv[1]?.endsWith("blind.ts")) {
  const [command, target] = process.argv.slice(2);
  const option = (name: string) => process.argv[process.argv.indexOf(`--${name}`) + 1];
  if (command === "next" && (target === "dev" || target === "test" || target === "practice")) await next(target, process.argv.includes("--size") ? Number(option("size")) : 24);
  else if (command === "save" && target && existsSync(target) && process.argv.includes("--model")) save(target, option("model")!);
  else {
    console.error('npx tsx eval/blind.ts next dev|test|practice [--size 24]\nnpx tsx eval/blind.ts save <answers.json> --model "<name>"');
    process.exit(1);
  }
}
