/**
 * A supplemental product file for Google Merchant Center: id, title and description, tab-delimited.
 * Text written by AI has to go into structured_title and structured_description with its digital source type.
 * Written from https://support.google.com/merchants/answer/6324415 and /answer/7052112 (read 2026-12-25).
 * It has not been uploaded to Merchant Center.
 */
import type { Origin } from "../origin";

export const GOOGLE_LIMITS = { id: 50, title: 150, description: 5000 };

export interface FeedRow {
  id: string;
  title: string;
  description: string;
  ai: Origin;
}

/** A tab or a line break would start a new cell or a new row. */
const cell = (value: string) => value.replace(/[\t\r\n]+/g, " ");
const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;
const labelled = (value: string) => `trained_algorithmic_media:${quoted(cell(value))}`;

export function googleFeed(rows: FeedRow[]): string {
  const lines = rows.map(({ id, title, description, ai }) => [
    cell(id),
    ai.title ? "" : cell(title),
    ai.title ? labelled(title) : "",
    ai.description ? "" : cell(description),
    ai.description ? labelled(description) : "",
  ]);
  return `${[["id", "title", "structured_title", "description", "structured_description"], ...lines].map((line) => line.join("\t")).join("\n")}\n`;
}

/** What Google would refuse, in the words of the person who exports. */
export function feedProblem({ id, title, description }: FeedRow): string | undefined {
  if ([...id].length > GOOGLE_LIMITS.id) return `The SKU ${id} is longer than ${GOOGLE_LIMITS.id} characters, which Google does not take as an id.`;
  if ([...title].length > GOOGLE_LIMITS.title) return `The title of ${id} is longer than ${GOOGLE_LIMITS.title} characters.`;
  if ([...description].length > GOOGLE_LIMITS.description) return `The description of ${id} is longer than ${GOOGLE_LIMITS.description} characters.`;
  return undefined;
}
