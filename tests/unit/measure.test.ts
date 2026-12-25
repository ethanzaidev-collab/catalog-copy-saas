import { describe, expect, test } from "vitest";
import { quantities, sameQuantity } from "@/core/gate/measure";

const read = (text: string) => quantities(text).map((q) => `${q.value}${q.unit ? ` ${q.unit}` : ""}`);

describe("reading quantities", () => {
  test.each([
    ["30 x 20 x 10 cm", ["30 cm", "20 cm", "10 cm"]],
    ["30cm × 20cm", ["30 cm", "20 cm"]],
    ["1,200 ml", ["1200 ml"]],
    ["1,5 l", ["1.5 l"]],
    ['24" wide', ['24 "']],
    ["6-8 hours", ["6 hours", "8 hours"]],
    ["3 to 5 years", ["3 years", "5 years"]],
    ["2700K, 806 lm, 9 W", ["2700 k", "806 lm", "9 w"]],
    ["two pieces and a dozen eggs", ["2", "12"]],
    ["model X200 with IPX7 and USB-C", []],
    ["100% cotton, 180 gsm", ["100 %", "180 gsm"]],
    ["16 fl oz", ["16 fl oz"]],
    ["5000mAh", ["5000 mah"]],
  ])("%s", (text, expected) => {
    expect(read(text)).toEqual(expected);
  });
});

describe("comparing quantities", () => {
  const same = (claim: string, source: string) => sameQuantity(quantities(claim)[0]!, quantities(source)[0]!);
  test.each([
    ["22 fl oz", "650 ml", true],
    ["0.65 l", "650 ml", true],
    ["650 ml", "0.65 l", true],
    ["9.4 in", "24 cm", true],
    ["2 l", "1.5 l", false],
    ["2 l", "1500 ml", false],
    ["651 ml", "650 ml", false],
    ["650 g", "650 ml", false],
    ["5 in", "12 cm", false],
    ["1 kg", "1000 g", true],
  ])("%s against %s", (claim, source, expected) => {
    expect(same(claim, source)).toBe(expected);
  });
});
