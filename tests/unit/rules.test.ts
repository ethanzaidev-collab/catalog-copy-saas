/** Rule sets, shop copy, readiness, sampling, origin, the feed and the second reader: the plain functions behind M2. */
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { CHANNELS } from "@/core/channels";
import { plainText, readCurrentCopy } from "@/core/csv/current";
import { feedProblem, googleFeed } from "@/core/csv/feed";
import { compare } from "@/core/diff";
import { sentences } from "@/core/gate/text";
import { aiWritten } from "@/core/origin";
import { readiness } from "@/core/readiness";
import { applied, defaultRules, ruleSet } from "@/core/ruleset";
import { upperBound } from "@/core/sampling";
import { DEFAULT_VOICE, withPart, type Copy } from "@/core/types";
import { offlineWriter } from "@/core/writer/offline";
import { produce, produceRewrite, secondReading } from "@/core/writer/produce";
import type { FoundWrong, SecondReader } from "@/core/writer/types";
import { product } from "../support/facts";

const seg = (text: string) => ({ text, sources: [] as string[] });
const market = CHANNELS.find((channel) => channel.id === "marketplace")!;

describe("rule sets", () => {
  const base = defaultRules(market);
  const problem = (change: object) => ruleSet.safeParse({ ...base, ...change }).error?.issues[0]?.message;

  test("the channel's own limits are a valid set, for every channel", () => {
    for (const channel of CHANNELS) expect(ruleSet.safeParse(defaultRules(channel)).success, channel.id).toBe(true);
  });

  test.each([
    ["a longer title", { title: { max: 61 } }, /allows at most 60 characters in a title/],
    ["more bullets", { bullets: { min: 3, max: 6, maxLength: 80 } }, /allows at most 5 bullets/],
    ["longer bullets", { bullets: { min: 3, max: 5, maxLength: 81 } }, /allows at most 80/],
    ["fewer bullets than asked for", { bullets: { min: 2, max: 5, maxLength: 80 } }, /asks for at least 3/],
    ["a longer description", { description: { max: 401 } }, /allows at most 400/],
    ["more at least than at most", { bullets: { min: 5, max: 4, maxLength: 80 } }, /smallest number of bullets/],
    ["an empty number field", { title: { max: Number.NaN } }, /whole numbers/],
    ["a channel that does not exist", { channel: "toString" }, /Choose a channel/],
  ])("%s is refused", (_, change, message) => {
    expect(problem(change)).toMatch(message);
  });

  test("a stored set that is looser than the channel is held to the channel", () => {
    const loose = { ...base, title: { max: 500 }, bullets: { min: 0, max: 50, maxLength: 900 }, description: { max: 9000 } };
    expect(applied(loose)!.channel).toEqual(market);
    expect(applied({ ...base, channel: "gone" })).toBeUndefined();
  });
});

describe("the copy a shop already has", () => {
  test("shop HTML becomes text, one part per sentence and bullet", () => {
    const copy = readCurrentCopy({
      title: "Fen Mug &amp; Saucer",
      bullets: ["<ul><li>Holds 300 ml</li><li>Cork lid</li></ul>", "• One | Two"],
      description: "<p>Holds approx. 300 ml. Made of&nbsp;stoneware!</p><p>For every day<br>and for guests.</p><script>alert(1)</script>",
    })!;
    expect(copy.title.text).toBe("Fen Mug & Saucer");
    expect(copy.bullets.map((bullet) => bullet.text)).toEqual(["Holds 300 ml", "Cork lid", "One", "Two"]);
    expect(copy.description.map((part) => part.text)).toEqual(["Holds approx. 300 ml.", "Made of stoneware!", "For every day", "and for guests."]);
  });

  test("no copy is no copy, and too much copy is joined, not dropped", () => {
    expect(readCurrentCopy({ title: " ", bullets: ["", "<p></p>"], description: "" })).toBeNull();
    const long = readCurrentCopy({ title: "x", bullets: [Array.from({ length: 30 }, (_, i) => `b${i}`).join("\n")], description: "" })!;
    expect(long.bullets).toHaveLength(20);
    expect(long.bullets.at(-1)!.text).toContain("b29");
  });

  test("odd entities do not break the import", () => {
    expect(plainText("&#0;&#999999;&#x41;&nope;&lt;b&gt;")).toBe("\u{f423f}A&nope;<b>");
  });

  test("splitting into sentences keeps every word", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("Holds", "300", "ml.", "approx.", "no.", "A", "b!", "e.g.", "Yes?", "\n"), { maxLength: 30 }), (parts) => {
        const text = parts.join(" ");
        expect(sentences(text).join(" ").split(/\s+/).filter(Boolean)).toEqual(text.split(/\s+/).filter(Boolean));
      }),
    );
  });
});

test("readiness counts what is there and names what is not", () => {
  const full = product("Fen Mug", "Drinkware", { Material: "Stoneware", Capacity: "300 ml", Color: "Sand" });
  expect(readiness(full, market)).toEqual({ met: 4, total: 4, missing: [] });
  const thin = product("Fen Mug", "Drinkware", { Capacity: "300 ml", "Dishwasher safe": "No" });
  expect(readiness(thin, market)).toEqual({ met: 2, total: 4, missing: ["Material", "3 details to write about, has 1"] });
  expect(readiness(product("Thing", "", {}), market).missing).toEqual(["Category", "3 details to write about, has 0"]);
});

describe("comparing two versions", () => {
  test("marks what was taken out and what was added", () => {
    expect(compare("Holds 300 ml.", "Holds 250 ml.")).toEqual([
      { text: "Holds ", kind: "same" },
      { text: "300", kind: "removed" },
      { text: "250", kind: "added" },
      { text: " ml.", kind: "same" },
    ]);
  });
  test("both texts can be read back out of it", () => {
    const words = fc.array(fc.constantFrom("a", "b", "c", " ", "\n"), { maxLength: 20 }).map((list) => list.join(""));
    fc.assert(
      fc.property(words, words, (before, after) => {
        const pieces = compare(before, after);
        const read = (skip: string) => pieces.filter((piece) => piece.kind !== skip).map((piece) => piece.text).join("");
        expect(read("added")).toBe(before);
        expect(read("removed")).toBe(after);
      }),
    );
  });
});

test("the plausible share after a spot check is the Clopper-Pearson bound", () => {
  // Checked against 1 - 0.05^(1/n) for no misses, and against scipy's beta.ppf(0.95, k + 1, n - k) for the rest.
  for (const read of [1, 10, 20, 100]) expect(upperBound(0, read)).toBeCloseTo(1 - 0.05 ** (1 / read), 6);
  expect(upperBound(1, 20)).toBeCloseTo(0.2161, 3);
  expect(upperBound(2, 50)).toBeCloseTo(0.1206, 3);
  expect(upperBound(5, 5)).toBe(1);
  expect(upperBound(0, 0)).toBe(1);
});

describe("which parts count as written by AI", () => {
  const before: Copy = { title: seg("Old title"), bullets: [seg("Old bullet")], description: [seg("Old text.")] };
  const now: Copy = { title: seg("Old title"), bullets: [seg("New bullet")], description: [seg("New text.")] };
  test("what a model touched, unless it is word for word what the shop had", () => {
    expect(aiWritten(now, true, before)).toEqual({ title: false, bullets: true, description: true });
    expect(aiWritten(now, true, null)).toEqual({ title: true, bullets: true, description: true });
    expect(aiWritten(now, false, before)).toEqual({ title: false, bullets: false, description: false });
  });
});

describe("the Google product file", () => {
  const ai = { title: true, bullets: true, description: false };
  test("puts AI-written text into the structured columns, with its source", () => {
    const [head, line] = googleFeed([{ id: "M-1", title: 'Pan 12": red', description: "Plain\ttext\r\nhere", ai }]).split("\n");
    expect(head).toBe("id\ttitle\tstructured_title\tdescription\tstructured_description");
    expect(line!.split("\t")).toEqual(["M-1", "", 'trained_algorithmic_media:"Pan 12"": red"', "Plain text here", ""]);
  });
  test("whatever is in the text, a product stays one line of five cells", () => {
    const text = fc.string({ unit: fc.constantFrom("\t", "\n", "\r", '"', ":", "a", ",") });
    fc.assert(
      fc.property(text, text, fc.boolean(), (title, description, flag) => {
        const lines = googleFeed([{ id: "M-1", title, description, ai: { title: flag, bullets: flag, description: !flag } }]).split("\n");
        expect(lines).toHaveLength(3);
        expect(lines[1]!.split("\t")).toHaveLength(5);
      }),
    );
  });
  test("says what Google would refuse", () => {
    expect(feedProblem({ id: "x".repeat(51), title: "a", description: "b", ai })).toMatch(/longer than 50/);
    expect(feedProblem({ id: "x", title: "a".repeat(151), description: "b", ai })).toMatch(/longer than 150/);
    expect(feedProblem({ id: "x", title: "a", description: "b", ai })).toBeUndefined();
  });
});

test("a banned word inside another word is not that word", async () => {
  const facts = product("Tarn Mug", "Drinkware", { Material: "Stoneware", Capacity: "300 ml", Color: "Sand" });
  const [draft] = await produce(offlineWriter, { facts, channel: market, voice: DEFAULT_VOICE });
  expect(market.bannedTerms).toContain("new");
  expect(draft!.copy.bullets.map((bullet) => bullet.text)).toContain("Made of stoneware.");
  expect(draft!.report.limits).toEqual([]);
});

describe("writing one part again", () => {
  const facts = product("Tarn Mug", "Drinkware", { Material: "Stoneware", Capacity: "300 ml", Color: "Sand", Lid: "Cork" });
  const assignment = { facts, channel: market, voice: DEFAULT_VOICE };

  test("changes that part and nothing else", async () => {
    const [start] = await produce(offlineWriter, assignment);
    expect(start!.report.clean).toBe(true);
    for (const path of ["title", "bullets.1", "description.0"] as const) {
      const next = (await produceRewrite(offlineWriter, assignment, start!, path))!;
      expect(next.report.clean, path).toBe(true);
      expect(next.copy, path).not.toEqual(start!.copy);
      const own = path === "title" ? next.copy.title : path === "bullets.1" ? next.copy.bullets[1]! : next.copy.description[0]!;
      expect(withPart(start!.copy, path, own), path).toEqual(next.copy);
    }
  });

  test("gives up when there is no other wording, instead of saving the same again", async () => {
    const [start] = await produce(offlineWriter, assignment);
    const stuck = { ...offlineWriter, rewrite: async () => ({ segment: start!.copy.title }) };
    expect(await produceRewrite(stuck, assignment, start!, "title")).toBeUndefined();
  });

  test("an objection to another sentence is still there afterwards", async () => {
    const [start] = await produce(offlineWriter, assignment);
    const objection = { sentence: start!.copy.bullets[0]!.text, words: "", reason: "Not true.", by: "person" as const };
    const next = await produceRewrite(offlineWriter, assignment, { ...start!, report: { ...start!.report, objections: [objection] } }, "bullets.1");
    expect(next!.report.clean).toBe(false);
  });
});

describe("the second reader's answer is not trusted", () => {
  const facts = product("Fen Mug", "Drinkware", { Material: "Stoneware", Capacity: "300 ml", Color: "Sand" });
  const reader = (wrong: FoundWrong[]): SecondReader => ({ model: "t", read: async () => ({ wrong, tokens: { input: 10, output: 2 } }) });
  const copy: Copy = { title: seg("Fen Mug"), bullets: [seg("Made of stoneware.")], description: [seg("Holds 300 ml.")] };

  test("sentences that do not exist are dropped, words that are not there mean the whole sentence", async () => {
    const { objections: found } = await secondReading(reader([
      { sentence: 99, words: "", reason: "x" },
      { sentence: -1, words: "", reason: "x" },
      { sentence: 1, words: "made of gold", reason: "\u202e<b>No</b>\u0000 gold ".repeat(40) },
    ]), facts, copy);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ sentence: "Made of stoneware.", words: "" });
    expect([...found[0]!.reason].length).toBeLessThanOrEqual(200);
    expect(found[0]!.reason).not.toMatch(/[\u202e\u0000]/);
  });

  test("copy it objects to does not pass, and an answer without objections changes nothing", async () => {
    const assignment = { facts, channel: market, voice: DEFAULT_VOICE };
    const plain = await produce(offlineWriter, assignment);
    const quiet = await produce(offlineWriter, { ...assignment, reader: reader([]) });
    expect(quiet.map(({ copy, report }) => ({ copy, report }))).toEqual(plain);
    expect(quiet.map((draft) => draft.tokens)).toEqual(plain.map(() => ({ input: 10, output: 2 })));
    const strict = await produce(offlineWriter, { ...assignment, reader: reader([{ sentence: 0, words: "", reason: "No." }]) });
    expect(strict).toHaveLength(2);
    expect(strict.at(-1)!.report.clean).toBe(false);
  });
});
