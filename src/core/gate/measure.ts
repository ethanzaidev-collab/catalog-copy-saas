/** Reads quantities out of text and compares them across units. All arithmetic about products happens here. */

export type Dimension =
  | "length"
  | "mass"
  | "volume"
  | "time"
  | "power"
  | "voltage"
  | "charge"
  | "light"
  | "celsius"
  | "fahrenheit"
  | "kelvin"
  | "percent"
  | "fabric-weight"
  | "count";

export interface Quantity {
  start: number;
  end: number;
  value: number;
  /** Decimal places as written, so "22 fl oz" is judged as a rounded figure and "21.98 fl oz" is not. */
  decimals: number;
  unit: string;
  dimension: Dimension;
  /** Multiplier to the dimension's base unit. */
  factor: number;
}

const UNITS: [Dimension, number, string[]][] = [
  ["length", 1, ["mm", "millimeter", "millimeters", "millimetre", "millimetres"]],
  ["length", 10, ["cm", "centimeter", "centimeters", "centimetre", "centimetres"]],
  ["length", 1000, ["m", "meter", "meters", "metre", "metres"]],
  ["length", 25.4, ["in", "inch", "inches", '"', "″"]],
  ["length", 304.8, ["ft", "foot", "feet", "′"]],
  ["mass", 0.001, ["mg", "milligram", "milligrams"]],
  ["mass", 1, ["g", "gram", "grams"]],
  ["mass", 1000, ["kg", "kilo", "kilos", "kilogram", "kilograms"]],
  ["mass", 28.349523125, ["oz", "ounce", "ounces"]],
  ["mass", 453.59237, ["lb", "lbs", "pound", "pounds"]],
  ["volume", 1, ["ml", "milliliter", "milliliters", "millilitre", "millilitres"]],
  ["volume", 10, ["cl", "centiliter", "centiliters", "centilitre", "centilitres"]],
  ["volume", 1000, ["l", "liter", "liters", "litre", "litres"]],
  ["volume", 29.5735295625, ["fl oz", "fluid ounce", "fluid ounces"]],
  ["time", 1, ["s", "sec", "secs", "second", "seconds"]],
  ["time", 60, ["min", "mins", "minute", "minutes"]],
  ["time", 3600, ["h", "hr", "hrs", "hour", "hours"]],
  ["time", 86400, ["day", "days"]],
  ["time", 604800, ["week", "weeks"]],
  ["time", 2629800, ["month", "months"]],
  ["time", 31557600, ["year", "years", "yr", "yrs"]],
  ["power", 1, ["w", "watt", "watts"]],
  ["power", 1000, ["kw", "kilowatt", "kilowatts"]],
  ["voltage", 1, ["v", "volt", "volts"]],
  ["charge", 1, ["mah"]],
  ["light", 1, ["lm", "lumen", "lumens"]],
  ["celsius", 1, ["°c", "℃"]],
  ["fahrenheit", 1, ["°f", "℉"]],
  ["kelvin", 1, ["k", "kelvin"]],
  ["percent", 1, ["%", "percent", "per cent"]],
  ["fabric-weight", 1, ["gsm", "g/m²", "g/m2", "grams per square meter", "grams per square metre", "g per square meter"]],
];

const UNIT = new Map<string, { dimension: Dimension; factor: number }>();
for (const [dimension, factor, names] of UNITS) for (const name of names) UNIT.set(name, { dimension, factor });

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** "7 in tall" is seven inches. "Tumbler 650 in sage" and "3 in 1" are not. */
const NOT_INCHES = String.raw`(?!\s+(?!(?:wide|tall|high|long|deep|thick|across|width|height|length|depth|diameter|thickness|x|by|and|or|with|from|of|on|in\s+(?:diameter|height|width|length|depth|total)|\p{L}+\s+(?:length|height|width|diameter|depth))(?![\p{L}]))[\p{L}\p{N}])`;
const UNIT_PATTERN = [...UNIT.keys()]
  .sort((a, b) => b.length - a.length)
  .map((name) => escape(name) + (/[a-z]$/.test(name) ? "(?![\\p{L}\\p{N}])" : "") + (name === "in" ? NOT_INCHES : ""))
  .join("|");

const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?`;
/** A long dash with spaces around it separates: "Pillowcase 140 – 100% linen" is no range. */
const JOINER = String.raw`(?:\s*(?:x|×|by|-|to|/)\s*|[–—])`;
/** One number, or a run such as "30 x 20 x 10" or "6-8", and the unit the run shares. */
const RUN = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,])(${NUMBER})((?:(?:\s?(?:${UNIT_PATTERN}))?${JOINER}(?:${NUMBER}))*)(?:[\s-]?(${UNIT_PATTERN}))?(?![\p{L}\p{N}])`,
  "giu",
);
const INNER = new RegExp(String.raw`(${NUMBER})(?:\s?(${UNIT_PATTERN}))?`, "giu");

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  fifty: 50,
  hundred: 100,
  thousand: 1000,
  half: 0.5,
  pair: 2,
};
const NUMBER_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(${Object.keys(NUMBER_WORDS).join("|")})(?:[\s-](${UNIT_PATTERN}))?(?![\p{L}\p{N}])`,
  "giu",
);

/** "Ages 3+", "aged 18 months": an age without a unit is in years. */
const AGE = /(?<![\p{L}\p{N}])(?:ages?|aged)\s+(\d{1,2})(?=\s*(?:\+|and (?:up|over|older|above)|or (?:up|over|older)|[.,;!?)]|$))/giu;

/** "half a liter", "three quarters of a meter" */
const FRACTION = new RegExp(String.raw`(?<![\p{L}\p{N}])(half|a quarter|three[ -]quarters)(?: of)? an? (${UNIT_PATTERN})(?![\p{L}\p{N}])`, "giu");
const FRACTIONS: Record<string, number> = { half: 0.5, "a quarter": 0.25, "three quarters": 0.75 };

function parseNumber(text: string): { value: number; decimals: number } {
  const plain = /^\d{1,3}(?:,\d{3})+/.test(text) ? text.replaceAll(",", "") : text.replace(",", ".");
  return { value: Number(plain), decimals: plain.includes(".") ? plain.length - plain.indexOf(".") - 1 : 0 };
}

function quantity(start: number, end: number, parsed: { value: number; decimals: number }, unit: string | undefined): Quantity {
  const known = unit ? UNIT.get(unit.toLowerCase()) : undefined;
  return {
    start,
    end,
    ...parsed,
    unit: known ? unit!.toLowerCase() : "",
    dimension: known?.dimension ?? "count",
    factor: known?.factor ?? 1,
  };
}

/** Every quantity in the text, in order. "30 x 20 cm" gives two lengths, both in centimetres. */
export function quantities(text: string): Quantity[] {
  const found: Quantity[] = [];
  const ages = [...text.matchAll(AGE)].map((match) => match.index + match[0].length - match[1]!.length);
  for (const match of text.matchAll(RUN)) {
    const shared = match[3];
    const body = match[0];
    const inner = [...body.matchAll(INNER)];
    inner.forEach((part, index) => {
      const start = match.index + part.index;
      const last = index === inner.length - 1;
      const unit = part[2] ?? shared ?? (ages.includes(start) ? "years" : undefined);
      const end = last ? match.index + body.length : start + part[0].length;
      found.push(quantity(start, end, parseNumber(part[1]!), unit));
    });
  }
  for (const match of text.matchAll(FRACTION)) {
    found.push(quantity(match.index, match.index + match[0].length, { value: FRACTIONS[match[1]!.toLowerCase().replace("-", " ")]!, decimals: 2 }, match[2]));
  }
  for (const match of text.matchAll(NUMBER_WORD)) {
    const start = match.index;
    if (found.some((other) => start < other.end && start + match[0].length > other.start)) continue;
    found.push(quantity(start, start + match[0].length, { value: NUMBER_WORDS[match[1]!.toLowerCase()]!, decimals: 0 }, match[2]));
  }
  return found.sort((a, b) => a.start - b.start);
}

/**
 * Is the claimed figure the same as the one in the data?
 * Same unit: it must be the same number. Another unit: the converted figure, rounded the way the claim is
 * written, must match, and the rounding may not move it by more than 3%.
 */
export function sameQuantity(claim: Quantity, source: Quantity): boolean {
  if (claim.dimension !== source.dimension) return false;
  if (claim.factor === source.factor) return claim.value === source.value;
  const converted = (source.value * source.factor) / claim.factor;
  if (converted === 0) return claim.value === 0;
  // "about 650 ml" for 22 fl oz: a figure that ends in zeros is rounded to tens or hundreds.
  const step = claim.decimals === 0 && claim.value >= 100 ? 10 ** /0*$/.exec(String(claim.value))![0].length : 1;
  const rounded = step > 1 ? Math.round(converted / step) * step : Number(converted.toFixed(claim.decimals));
  return rounded === claim.value && Math.abs(claim.value - converted) / converted <= 0.03;
}
