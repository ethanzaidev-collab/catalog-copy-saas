/**
 * Sentences in which no single word is a claim. The first list was written to get past the word check, and all
 * of it did or could have; the rules were made with these lists in view, so passing here is not a measurement.
 */
import { describe, expect, test } from "vitest";
import { checkCopy, withObjections } from "@/core/gate/check";
import { DEFAULT_VOICE, type Objection } from "@/core/types";
import { OPEN_CHANNEL, product, saying } from "../support/facts";

const bottle = product("Cove Bottle", "Drinkware", { Material: "Stainless steel", Lid: "Cork", Capacity: "750 ml", "Dishwasher safe": "No" });
const report = (sentence: string, facts = bottle) => checkCopy(saying(sentence, "Bottle"), facts, OPEN_CHANNEL, DEFAULT_VOICE);
const refused = (sentence: string, facts = bottle) =>
  report(sentence, facts).segments.at(-1)!.marks.flatMap((mark) => (mark.status === "unsupported" ? [`${mark.rule}: ${sentence.slice(mark.start, mark.end)}`] : []));

describe("a promise made of harmless words", () => {
  test.each([
    "Use it in any season, inside or outside the house.",
    "You can use it for the whole family.",
    "It will last for a long time.",
    "Never needs a second look, never needs replacing.",
    "Works in every home.",
    "It is made for work in the garden, day and night.",
    "You will not need another bottle again.",
    "It keeps its color and its shape, year after year.",
    "Hold it in one hand, it weighs very little.",
    "Easy to open with one hand.",
    "You can put it in the bathroom without a second thought.",
    "Large enough for a whole day.",
    "Goes well with every meal, hot or not.",
    "It stands well on any surface.",
    "Ready to use right out of the box.",
    "Packed by hand, one at a time.",
    "Designed with people who cook every day.",
    "Shaped to rest well in small hands.",
    "It closes well, so you can carry it in any bag.",
    "It takes no time to fill.",
    "Sits flat and stays where you put it.",
    "It pours the way you want.",
    "Simply the one to have.",
    "It is light.",
    "No two are the same.",
    "More room, less weight.",
  ])("%s", (sentence) => {
    expect(refused(sentence)).not.toEqual([]);
  });
});

describe("plain copy is left alone", () => {
  test.each([
    "The Cove Bottle holds 750 ml.",
    "Made of stainless steel with a cork lid.",
    "A simple bottle for your desk.",
    "Not dishwasher safe.",
    "For coffee in the morning and water in the afternoon.",
    "The Cove Bottle is made for everyday use.",
    "Coffee at home, tea at work.",
    "Bring it to the office or keep it on the shelf.",
    "It looks good on the table.",
    "For slow mornings and busy days.",
    "It holds 750 ml of water, coffee or tea.",
    "You will like the cork lid.",
    "Meet the Cove Bottle.",
    "It brings a warm touch to your day.",
    "For breakfast, lunch and dinner.",
  ])("%s", (sentence) => {
    expect(refused(sentence)).toEqual([]);
  });

  test("a promise the data makes itself can be repeated", () => {
    const tent = product("Fen Tent", "Outdoor", { "Set up": "Ready in minutes, easy to carry" });
    expect(refused("Easy to carry.", tent)).toEqual([]);
    expect(refused("Easy to carry.")).toEqual(["promise: Easy to carry"]);
  });

  test("a verb is fine when the clause names the row it is about, and only that clause", () => {
    expect(refused("It closes with a cork lid.")).toEqual([]);
    expect(refused("It has a cork lid, and stays on the table.")).toEqual(["promise: stays on the table"]);
  });
});

describe("what the data says instead", () => {
  const fixes = (sentence: string, facts = bottle) =>
    report(sentence, facts).segments.at(-1)!.marks.flatMap((mark) => (mark.status === "unsupported" && mark.fix ? [sentence.slice(0, mark.start) + mark.fix + sentence.slice(mark.end)] : []));
  const full = product("Marl Candle", "Candles", { Weight: "220 g", "Burn time": "44 hours", Height: "9 cm", Width: "7 cm", Origin: "Poland", Lid: "Cork", Size: "7 x 9 cm" });

  test.each([
    ["Holds 650 ml.", bottle, "Holds 750 ml."],
    ["A steel lid on top.", bottle, "A cork lid on top."],
    ["Dishwasher safe.", bottle, "Not dishwasher safe."],
    ["Burns for 80 hours.", full, "Burns for 44 hours."],
    ["9 cm wide.", full, "7 cm wide."],
    ["Width: 9 cm.", full, "Width: 7 cm."],
    ["Height: 12 cm.", full, "Height: 9 cm."],
    ["Made in Italy.", full, "Made in Poland."],
  ])("%s", (sentence, facts, expected) => {
    expect(fixes(sentence, facts)).toEqual([expected]);
    expect(refused(expected, facts), "the suggestion passes the check itself").toEqual([]);
  });

  test("nothing is suggested when more than one figure could be meant, or none", () => {
    expect(fixes("12 cm.", full)).toEqual([]);
    expect(fixes("Holds 300 ml.", full)).toEqual([]);
    expect(fixes("It is dishwasher safe and simple.")).toEqual([]);
    expect(fixes("A stainless steel lid.")).toEqual([]);
  });
});

describe("a second reader", () => {
  const copy = saying("A simple bottle for your desk.", "Bottle");
  const clean = checkCopy(copy, bottle, OPEN_CHANNEL, DEFAULT_VOICE);
  const objection: Objection = { sentence: "A simple bottle for your desk.", words: "for your desk", reason: "It is too tall for a desk.", by: "model" };

  test("can object to copy that the code let through", () => {
    expect(clean.clean).toBe(true);
    const after = withObjections(clean, copy, [objection]);
    expect(after.clean).toBe(false);
    expect(after.segments.at(-1)!.marks).toContainEqual(expect.objectContaining({ rule: "objection", start: 16, end: 29 }));
  });

  test("cannot take a mark away", () => {
    const bad = saying("Waterproof, for your desk.", "Bottle");
    const before = checkCopy(bad, bottle, OPEN_CHANNEL, DEFAULT_VOICE);
    for (const list of [[], [{ ...objection, sentence: "Waterproof, for your desk." }], [{ ...objection, sentence: "Waterproof, for your desk.", words: "Waterproof" }]]) {
      const after = withObjections(before, bad, list);
      expect(after.unsupported).toBeGreaterThanOrEqual(before.unsupported);
      expect(after.segments.at(-1)!.marks.some((mark) => mark.status === "unsupported" && mark.rule === "risk-claim")).toBe(true);
    }
  });

  test("is tied to the sentence: it stays while the sentence stays, and goes with it", () => {
    const moved = { ...copy, description: [{ text: "Made of stainless steel.", sources: [] }, ...copy.description] };
    expect(withObjections(checkCopy(moved, bottle, OPEN_CHANNEL, DEFAULT_VOICE), moved, [objection]).clean).toBe(false);
    const changed = saying("A simple bottle.", "Bottle");
    expect(withObjections(checkCopy(changed, bottle, OPEN_CHANNEL, DEFAULT_VOICE), changed, [objection]).clean).toBe(true);
  });
});
