/** Reads an uploaded product file. The file is untrusted: every limit is checked and every problem is reported by row. */
import { parse } from "csv-parse/sync";
import iconv from "iconv-lite";
import { cleanText } from "../gate/text";
import { lengthOf, type Copy, type Field, type ProductFacts } from "../types";
import { readCurrentCopy } from "./current";

export const FILE_LIMITS = {
  bytes: 5_000_000,
  rows: 5_000,
  columns: 100,
  cell: 5_000,
  /** A row of the tag. Long text belongs in the description, which is read as notes and trusted least. */
  value: 500,
  sku: 80,
  name: 300,
  label: 80,
  bulletColumns: 20,
  /** Problems shown to the user. The counts are always complete. */
  problems: 200,
};

/** The message is written for the person who uploaded the file. */
export class FileError extends Error {}

export interface Table {
  encoding: string;
  delimiter: string;
  headers: string[];
}

export interface Mapping {
  sku: number;
  name: number;
  category: number | null;
  description: number | null;
  /** Columns that become rows of the product tag. */
  attributes: number[];
  /** The copy the shop shows today. It is what gets checked, so it is never a source of facts. */
  currentTitle: number | null;
  currentBullets: number[];
  currentDescription: number | null;
}

export interface ImportedProduct extends ProductFacts {
  currentCopy: Copy | null;
}

export interface RowProblem {
  line: number;
  message: string;
}

export interface ImportReport {
  rows: number;
  accepted: number;
  skipped: RowProblem[];
  skippedCount: number;
  notes: RowProblem[];
  notesCount: number;
}

export function decode(bytes: Uint8Array): { text: string; encoding: string } {
  const { text, encoding } = read(bytes);
  // UTF-16 can hold both; PostgreSQL takes neither.
  if (text.includes("\0")) throw new FileError("This is not a text file. Export the sheet as CSV and upload that.");
  return { text: text.toWellFormed(), encoding };
}

function read(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes.length === 0) throw new FileError("The file is empty.");
  if (bytes.length > FILE_LIMITS.bytes) throw new FileError("The file is larger than 5 MB. Split it and import the parts one by one.");
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return { text: iconv.decode(buffer, "utf-16le"), encoding: "UTF-16" };
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return { text: iconv.decode(buffer, "utf-16be"), encoding: "UTF-16" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buffer), encoding: "UTF-8" };
  } catch {
    // Older spreadsheet exports. Every byte sequence is valid here, so this cannot fail, only look wrong.
    return { text: iconv.decode(buffer, "windows-1252"), encoding: "Windows-1252" };
  }
}

function firstLine(text: string): string {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && (text[i] === "\n" || text[i] === "\r")) return text.slice(0, i);
  }
  return text;
}

function guessDelimiter(text: string): string {
  const outsideQuotes = firstLine(text).replace(/"[^"]*"/g, "");
  const counts = [",", ";", "\t", "|"].map((mark) => ({ mark, count: outsideQuotes.split(mark).length - 1 }));
  return counts.reduce((best, next) => (next.count > best.count ? next : best)).mark;
}

interface Rows {
  records: { line: number; cells: string[] }[];
  broken: RowProblem[];
}

function readRows(text: string, delimiter: string): Rows {
  const broken: RowProblem[] = [];
  const parsed = parse(text, {
    delimiter,
    bom: true,
    relax_column_count: true,
    skip_empty_lines: true,
    skip_records_with_error: true,
    info: true,
    on_skip: (error) => {
      broken.push({ line: Number(error?.lines ?? 0), message: "The quotation marks in this row do not match, so it could not be read." });
      return undefined;
    },
  }) as unknown as { info: { lines: number }; record: string[] }[];
  return { records: parsed.map(({ info, record }) => ({ line: info.lines, cells: record })), broken };
}

export function readTable(text: string): Table {
  const delimiter = guessDelimiter(text);
  const { records } = readRows(text, delimiter);
  const header = records[0];
  if (!header) throw new FileError("The file has no rows.");
  if (header.cells.length < 2) throw new FileError("Only one column was found. The file needs a header row with at least a SKU and a name.");
  if (header.cells.length > FILE_LIMITS.columns) throw new FileError(`The file has ${header.cells.length} columns. The limit is ${FILE_LIMITS.columns}.`);
  if (records.length < 2) throw new FileError("The file has a header row but no products.");
  if (records.length - 1 > FILE_LIMITS.rows) {
    throw new FileError(`The file has ${(records.length - 1).toLocaleString("en-US")} rows. The limit is ${FILE_LIMITS.rows.toLocaleString("en-US")}.`);
  }
  const seen = new Map<string, number>();
  const headers = header.cells.map((raw, index) => {
    const label = [...cleanText(raw)].slice(0, FILE_LIMITS.label).join("") || `Column ${index + 1}`;
    const times = (seen.get(label.toLowerCase()) ?? 0) + 1;
    seen.set(label.toLowerCase(), times);
    return times === 1 ? label : `${label} (${times})`;
  });
  return { encoding: "", delimiter, headers };
}

/** The first value of each column that is not empty, so that a person can see what a column holds. */
export function firstValues(text: string, delimiter: string, columns: number): string[] {
  const { records } = readRows(text, delimiter);
  return Array.from({ length: columns }, (_, column) => {
    const cell = records.slice(1).find(({ cells }) => cleanText(cells[column] ?? "") !== "")?.cells[column] ?? "";
    return [...cleanText(cell)].slice(0, 80).join("");
  });
}

const SYNONYMS = {
  sku: ["sku", "item number", "item no", "article number", "product code", "product id", "code", "id"],
  name: ["product name", "name", "title", "product title", "product", "item name", "item"],
  category: ["category", "product category", "product type", "type", "collection"],
  description: ["description", "product description", "long description", "details", "body", "notes"],
  currentTitle: ["current title", "published title", "live title"],
  currentDescription: ["current description", "published description", "live description"],
};
const BULLET = /^(?:current |published |live )?bullets?(?: points?)?(?: \d+)?$/;

export function suggestMapping(headers: string[]): Mapping {
  const lower = headers.map((header) => header.toLowerCase().replace(/[_-]+/g, " ").trim());
  const taken = new Set<number>();
  const find = (names: string[]): number | null => {
    for (const name of names) {
      const index = lower.findIndex((header, position) => header === name && !taken.has(position));
      if (index >= 0) {
        taken.add(index);
        return index;
      }
    }
    return null;
  };
  const sku = find(SYNONYMS.sku) ?? -1;
  const name = find(SYNONYMS.name) ?? -1;
  const category = find(SYNONYMS.category);
  const description = find(SYNONYMS.description);
  const currentTitle = find(SYNONYMS.currentTitle);
  const currentDescription = find(SYNONYMS.currentDescription);
  const currentBullets = lower.flatMap((header, index) => (BULLET.test(header) && !taken.has(index) ? [index] : [])).slice(0, FILE_LIMITS.bulletColumns);
  currentBullets.forEach((index) => taken.add(index));
  const attributes = headers.map((_, index) => index).filter((index) => !taken.has(index));
  return { sku, name, category, description, attributes, currentTitle, currentBullets, currentDescription };
}

export function checkMapping(mapping: Mapping, headers: string[]): string | undefined {
  const exists = (index: number) => Number.isInteger(index) && index >= 0 && index < headers.length;
  if (!exists(mapping.sku)) return "Choose the column that holds the SKU.";
  if (!exists(mapping.name)) return "Choose the column that holds the product name.";
  const single = [mapping.sku, mapping.name, mapping.category, mapping.description, mapping.currentTitle, mapping.currentDescription].filter((index) => index !== null);
  const all = [...single, ...mapping.attributes, ...mapping.currentBullets];
  if (!all.every(exists)) return "The file does not have one of the chosen columns.";
  if (new Set(all).size !== all.length) return "A column can only be used once.";
  return undefined;
}

export function readProducts(text: string, delimiter: string, headers: string[], mapping: Mapping): { products: ImportedProduct[]; report: ImportReport } {
  const { records, broken } = readRows(text, delimiter);
  const skipped = [...broken];
  const notes: RowProblem[] = [];
  const products: ImportedProduct[] = [];
  const firstSeen = new Map<string, number>();

  for (const { line, cells } of records.slice(1)) {
    const raw = (index: number | null) => (index === null ? "" : (cells[index] ?? ""));
    const cell = (index: number | null) => cleanText(raw(index));
    const skip = (message: string) => skipped.push({ line, message });
    if (cells.some((value) => lengthOf(value) > FILE_LIMITS.cell)) {
      skip(`A cell is longer than ${FILE_LIMITS.cell.toLocaleString("en-US")} characters.`);
      continue;
    }
    const sku = cell(mapping.sku);
    const name = cell(mapping.name);
    if (!sku) {
      skip("The SKU is missing.");
      continue;
    }
    if (lengthOf(sku) > FILE_LIMITS.sku) {
      skip(`The SKU is longer than ${FILE_LIMITS.sku} characters.`);
      continue;
    }
    if (!name) {
      skip(`${sku} has no name.`);
      continue;
    }
    if (lengthOf(name) > FILE_LIMITS.name) {
      skip(`The name of ${sku} is longer than ${FILE_LIMITS.name} characters.`);
      continue;
    }
    const earlier = firstSeen.get(sku);
    if (earlier !== undefined) {
      skip(`${sku} is already in line ${earlier}. The first one was kept.`);
      continue;
    }
    const long = [mapping.category, ...mapping.attributes].find((index) => lengthOf(cell(index)) > FILE_LIMITS.value);
    if (long !== undefined && long !== null) {
      skip(`${sku}: “${headers[long]}” is longer than ${FILE_LIMITS.value} characters. A row of the tag is a short value. Long text belongs in the description column.`);
      continue;
    }
    firstSeen.set(sku, line);
    if (cells.length > headers.length) notes.push({ line, message: `${sku} has more cells than the header. The extra ones were ignored.` });

    const category = cell(mapping.category);
    const fields: Field[] = [];
    const add = (label: string, value: string, kind: Field["kind"]) => {
      if (value) fields.push({ id: `f${fields.length + 1}`, label, value, kind });
    };
    add("Name", name, "structured");
    add("Category", category, "structured");
    for (const index of mapping.attributes) add(headers[index]!, cell(index), "structured");
    const facts = fields.length - (category ? 2 : 1);
    add("Description", cell(mapping.description), "text");
    if (facts < 2) notes.push({ line, message: `${sku} has ${facts === 0 ? "no details" : "one detail"} besides its name. There is little to write from.` });
    const currentCopy = readCurrentCopy({ title: raw(mapping.currentTitle), bullets: mapping.currentBullets.map(raw), description: raw(mapping.currentDescription) });
    products.push({ sku, name, category, fields, currentCopy });
  }

  skipped.sort((a, b) => a.line - b.line);
  return {
    products,
    report: {
      rows: records.length - 1 + broken.length,
      accepted: products.length,
      skipped: skipped.slice(0, FILE_LIMITS.problems),
      skippedCount: skipped.length,
      notes: notes.slice(0, FILE_LIMITS.problems),
      notesCount: notes.length,
    },
  };
}
