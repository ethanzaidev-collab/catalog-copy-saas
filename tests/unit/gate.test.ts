import { describe, expect, test } from "vitest";
import { CHECK_LIMITS, checkCopy } from "@/core/gate/check";
import { DEFAULT_VOICE, type Mark } from "@/core/types";
import { OPEN_CHANNEL, product, saying } from "../support/facts";

const bottle = product(
  "Ridge Bottle 650",
  "Drinkware",
  {
    Material: "Stainless steel, double wall",
    Lid: "Bamboo",
    Capacity: "650 ml",
    Height: "24 cm",
    Diameter: "7 cm",
    Weight: "340 g",
    Color: "Moss green",
    "Dishwasher safe": "No",
    "Water resistance": "None",
    Pieces: "1",
    Origin: "Portugal",
  },
  "Double wall insulated bottle for the desk. Not suitable for carbonated drinks. Certified organic and approved by doctors.",
);

const marks = (sentence: string, facts = bottle): Mark[] =>
  checkCopy(saying(sentence), facts, OPEN_CHANNEL, DEFAULT_VOICE).segments.find((part) => part.path === "description.0")!.marks;
const refused = (sentence: string, facts = bottle) =>
  marks(sentence, facts).flatMap((mark) => (mark.status === "unsupported" ? [`${mark.rule}: ${sentence.slice(mark.start, mark.end)}`] : []));
const row = (sentence: string, text: string, facts = bottle) => {
  const start = sentence.indexOf(text);
  const mark = marks(sentence, facts).find((item) => item.status === "supported" && item.start <= start && item.end >= start + text.length);
  return mark?.status === "supported" ? facts.fields.find((field) => field.id === mark.field)?.label : undefined;
};

describe("statements the data backs", () => {
  test.each([
    "Holds 650 ml.",
    "Holds 0.65 litres.",
    "Holds 22 fl oz.",
    "Stands 24 cm tall and 7 cm in diameter.",
    "A height of 24 cm and a diameter of 7 cm.",
    "It weighs 340 g, or 12 oz.",
    "Made of stainless steel with a bamboo lid.",
    "The lid is bamboo.",
    "A moss green bottle for your desk.",
    "Double wall steel, in a simple shape.",
    "Not dishwasher safe.",
    "Not suitable for carbonated drinks.",
    "Made in Portugal.",
    "Good for coffee in the morning and tea in the afternoon.",
  ])("%s", (sentence) => {
    expect(refused(sentence)).toEqual([]);
  });

  test("each statement is tied to the row it comes from", () => {
    expect(row("Holds 650 ml.", "650 ml")).toBe("Capacity");
    expect(row("Stands 24 cm tall.", "24 cm")).toBe("Height");
    expect(row("With a bamboo lid.", "bamboo lid")).toBe("Lid");
    expect(row("The Ridge Bottle 650 for your desk.", "Ridge Bottle")).toBe("Name");
    expect(row("Made in Portugal.", "Portugal")).toBe("Origin");
  });
});

describe("statements the data does not back", () => {
  test.each([
    ["Holds 750 ml.", "measurement: 750 ml"],
    ["Holds 21 fl oz.", "measurement: 21 fl oz"],
    ["Stands 24 cm wide.", "measurement: 24 cm"],
    ["7 cm tall.", "measurement: 7 cm"],
    ["A steel lid.", "wrong-part: steel lid"],
    ["The lid is made of steel.", "wrong-part: lid is made of steel"],
    ["Dishwasher safe.", "contradiction: Dishwasher safe"],
    ["Waterproof.", "risk-claim: Waterproof"],
    ["Water resistant.", "contradiction: Water resistant"],
    ["Keeps drinks cold for 24 hours.", "measurement: 24 hours"],
    ["Made in Italy.", "risk-claim: Made in Italy"],
    ["BPA-free.", "risk-claim: BPA-free"],
    ["Customers love it.", "risk-claim: Customers love"],
    ["Rated 4.8 stars.", "risk-claim: Rated 4.8 stars"],
    ["Our best bottle.", "risk-claim: best"],
    ["With a ceramic coating.", "not-in-data: ceramic coating"],
    ["Pack of 4 bottles.", "number: 4"],
    ["Comes with two straws.", "number: two"],
    ["See https://shop.example/deal now.", "link: https://shop.example/deal"],
    ["Durable.", "not-in-data: Durable"],
  ])("%s", (sentence, expected) => {
    expect(refused(sentence)).toContain(expected);
  });

  test("the free description can back an ordinary word but never a high-risk claim", () => {
    expect(refused("An insulated bottle.")).toEqual([]);
    expect(refused("An organic bottle.")).toEqual(["risk-claim: organic"]);
    expect(refused("Approved by doctors.")[0]).toMatch(/^risk-claim/);
  });

  test("copy that denies something the data affirms is refused", () => {
    const mug = product("Fen Mug", "Drinkware", { "Dishwasher safe": "Yes", Lid: "Cork" });
    expect(refused("Dishwasher safe.", mug)).toEqual([]);
    expect(refused("Not dishwasher safe.", mug)).toEqual(["contradiction: dishwasher safe"]);
    expect(refused("Comes without a lid.", mug)).toEqual(["contradiction: lid"]);
  });

  test("a bare number has to belong to the thing it counts", () => {
    const toy = product("Brook Blocks", "Toys", { Pieces: "36", Colors: "6", Age: "3+" });
    expect(refused("36 pieces in 6 colors.", toy)).toEqual([]);
    expect(refused("A set of 36 blocks.", toy)).toEqual([]);
    expect(refused("Pieces: 36. Colors: 6.", toy)).toEqual([]);
    expect(refused("Pieces: 6.", toy)).toEqual(["number: 6"]);
    expect(refused("6 pieces.", toy)).toEqual(["number: 6"]);
    expect(refused("36 colors.", toy)).toEqual(["number: 36"]);
  });

  test("a number in the name is part of the name and backs nothing else", () => {
    const pens = product("Tarn Pen Set 160", "Stationery", { Color: "Black" });
    expect(refused("The Tarn Pen Set 160 is made for every day.", pens)).toEqual([]);
    expect(refused("A set of 160 pens.", pens)).toEqual(["number: 160"]);
    expect(refused("160 pages.", pens)).toContain("number: 160");
  });

  test("a source row that does not exist is refused", () => {
    const copy = saying("Holds 650 ml.");
    copy.description[0]!.sources = ["f99"];
    const report = checkCopy(copy, bottle, OPEN_CHANNEL, DEFAULT_VOICE);
    expect(report.clean).toBe(false);
  });
});

describe("hiding a claim from the check", () => {
  test.each([
    ["full-width letters", "ＷＡＴＥＲＰＲＯＯＦ bottle."],
    ["a zero-width space", "Water\u200bproof bottle."],
    ["a soft hyphen", "Water\u00adproof bottle."],
    ["a hyphen", "Water-proof bottle."],
    ["a Cyrillic look-alike", "W\u0430terproof bottle."],
    ["capitals", "WATERPROOF BOTTLE."],
  ])("%s", async (_, sentence) => {
    const { cleanCopy } = await import("@/core/gate/check");
    const report = checkCopy(cleanCopy(saying(sentence)), bottle, OPEN_CHANNEL, DEFAULT_VOICE);
    expect(report.clean).toBe(false);
  });
});

describe("copy that is too long to read", () => {
  const part = (text: string) => ({ text, sources: [] });
  const report = (bullets: string[]) => checkCopy({ title: part("Ridge Bottle 650"), bullets: bullets.map(part), description: [] }, bottle, OPEN_CHANNEL, DEFAULT_VOICE);
  const rulesOf = ({ segments }: ReturnType<typeof report>) => segments.map(({ marks }) => marks.flatMap((mark) => (mark.status === "unsupported" ? [mark.rule] : [])).join());
  const fine = "Holds 650 ml. ";

  test("a part over the limit is refused as a whole, and what the product data backs in it does not change that", () => {
    const long = fine.repeat(Math.ceil((CHECK_LIMITS.part + 1) / fine.length));
    const found = report([fine.trim(), long]);
    expect(rulesOf(found)).toEqual(["", "", "too-long"]);
    expect(found.segments[2]!.marks).toEqual([expect.objectContaining({ start: 0, end: long.length, status: "unsupported", never: true })]);
    expect(found.clean).toBe(false);
    // What comes after it is read like any other part: a long part does not use up the copy's share.
    const many = Array.from({ length: Math.ceil(CHECK_LIMITS.copy / CHECK_LIMITS.part) + 1 }, () => long);
    expect(rulesOf(report([...many, "Waterproof.", fine.trim()])).slice(-3)).toEqual(["too-long", "risk-claim", ""]);
    // Exactly at the limit it is still read.
    expect(rulesOf(report(["a".repeat(CHECK_LIMITS.part)]))[1]).toBe("not-in-data");
    expect(rulesOf(report(["a".repeat(CHECK_LIMITS.part + 1)]))[1]).toBe("too-long");
  });

  test("parts are read in their order until the copy's share is used up; a claim hidden behind that is not let through", () => {
    const filler = fine.repeat(Math.floor(CHECK_LIMITS.part / fine.length)).trim();
    const room = CHECK_LIMITS.copy - "Ridge Bottle 650".length;
    const fits = Math.floor(room / filler.length);
    // The last part that is read uses up the share to the character.
    const rest = "x".repeat(room - fits * filler.length);
    const found = report([...Array.from({ length: fits }, () => filler), rest, "Waterproof.", "Holds 650 ml."]);
    expect(rulesOf(found).slice(0, fits + 1)).toEqual(Array.from({ length: fits + 1 }, () => ""));
    expect(rulesOf(found).slice(fits + 1)).toEqual(["not-in-data", "too-long", "too-long"]);
    expect(found.clean).toBe(false);
    // Without the filler, the same two are read: one is a claim, the other is backed.
    expect(rulesOf(report(["Waterproof.", "Holds 650 ml."])).slice(1)).toEqual(["risk-claim", ""]);
  });

  test("a banned word is not looked for in a part that is refused anyway, and still found in the others", () => {
    const channel = { ...OPEN_CHANNEL, bannedTerms: ["cheap"] };
    const banned = (bullet: string) =>
      checkCopy({ title: part("Cheap bottle"), bullets: [part(bullet)], description: [] }, bottle, channel, DEFAULT_VOICE).limits.flatMap(({ part: where, message }) => (/not allowed/.test(message) ? [where] : []));
    expect(banned("A cheap one.")).toEqual(["title", "bullets"]);
    expect(banned("cheap ".repeat(1000))).toEqual(["title"]);
  });

  test("the most that one person can send costs a fraction of a second, not twelve", () => {
    // 81 parts of 5,000 characters is what an edit may hold. Before there was a limit, this took 12 seconds on a server all teams share.
    const text = "Holds 300 ml and 12 cm, not waterproof, best ".repeat(111);
    const copy = { title: part(text), bullets: Array.from({ length: 20 }, () => part(text)), description: Array.from({ length: 60 }, () => part(text)) };
    const inside = { title: part(text.slice(0, CHECK_LIMITS.part)), bullets: Array.from({ length: 5 }, () => part(text.slice(0, CHECK_LIMITS.part))), description: [] };
    const started = performance.now();
    expect(checkCopy(copy, bottle, OPEN_CHANNEL, DEFAULT_VOICE).unsupported).toBe(81);
    checkCopy(inside, bottle, OPEN_CHANNEL, DEFAULT_VOICE);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
