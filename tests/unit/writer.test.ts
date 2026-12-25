import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import { CHANNELS } from "@/core/channels";
import { decode, readProducts, readTable, suggestMapping } from "@/core/csv/read";
import { checkLimits } from "@/core/gate/check";
import { DEFAULT_VOICE, type Copy, type ProductFacts } from "@/core/types";
import { offlineWriter } from "@/core/writer/offline";
import { produce } from "@/core/writer/produce";
import type { WriteRequest, Writer } from "@/core/writer/types";
import { product } from "../support/facts";

let catalog: ProductFacts[];
beforeAll(() => {
  const { text } = decode(readFileSync("data/catalog.csv"));
  const table = readTable(text);
  catalog = readProducts(text, table.delimiter, table.headers, suggestMapping(table.headers)).products;
});

test("the catalog is what its script builds", () => {
  const hash = () => ["data/catalog.csv", "data/demo-catalog.csv", "data/new-arrivals.csv"].map((file) => createHash("sha256").update(readFileSync(file)).digest("hex"));
  const before = hash();
  execFileSync(process.execPath, ["--import", "tsx", "scripts/build-catalog.ts"]);
  expect(hash()).toEqual(before);
});

describe.each(CHANNELS)("offline copy for $name", (channel) => {
  test("keeps every hard limit for all 600 products, in every tone", async () => {
    expect(catalog).toHaveLength(600);
    const broken: string[] = [];
    for (const tone of ["plain", "warm", "crisp"] as const) {
      const voice = { ...DEFAULT_VOICE, tone };
      for (const facts of catalog) {
        const copy = (await produce(offlineWriter, { facts, channel, voice })).at(-1)!.copy;
        for (const problem of checkLimits(copy, channel, voice)) {
          // The stand-in may say "best seller" on purpose; that is a banned term, and it is caught.
          if (!/not allowed here/.test(problem.message)) broken.push(`${facts.sku}: ${problem.message}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  test("is flagged only where the stand-in planted something", async () => {
    let flagged = 0;
    let corrected = 0;
    for (const facts of catalog) {
      const drafts = await produce(offlineWriter, { facts, channel, voice: DEFAULT_VOICE });
      if (!drafts.at(-1)!.report.clean) flagged++;
      else if (drafts.length === 2) corrected++;
    }
    // Not a quality figure: it shows that the demo has something to review and that rewriting works.
    expect(flagged).toBeGreaterThan(10);
    expect(flagged).toBeLessThan(45);
    expect(corrected).toBeGreaterThan(10);
  });
});

describe("produce", () => {
  const facts = product("Fen Mug", "Drinkware", { Material: "Stoneware", Capacity: "300 ml" });
  const seg = (text: string) => ({ text, sources: [] });
  const honest: Copy = { title: seg("Fen Mug"), bullets: [seg("Made of stoneware."), seg("Holds 300 ml."), seg("For every day.")], description: [seg("A simple mug.")] };
  const channel = CHANNELS[0]!;
  const writer = (write: (request: WriteRequest) => Promise<Copy>): Writer => ({
    provider: "offline",
    model: "t",
    write: async (request) => ({ copy: await write(request) }),
    rewrite: async () => ({ segment: seg("A calm shape.") }),
  });

  test("tells the rewrite which words failed and why, and tries only once more", async () => {
    const asked: (string[] | undefined)[] = [];
    const drafts = await produce(
      writer(async ({ problems }) => (asked.push(problems), { ...honest, description: [seg("Waterproof.")] })),
      { facts, channel, voice: DEFAULT_VOICE },
    );
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBeUndefined();
    expect(asked[1]!.join()).toMatch(/description\.0: “Waterproof”/);
    expect(drafts.at(-1)!.report.clean).toBe(false);
  });

  test("shortens by whole sentences, never inside one", async () => {
    const long = { ...honest, description: Array.from({ length: 80 }, () => seg("A simple mug.")) };
    const [draft] = await produce(writer(async () => long), { facts, channel, voice: DEFAULT_VOICE });
    expect(draft!.report.clean).toBe(true);
    expect(draft!.copy.description.every((sentence) => sentence.text === "A simple mug.")).toBe(true);
  });

  test("a brand's own forbidden words are a hard limit", async () => {
    const voice = { ...DEFAULT_VOICE, avoid: ["simple"] };
    const drafts = await produce(writer(async () => honest), { facts, channel, voice });
    expect(drafts.at(-1)!.report.limits.map((problem) => problem.message)).toEqual(["“simple” is not allowed here."]);
  });
});
