/**
 * Text and numbers nobody would type, in every place where an operation takes some. Each call may be answered or
 * refused with a message for the person. Anything else would be a crash, or a door.
 */
import { parse } from "csv-parse/sync";
import { afterAll, describe, expect, test } from "vitest";
import { closeDatabase } from "@/server/db";
import { OperationError } from "@/server/errors";
import { allOperations, operations } from "@/server/operations";
import { executeAsPerson, executeInTeam, type TeamOperation } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { TEAM_CASES } from "../support/cases";
import { writeItem } from "@/server/writing";
import { offlineWriter } from "@/core/writer/offline";
import { admin, buildWorld, fingerprint, itemsOf, MAPPING, person } from "../support/world";

afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const TEXTS: Record<string, unknown> = {
  "a zero byte": "a\u0000b",
  "half a surrogate pair": "a\ud800b",
  "a quote and a comment": "'; drop table app.products; --",
  "a pattern": "%_%\\",
  "a script": "<script>alert(1)</script>",
  "a line break and a header": "a\r\nBcc: someone@evil.example",
  "a path": "../../../../etc/passwd",
  "a template": "${7*7} {{7*7}} %(x)s",
  "a formula": '=HYPERLINK("http://evil.example")',
  "only spaces": "   \u200b ",
  "nothing": "",
  "very much": "x".repeat(200_000),
  "a million combining marks": `a${"\u0301".repeat(100_000)}`,
  "a property of every object": "__proto__",
  "a method of every object": "constructor",
  "a number": 7,
  "a list": ["a"],
  "an object": { $ne: null },
  "null": null,
  "true": true,
};
const NUMBERS: Record<string, unknown> = { "zero": 0, "less than zero": -1, "a fraction": 1.5, "not a number": NaN, "without end": Infinity, "too large for the database": 2 ** 31, "larger than exact": 1e300, "a text": "1; select 1" };

type Path = (string | number)[];
function leaves(value: unknown, path: Path = []): { path: Path; value: unknown }[] {
  if (value instanceof Uint8Array || value === null || typeof value !== "object") return [{ path, value }];
  const own = Object.entries(value).flatMap(([key, part]) => leaves(part, [...path, Array.isArray(value) ? Number(key) : key]));
  return path.length > 0 ? [{ path, value }, ...own] : own;
}
function replaced(input: unknown, path: Path, value: unknown): unknown {
  const copy = structuredClone(input) as Record<string | number, unknown>;
  let at = copy;
  for (const step of path.slice(0, -1)) at = at[step] as Record<string | number, unknown>;
  at[path.at(-1)!] = value;
  return copy;
}

const teamOperations = allOperations.filter((operation): operation is TeamOperation => operation.scope === "team");
/** Where a text may also be left out, so the valid call does not have it. */
const OPTIONAL: Record<string, Record<string, unknown>> = {
  "items.approve": { note: "a reason" },
  "items.reject": { note: "a note" },
  "products.list": { search: "mug", page: 1 },
  "record.list": { before: 5 },
  "items.list": { status: "all" },
  "batches.export": { format: "google" },
};

describe.each(teamOperations.map((operation) => [operation.name, operation] as const))("%s", (name, operation) => {
  test("answers or refuses, and never breaks", async () => {
    const world = await buildWorld("HOSTILE");
    const neighbour = await buildWorld("NEIGHBOUR");
    const before = await fingerprint(neighbour.teamId);
    const valid = { ...(TEAM_CASES[name]!.input(world) as object), ...OPTIONAL[name] };
    const broken: string[] = [];
    const attempt = async (what: string, slug: string, input: unknown) => {
      try {
        await executeInTeam(operation, world.people.owner, slug, input);
      } catch (error) {
        if (!(error instanceof OperationError)) broken.push(`${what}: ${String((error as Error).cause ?? error).slice(0, 160)}`);
      }
    };
    for (const { path, value } of leaves(valid)) {
      for (const [what, other] of Object.entries(typeof value === "number" ? NUMBERS : TEXTS)) await attempt(`${path.join(".")} = ${what}`, world.slug, replaced(valid, path, other));
    }
    for (const [what, other] of Object.entries(TEXTS)) await attempt(`the team = ${what}`, other as string, valid);
    for (const [what, other] of Object.entries(TEXTS)) await attempt(`the input = ${what}`, world.slug, other);
    expect(broken).toEqual([]);
    expect(await fingerprint(neighbour.teamId)).toBe(before);
  }, 60_000);
});

test("what a person says about themselves", async () => {
  for (const other of Object.values(TEXTS)) {
    for (const input of [{ personName: other, teamName: "A team" }, { personName: "Someone", teamName: other }]) {
      const caller = await person("anybody");
      const outcome = await executeAsPerson(operations.createTeam, caller, input as { personName: string; teamName: string }).catch((error: unknown) => error);
      if (outcome instanceof Error) expect(outcome, JSON.stringify(input).slice(0, 80)).toBeInstanceOf(OperationError);
    }
  }
});

describe("a product file with such texts in every column", () => {
  const texts = Object.values(TEXTS).filter((text): text is string => typeof text === "string" && !text.includes("\0")).map((text) => text.slice(0, 5_000));
  const more = ["+1", "-1", "@a", "\t=1", "\u00a0=1", "＝1", "=1\"", '"', '""', "a,b;c\td", "a\nb", "\u202egnp.exe", "&constructor;", "&#0;&#xd800;&#99999999999;", "SKU"];
  const good = ["", "A mug", "Drinkware", "Cork", "300 ml", "Notes", "A mug", "Holds 300 ml.", "Cork", "300 ml", "A mug"];
  const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;

  test("goes through import, writing, checking and all exports, and comes out as the same number of cells", async () => {
    const world = await buildWorld("FILE");
    const { slug, teamId } = world;
    const owner = world.people.owner;
    const rows = [...texts, ...more].flatMap((text, i) => good.map((_, column) => good.map((cell, at) => (at === column ? text : at === 0 ? `S-${i}-${column}` : cell))));
    const header = "SKU,Name,Category,Material,Capacity,Description,Current title,Current description,Bullet 1,Bullet 2,Bullet 3";
    const { rulesetId } = world;
    await admin((client) => client.query("update app.usage_periods set allowance = 6000 where team_id = $1", [teamId]));
    for (const encoding of ["utf8", "utf16le"] as const) {
      const file = Buffer.from(`\ufeff${[header, ...rows.map((row) => row.map(quoted).join(","))].join("\r\n")}`, encoding);
      const { id: importId } = await executeInTeam(operations.uploadFile, owner, slug, { filename: "hostile.csv", bytes: new Uint8Array(file) });
      await executeInTeam(operations.commitImport, owner, slug, { importId, mapping: { ...MAPPING, currentBullets: [8, 9, 10] } });
      for (const kind of ["write", "check"] as const) {
        const { id: batchId } = await executeInTeam(operations.createBatch, owner, slug, { kind, rulesetId, importId });
        const items = await itemsOf(batchId);
        expect(items.length).toBeGreaterThan(rows.length / 2);
        for (const itemId of items) await writeItem({ teamId, itemId }, offlineWriter);
        await executeInTeam(operations.approveReady, owner, slug, { batchId });
        // The shop's own copy says things its data does not. Somebody lets it pass, so that the texts reach the files.
        for (const itemId of items) {
          await executeInTeam(operations.approveItem, owner, slug, { itemId, version: 1, note: "=1+1" }).catch((error: unknown) => expect(error).toBeInstanceOf(OperationError));
        }
        const [head, ...lines] = parse((await executeInTeam(operations.exportBatch, owner, slug, { batchId })).text, { bom: true }) as string[][];
        expect(lines.length, kind).toBeGreaterThan(items.length / 4);
        for (const line of lines) expect(line).toHaveLength(head!.length);
        expect(lines.flat().filter((cell) => /^\s*[=+@\-＝＋－＠\t\r\n]/u.test(cell))).toEqual([]);
        // An apostrophe in front, as in the CSV, would change the id Google is given. So this file is either safe as it is, or not made.
        const google = await executeInTeam(operations.exportBatch, owner, slug, { batchId, format: "google" }).then(({ text }) => text, (error: unknown) => error);
        if (typeof google === "string") {
          expect(google).not.toContain("\r");
          const cells = parse(google, { delimiter: "\t", relax_quotes: true }) as string[][];
          expect(cells).toHaveLength(lines.length + 1);
          for (const [id, title, , description] of cells.slice(1)) expect([id, title, description].filter((cell) => /^\s*[=+@\-＝＋－＠]/u.test(cell ?? ""))).toEqual([]);
          for (const line of cells) expect(line).toHaveLength(5);
        } else {
          expect(google).toBeInstanceOf(OperationError);
          expect((google as Error).message).toMatch(/read it as a formula/);
        }
      }
    }
    for (const operation of [operations.exportRecord, operations.exportReadiness]) {
      const input = operation === operations.exportReadiness ? { rulesetId: world.rulesetId, importId: null } : {};
      const { csv } = (await executeInTeam(operation as TeamOperation, owner, slug, input)) as { csv: string };
      const [head, ...lines] = parse(csv, { bom: true }) as string[][];
      for (const line of lines) expect(line).toHaveLength(head!.length);
      expect(lines.flat().filter((cell) => /^\s*[=+@\-＝＋－＠\t\r\n]/u.test(cell))).toEqual([]);
    }
    expect(JSON.parse((await executeInTeam(operations.exportTeam, owner, slug, {})).json)).toBeTruthy();
  }, 120_000);
});
