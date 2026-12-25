/** Loads config/implied.json: phrases and verbs that say something about the product although every word in them is harmless. */
import impliedFile from "../../../config/implied.json";
import { normalizeWord } from "./text";

export interface PromiseRule {
  id: string;
  label: string;
  say: RegExp;
}

const whole = (patterns: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${patterns.join("|")})(?![\\p{L}\\p{N}])`, "giu");
const set = (text: string): Set<string> => new Set(text.split(/\s+/).filter(Boolean).map(normalizeWord));

export const PROMISES: PromiseRule[] = impliedFile.promises.map(({ id, label, say }) => ({ id, label, say: whole(say) }));
/** Reviewed phrases that would otherwise be caught: "made for every day" states nothing. */
export const HARMLESS = whole(impliedFile.harmless);
/** "It closes", "works in": the product is the one that does it. */
export const STATING_VERBS = set(impliedFile.statingVerbs);
/** "Packed", "made to": what was done to the product. */
export const STATING_PARTICIPLES = set(impliedFile.statingParticiples);
/** Verbs that carry no checkable content: "brings", "looks", "you will like". */
export const OPEN_VERBS = set(impliedFile.openVerbs);
export const ABSOLUTES = set(impliedFile.absolutes);
/** After one of these the next word is a noun: "two uses", "the works". */
export const NOUN_BEFORE = set(impliedFile.nounBefore);
/** "It is light": an adjective a buyer could check, said of the product. "A small gift" is only a manner of speaking. */
export const MEASURABLE = set(impliedFile.measurable);
