/**
 * Writes CSV that a spreadsheet opens as text.
 *
 * A cell that begins with = + - @ or a control character can run as a formula, and so can its full-width
 * twin in some locales. Those cells get a leading apostrophe. Every cell is quoted and every quote doubled,
 * so a value cannot end its cell early and start a new one.
 * Follows https://community.owasp.org/attacks/CSV_Injection (checked 2026-12-25).
 */
const FORMULA_START = /^[\s\u00a0\ufeff]*[=+\-@＝＋－＠\t\r\n]/u;

export const startsFormula = (value: string): boolean => FORMULA_START.test(value);

export function safeCell(value: string): string {
  const text = startsFormula(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

export function toCsv(rows: string[][]): string {
  // The byte order mark makes spreadsheets read the file as UTF-8.
  return `\ufeff${rows.map((row) => row.map(safeCell).join(",")).join("\r\n")}\r\n`;
}
