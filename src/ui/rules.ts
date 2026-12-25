import type { RuleSet } from "@/core/ruleset";

export const TONES = [
  { value: "plain", name: "Plain", example: "“A simple choice for every day.”" },
  { value: "warm", name: "Warm", example: "“A good friend for slow mornings.”" },
  { value: "crisp", name: "Crisp", example: "“Plain and simple.”" },
] as const;

/** A rule set in one sentence. */
export function rulesInWords({ title, bullets, description, tone, avoid }: RuleSet): string {
  const some = bullets.max === 0 ? "no bullets" : `${bullets.min === bullets.max ? bullets.max : bullets.min === 0 ? `up to ${bullets.max}` : `${bullets.min} to ${bullets.max}`} bullets of ${bullets.maxLength}`;
  const words = avoid.length === 0 ? "" : `, ${avoid.length} ${avoid.length === 1 ? "word" : "words"} to avoid`;
  return `Title up to ${title.max} characters, ${some}, description up to ${description.max}. ${tone[0]!.toUpperCase()}${tone.slice(1)} tone${words}.`;
}
