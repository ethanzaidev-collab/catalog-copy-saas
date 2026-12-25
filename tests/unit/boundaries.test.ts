/** Rules about the source itself. They hold the design in place where a type cannot. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name: name.split(path.sep).join("/"), text: readFileSync(path.join("src", name), "utf8") }));
const under = (prefix: string) => files.filter((file) => file.name.startsWith(prefix));
const web = [...under("app/"), ...under("web/"), ...under("ui/")];

/** Signing in happens before there is anybody to check. These three hold their own rules. */
const BEFORE_SIGN_IN = ["askForLink", "confirm", "signOut"];

describe("every way in leads through an operation", () => {
  const actionFiles = files.filter((file) => /^\s*["']use server["']/m.test(file.text));

  test("Server Actions are found where they are expected", () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(4);
    for (const file of actionFiles) {
      expect(file.name, "Server Actions live in files called actions.ts").toMatch(/\/actions\.ts$/);
      expect(file.text.trimStart(), "the directive covers the whole file").toMatch(/^["']use server["']/);
    }
  });

  test("each Server Action calls a registered operation and nothing else that needs rights", () => {
    const names: string[] = [];
    for (const file of actionFiles) {
      for (const part of file.text.split(/^export /m).slice(1)) {
        const name = /^(?:async function|const) (\w+)/.exec(part)?.[1];
        if (!name) {
          expect(part, `${file.name} exports something that is not a function`).toMatch(/^(?:interface|type) /);
          continue;
        }
        names.push(name);
        if (!BEFORE_SIGN_IN.includes(name)) expect(part, `${file.name}: ${name}`).toMatch(/\bact(?:Own|AsOperator)?\(operations\.\w+/);
      }
    }
    expect(names).toEqual(expect.arrayContaining(BEFORE_SIGN_IN));
  });

  test("each route handler answers through an operation", () => {
    const routes = files.filter((file) => /\/route\.ts$/.test(file.name));
    expect(routes.length).toBeGreaterThan(0);
    // The payment provider signs what it sends instead of signing in; tests/db/billing.test.ts covers that way in.
    expect(routes.filter((route) => !/respond(?:ToKey)?\(/.test(route.text)).map((route) => route.name)).toEqual(["app/api/webhooks/payments/route.ts"]);
    for (const route of routes.filter((item) => /respond(?:ToKey)?\(/.test(item.text))) {
      const handlers = route.text.split(/^export async function /m).slice(1);
      expect(handlers.length, route.name).toBeGreaterThan(0);
      for (const handler of handlers) expect(handler, route.name).toMatch(/return respond(?:ToKey)?\(\s*operations\.\w+/);
    }
  });

  test("each page of a team reads through an operation", () => {
    for (const page of files.filter((file) => /^app\/t\/.*page\.tsx$/.test(file.name))) {
      expect(page.text, page.name).toMatch(/await read\(operations\.\w+/);
    }
  });

  test("the registry lists every operation that is defined", () => {
    const defined = under("server/operations/").flatMap((file) => [...file.text.matchAll(/export const (\w+) = (?:team|person|operator)Operation\(/g)].map((match) => match[1]!));
    const registry = files.find((file) => file.name === "server/operations/index.ts")!.text;
    const listed = /export const operations = \{([^}]*)\}/.exec(registry)![1]!.split(",").map((name) => name.trim()).filter(Boolean);
    expect(listed.sort()).toEqual(defined.sort());
  });
});

test("only the server and the worker touch the database", () => {
  for (const file of web) {
    expect(file.text, file.name).not.toMatch(/from "@\/server\/(?:db|operator-db|auth|queue|mail|limits|payments|credits)"/);
    expect(file.text, file.name).not.toMatch(/from "(?:pg|drizzle-orm|pg-boss|better-auth)/);
  }
});

test("the core does no input or output", () => {
  for (const file of under("core/")) {
    expect(file.text, file.name).not.toMatch(/from "(?:node:(?!crypto)|pg|drizzle|next|react|@\/server)/);
    expect(file.text, file.name).not.toMatch(/process\.env/);
  }
});

test("browser code takes nothing but types from the server", () => {
  for (const file of web.filter((item) => /^\s*["']use client["']/.test(item.text))) {
    for (const [line] of file.text.matchAll(/^import .*from "@\/(?:server|web)\/.*$/gm)) {
      expect(line, file.name).toMatch(/^import type /);
    }
  }
});

test("text from files and models is never rendered as markup", () => {
  for (const file of files) expect(file.text.replace(/^\s*\*.*$/gm, ""), file.name).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML/);
});

test("the environment is read in one place", () => {
  const readers = files.filter((file) => /process\.env/.test(file.text)).map((file) => file.name).sort();
  expect(readers).toEqual(["dev/mailbox.ts", "dev/payments-server.ts", "dev/payments.ts", "dev/shop-server.ts", "instrumentation.ts", "proxy.ts", "server/env.ts"]);
});
