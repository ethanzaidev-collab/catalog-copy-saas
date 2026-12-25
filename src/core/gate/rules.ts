/** Loads the rule files in /config once and turns them into something the check can use. */
import claimsFile from "../../../config/claims.json";
import vocabularyFile from "../../../config/vocabulary.json";
import { normalizeWord, slipped, stems } from "./text";

interface ClaimEntry {
  id: string;
  label: string;
  say: string[];
  backedBy?: string[];
  backedByValueOf?: string[];
}

export interface ClaimRule {
  id: string;
  label: string;
  say: RegExp;
  /** undefined: the same phrase must be in the data. Empty: nothing can back it. */
  backedBy: RegExp[] | undefined;
  /** The value of a row with one of these labels has to be named, e.g. "Made in Portugal". */
  backedByValueOf: string[] | undefined;
}

function compile(entry: ClaimEntry): ClaimRule {
  return {
    id: entry.id,
    label: entry.label,
    say: new RegExp(`(?<![\\p{L}\\p{N}])(?:${entry.say.join("|")})`, "giu"),
    backedBy: entry.backedBy?.map((pattern) => new RegExp(pattern, "iu")),
    backedByValueOf: entry.backedByValueOf,
  };
}

const GLOBAL = (claimsFile.global as ClaimEntry[]).map(compile);
const BY_CATEGORY = new Map(
  Object.entries(claimsFile.byCategory as Record<string, ClaimEntry[]>).map(([key, list]) => [key, list.map(compile)]),
);

const set = (text: string): Set<string> => new Set(text.split(/\s+/).filter(Boolean).map(normalizeWord));

export const FUNCTION_WORDS = set(vocabularyFile.function);
const NEUTRAL = new Set([
  ...FUNCTION_WORDS,
  ...set(vocabularyFile.verbs),
  ...set(vocabularyFile.judgement),
  ...set(vocabularyFile.life),
  ...set(vocabularyFile.listing),
]);
const NEUTRAL_BY_CATEGORY = new Map(
  Object.entries(vocabularyFile.byCategory).map(([key, text]) => [key, new Set([...NEUTRAL, ...set(text)])]),
);
const MATERIALS = set(vocabularyFile.materials);
/** Also with one slip of the keyboard, so that "Lining: Polyster" still says what the lining is made of. */
export const isMaterial = (word: string): boolean => MATERIALS.has(word) || stems(word).some((stem) => MATERIALS.has(stem)) || (word.length >= 5 && [...MATERIALS].some((own) => slipped(own, word)));
export const COUNT_NOUNS = set(vocabularyFile.countNouns);
export const GENERIC_PARTS = set(vocabularyFile.parts.generic);

const MEASURE_OF = new Map<string, string>();
for (const [measure, text] of Object.entries(vocabularyFile.measures)) for (const word of set(text)) MEASURE_OF.set(word, measure);
/** "tall" and "height" both mean the height row. */
export const measureNamed = (word: string): string | undefined => MEASURE_OF.get(word);

export const CATEGORY_KEYS = [...BY_CATEGORY.keys()];

export function categoryKey(category: string): string | undefined {
  const lower = category.toLowerCase();
  return CATEGORY_KEYS.find((key) => lower.includes(key));
}

/** An unknown category gets every category's rules: more to check is the safe direction to be wrong in. */
export function claimRules(category: string): ClaimRule[] {
  const key = categoryKey(category);
  return key ? [...GLOBAL, ...BY_CATEGORY.get(key)!] : [...GLOBAL, ...[...BY_CATEGORY.values()].flat()];
}

/** A plural is as harmless as its singular, and the other way round. Nothing else is guessed. */
export const isNeutral = (neutral: Set<string>, word: string): boolean => neutral.has(word) || (word.endsWith("s") && word.length > 4 && neutral.has(word.slice(0, -1)) && !FUNCTION_WORDS.has(word.slice(0, -1)));

export function neutralWords(category: string): Set<string> {
  const key = categoryKey(category);
  return (key ? NEUTRAL_BY_CATEGORY.get(key) : undefined) ?? NEUTRAL;
}
