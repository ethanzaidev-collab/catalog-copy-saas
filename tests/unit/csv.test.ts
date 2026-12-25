import * as fc from "fast-check";
import { parse } from "csv-parse/sync";
import iconv from "iconv-lite";
import { describe, expect, test } from "vitest";
import { checkMapping, decode, FileError, readProducts, readTable, suggestMapping } from "@/core/csv/read";
import { googleFeed } from "@/core/csv/feed";
import { safeCell, toCsv } from "@/core/csv/write";

const read = (text: string) => {
  const table = readTable(text);
  return readProducts(text, table.delimiter, table.headers, suggestMapping(table.headers));
};

describe("decoding", () => {
  const text = "SKU,Name\n1,Crème brûlée dish\n";
  test.each([
    ["UTF-8", Buffer.from(text)],
    ["UTF-8", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)])],
    ["UTF-16", Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(text, "utf-16le")])],
    ["UTF-16", Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(text, "utf-16be")])],
    ["Windows-1252", iconv.encode(text, "windows-1252")],
  ])("%s", (encoding, bytes) => {
    const decoded = decode(new Uint8Array(bytes));
    expect(decoded.encoding).toBe(encoding);
    expect(read(decoded.text).products[0]!.name).toBe("Crème brûlée dish");
  });

  test("what is not text is refused with advice", () => {
    expect(() => decode(new Uint8Array())).toThrow(FileError);
    expect(() => decode(Buffer.from("PK\u0003\u0004\u0000\u0000"))).toThrow(/Export the sheet as CSV/);
    expect(() => decode(new Uint8Array(5_000_001))).toThrow(/larger than 5 MB/);
  });
});

test("UTF-16 can hold what a database does not take", () => {
  const utf16 = (text: string) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
  expect(decode(utf16("SKU,Name\n1,Half \ud83d pair\n")).text).toContain("Half \ufffd pair");
  expect(() => decode(utf16("SKU,Name\n1,Zero \0 byte\n"))).toThrow(FileError);
});

describe("reading rows", () => {
  test.each([",", ";", "\t", "|"])("finds the delimiter %j", (mark) => {
    expect(read(["SKU", "Name", "Material"].join(mark) + "\n" + ["1", "Mug", "Cork"].join(mark)).products[0]!.fields).toHaveLength(2);
  });

  test("a delimiter inside a quoted heading does not count", () => {
    expect(readTable('"SKU, internal, old";Name;Size\n1;a;b').delimiter).toBe(";");
  });

  test("every kind of bad row is reported with its line, and the good rows survive", () => {
    const { products, report } = read(
      ["SKU,Name,Material", "A,Mug,Cork", ",No sku,Cork", "B,,Cork", "A,Again,Cork", `C,${"x".repeat(301)},Cork`, `D,Mug,${"y".repeat(5001)}`, "E,Cup,Clay,extra", 'F,"open,Clay'].join("\n"),
    );
    expect(products.map((product) => product.sku)).toEqual(["A", "E"]);
    expect(report.skipped.map((problem) => problem.line)).toEqual([3, 4, 5, 6, 7, 9]);
    expect(report.accepted + report.skippedCount).toBe(report.rows);
    expect(report.notes.some((note) => note.line === 8 && /more cells/.test(note.message))).toBe(true);
  });

  test("limits hold", () => {
    expect(() => readTable(`SKU,Name\n${"1,a\n".repeat(5001)}`)).toThrow(/5,001 rows/);
    expect(() => readTable(`${Array.from({ length: 101 }, (_, i) => `c${i}`).join(",")}\n1`)).toThrow(/101 columns/);
    expect(() => readTable("SKU,Name\n")).toThrow(/no products/);
    expect(() => readTable("just some words\n")).toThrow(/Only one column/);
  });

  test("headings that repeat or are empty stay apart", () => {
    expect(readTable("SKU,Name,Size,size,\n1,a,b,c,d").headers).toEqual(["SKU", "Name", "Size", "size (2)", "Column 5"]);
  });

  test("invisible characters do not reach the product", () => {
    const { products } = read("SKU,Name,Material\nA,Mu\u200bg\u202e,Co\u00adrk\u0007");
    expect(products[0]!.fields.map((field) => field.value)).toEqual(["Mug", "Cork"]);
  });

  test("no file makes the reader crash", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 400 }), (noise) => {
        try {
          read(decode(Buffer.concat([Buffer.from("SKU,Name,X\n"), noise])).text);
        } catch (error) {
          expect(error).toBeInstanceOf(FileError);
        }
      }),
      { numRuns: 500 },
    );
  });
});

describe("mapping", () => {
  const headers = ["SKU", "Name", "Size"];
  const base = { sku: 0, name: 1, category: null, description: null, attributes: [2], currentTitle: null, currentBullets: [], currentDescription: null };
  test("a column that does not exist or is used twice is refused", () => {
    expect(checkMapping(base, headers)).toBeUndefined();
    for (const wrong of [{ sku: 9 }, { name: -1 }, { attributes: [3] }, { attributes: [1] }, { attributes: [2, 2] }, { category: 0 }, { sku: 0.5 }, { currentTitle: 1 }, { currentBullets: [2] }, { currentDescription: 9 }]) {
      expect(checkMapping({ ...base, ...wrong }, headers), JSON.stringify(wrong)).toBeTypeOf("string");
    }
  });
});

test("a tab or a line break in a value does not start a new cell of the Google file", () => {
  const ai = { title: true, bullets: true, description: false };
  const [, line, end] = googleFeed([{ id: "A\t1", title: "Two\nlines", description: "One\r\n\ttwo", ai }]).split("\n");
  expect(line).toBe('A 1\t\ttrained_algorithmic_media:"Two lines"\tOne two\t');
  expect(end).toBe("");
});

describe("writing", () => {
  test.each(["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", "＝1+1", "＋1", "－1", "＠x", "  =1", "\u00a0=1", "\ufeff=1"])("%j cannot run as a formula", (value) => {
    expect(safeCell(value).startsWith(`"'`)).toBe(true);
  });
  test("ordinary text is left as it is", () => {
    for (const value of ["Mug", "650 ml", "a=b", "3-pack", ""]) expect(safeCell(value)).toBe(`"${value}"`);
  });

  test("whatever is in a cell, it stays one cell and never begins a formula", () => {
    const nasty = fc.array(fc.array(fc.string({ unit: fc.constantFrom("=", "+", "-", "@", '"', "'", ",", ";", "\n", "\r", "\t", "a", "1", "＝", " ") }), { minLength: 2, maxLength: 4 }), { minLength: 1, maxLength: 4 });
    fc.assert(
      fc.property(nasty, (rows) => {
        const width = Math.max(...rows.map((row) => row.length));
        const even = rows.map((row) => [...row, ...Array<string>(width - row.length).fill("")]);
        const back = parse(toCsv(even), { bom: true, relax_column_count: false, record_delimiter: "\r\n" }) as string[][];
        expect(back.map((row) => row.length)).toEqual(even.map((row) => row.length));
        back.flat().forEach((cell, index) => {
          expect(cell.replace(/^'/, "")).toBe(even.flat()[index]!.replace(/^'/, ""));
          expect(cell).not.toMatch(/^[\s\u00a0]*[=+\-@＝＋－＠]/u);
        });
      }),
      { numRuns: 1000 },
    );
  });
});
