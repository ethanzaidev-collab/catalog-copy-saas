/** Is there enough product data to write from? A count of requirements met, never a judgement of quality. */
import readinessFile from "../../config/readiness.json";
import { categoryKey } from "./gate/rules";
import { valueKind } from "./gate/text";
import type { Channel, ProductFacts } from "./types";

const NEEDS = readinessFile.byCategory as Record<string, Record<string, string[]>>;

export interface Readiness {
  met: number;
  total: number;
  missing: string[];
}

export function readiness(facts: ProductFacts, channel: Channel): Readiness {
  const key = categoryKey(facts.category);
  const rows = facts.fields.filter((field) => field.kind === "structured" && field.label !== "Name" && field.label !== "Category");
  const usable = rows.filter((field) => valueKind(field.value) !== "no");
  const wanted = Math.max(2, channel.bullets.min);
  const checks: [string, boolean][] = [
    ["Category", facts.category !== ""],
    // A "No" answers the question for the buyer, so it counts here, although there is little to write about it.
    ...Object.entries((key && NEEDS[key]) || {}).map(([name, labels]): [string, boolean] => [name, rows.some((field) => labels.some((label) => field.label.toLowerCase().includes(label)))]),
    [`${wanted} details to write about, has ${usable.length}`, usable.length >= wanted],
  ];
  return { met: checks.filter(([, met]) => met).length, total: checks.length, missing: checks.filter(([, met]) => !met).map(([name]) => name) };
}
