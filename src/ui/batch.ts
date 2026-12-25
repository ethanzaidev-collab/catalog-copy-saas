import type { BatchKind } from "@/server/schema";

export function batchTitle({ kind, rules }: { kind: BatchKind; rules: { name: string } }): string {
  return kind === "check" ? `Shop copy check: ${rules.name}` : `New copy: ${rules.name}`;
}

/** The count, and what so small a count can and cannot say. */
export function spotInWords({ read, missed, plausible }: { read: number; missed: number; plausible: number | null }): string {
  const found = missed === 0 ? "nothing the check had missed" : `${missed} with something the check had missed`;
  if (plausible === null) return "";
  const share = Math.ceil(plausible * 100);
  return `${read} read, ${found}. After ${read === 1 ? "one text" : `${read} texts`} the true share could still be as high as ${share} in 100.`;
}
