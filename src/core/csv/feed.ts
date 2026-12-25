/**
 * A supplemental product file for Google Merchant Center: id, title and description, tab-delimited.
 * Text written by AI has to go into structured_title and structured_description with its digital source type.
 * Written from https://support.google.com/merchants/answer/6324415 and /answer/7052112 (read 2026-12-25).
 * It has not been uploaded to Merchant Center.
 */
import type { Origin } from "../origin";
import { startsFormula } from "./write";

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
/** A cell of its own. One that begins with a quotation mark would be read as quoted, to wherever the next mark is. */
const plain = (value: string) => (cell(value).startsWith('"') ? quoted(cell(value)) : cell(value));

export function googleFeed(rows: FeedRow[]): string {
  const lines = rows.map(({ id, title, description, ai }) => [
    plain(id),
    ai.title ? "" : plain(title),
    ai.title ? labelled(title) : "",
    ai.description ? "" : plain(description),
    ai.description ? labelled(description) : "",
  ]);
  return `${[["id", "title", "structured_title", "description", "structured_description"], ...lines].map((line) => line.join("\t")).join("\n")}\n`;
}

/**
 * What Google would refuse, in the words of the person who exports, and what a spreadsheet would run as a formula.
 * In the CSV such a cell gets an apostrophe in front. Here that would change the id or the text Google is given,
 * so the file is not made until the text is changed. A labelled cell begins with its label and cannot be a formula.
 */
export function feedProblem({ id, title, description, ai }: FeedRow): string | undefined {
  const formula = startsFormula(id) ? `The SKU ${id}` : !ai.title && startsFormula(title) ? `The title of ${id}` : !ai.description && startsFormula(description) ? `The description of ${id}` : undefined;
  if (formula) return `${formula} begins with a character that makes a spreadsheet read it as a formula (= + - @). This file cannot carry it safely. Change it, or use the CSV export.`;
  if ([...id].length > GOOGLE_LIMITS.id) return `The SKU ${id} is longer than ${GOOGLE_LIMITS.id} characters, which Google does not take as an id.`;
  if ([...title].length > GOOGLE_LIMITS.title) return `The title of ${id} is longer than ${GOOGLE_LIMITS.title} characters.`;
  if ([...description].length > GOOGLE_LIMITS.description) return `The description of ${id} is longer than ${GOOGLE_LIMITS.description} characters.`;
  return undefined;
}
