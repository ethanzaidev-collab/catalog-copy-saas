/**
 * Who may do what, tried in full: every operation, called by everybody who should be turned away and by
 * everybody who should not. An operation without a case here fails the first test, so a new one cannot be forgotten.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeDatabase } from "@/server/db";
import { OperationError } from "@/server/errors";
import { allOperations, operations } from "@/server/operations";
import { executeAsPerson, executeInTeam, type Caller, type PersonOperation, type TeamOperation } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { ROLES, type Role } from "@/server/schema";
import { buildWorld, csvFor, fingerprint, HONEST, join, leave, MAPPING, person, type World } from "../support/world";

type Name = (typeof operations)[keyof typeof operations]["name"];

interface Case {
  /** Written out by hand, not read from the operation: the test has to notice when the operation changes. */
  roles: Role[];
  input: (world: World) => unknown;
  /** Names something by id, so it is also tried with another team's ids. */
  ids: boolean;
}
const all: Role[] = ["owner", "editor", "reviewer"];
const writers: Role[] = ["owner", "editor"];
const rules = { channel: "storefront", title: { max: 60 }, bullets: { min: 3, max: 5, maxLength: 100 }, description: { max: 500 }, tone: "plain", avoid: [], sample: "" };

const TEAM_CASES: Record<string, Case> = {
  "teams.members": { roles: all, ids: false, input: () => ({}) },
  "teams.policy": { roles: all, ids: false, input: () => ({}) },
  "teams.setPolicy": { roles: ["owner"], ids: false, input: () => ({ approveTogether: false, secondPerson: true }) },
  "rulesets.list": { roles: all, ids: false, input: () => ({}) },
  "rulesets.create": { roles: writers, ids: false, input: () => ({ name: "Another set", rules }) },
  "rulesets.update": { roles: writers, ids: true, input: (w) => ({ rulesetId: w.rulesetId, version: 1, name: "Own storefront", rules }) },
  "rulesets.archive": { roles: writers, ids: true, input: (w) => ({ rulesetId: w.rulesetId }) },
  "imports.limits": { roles: writers, ids: false, input: () => ({}) },
  "imports.upload": { roles: writers, ids: false, input: () => ({ filename: "a.csv", bytes: new Uint8Array(csvFor("UP")) }) },
  "imports.get": { roles: writers, ids: true, input: (w) => ({ importId: w.openImportId }) },
  "imports.commit": { roles: writers, ids: true, input: (w) => ({ importId: w.openImportId, mapping: MAPPING }) },
  "imports.list": { roles: all, ids: false, input: () => ({}) },
  "products.count": { roles: writers, ids: true, input: (w) => ({ importId: w.importId }) },
  "products.list": { roles: all, ids: false, input: () => ({}) },
  "products.readiness": { roles: all, ids: true, input: (w) => ({ rulesetId: w.rulesetId, importId: w.importId }) },
  "products.exportReadiness": { roles: all, ids: true, input: (w) => ({ rulesetId: w.rulesetId, importId: w.importId }) },
  "facts.confirm": { roles: writers, ids: true, input: (w) => ({ productId: w.productId, label: "Finish", value: "Matt", note: "seen on the sample" }) },
  "facts.withdraw": { roles: writers, ids: true, input: (w) => ({ productId: w.productId, factId: "c1" }) },
  "batches.create": { roles: writers, ids: true, input: (w) => ({ kind: "write", rulesetId: w.rulesetId, importId: w.importId }) },
  "batches.list": { roles: all, ids: false, input: () => ({}) },
  "batches.get": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "batches.export": { roles: writers, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.list": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.get": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem }) },
  "items.approve": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1 }) },
  "items.approveReady": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.edit": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1, copy: HONEST }) },
  "items.rewrite": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1, path: "description.0" }) },
  "items.reject": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1 }) },
  "spotChecks.get": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "spotChecks.draw": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId, count: 5 }) },
  "spotChecks.answer": { roles: all, ids: true, input: (w) => ({ checkId: w.spotCheckId, result: "fine" }) },
  "record.list": { roles: ["owner"], ids: false, input: () => ({}) },
  "record.export": { roles: ["owner"], ids: false, input: () => ({}) },
};
const PERSON_CASES: Record<string, () => unknown> = {
  "account.me": () => ({}),
  "teams.create": () => ({ personName: "Someone", teamName: "Some team" }),
};

const teamOperations = allOperations.filter((operation): operation is TeamOperation => operation.scope === "team");
const personOperations = allOperations.filter((operation): operation is PersonOperation => operation.scope === "person");

test("every operation has a case, and every case an operation", () => {
  expect(allOperations.map((operation) => operation.name as Name).sort()).toEqual([...Object.keys(TEAM_CASES), ...Object.keys(PERSON_CASES)].sort());
  expect(new Set(allOperations.map((operation) => operation.name)).size).toBe(allOperations.length);
});

let victim: World;
let attacker: World;
let removed: Caller;
let before: string;

beforeAll(async () => {
  victim = await buildWorld("VICTIM");
  attacker = await buildWorld("ATTACKER");
  removed = await person("removed member");
  await join(victim.slug, removed, "owner");
  await leave(victim.slug, removed);
  before = await fingerprint(victim.teamId);
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "allowed";
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
};

describe.each(teamOperations.map((operation) => [operation.name, operation] as const))("%s", (name, operation) => {
  const { roles, input, ids } = TEAM_CASES[name]!;
  const attempt = (caller: Caller | null, slug: string, world: World) => refusal(executeInTeam(operation, caller, slug, input(world)));

  test("turns away everybody from outside", async () => {
    expect(await attempt(null, victim.slug, victim), "signed out").toBe("unauthenticated");
    expect(await attempt(removed, victim.slug, victim), "removed from the team").toBe("not_found");
    for (const role of ROLES) {
      expect(await attempt(attacker.people[role], victim.slug, victim), `${role} of another team`).toBe("not_found");
    }
    expect(await attempt(attacker.people.owner, "no-such-team", victim), "a team that does not exist").toBe("not_found");
    expect(await fingerprint(victim.teamId)).toBe(before);
  });

  test.runIf(ids)("refuses another team's ids, sent through one's own team", async () => {
    const outcome = await executeInTeam(operation, attacker.people.owner, attacker.slug, input(victim)).then(
      (result) => JSON.stringify(result),
      (error: unknown) => {
        if (error instanceof OperationError) return error.code;
        throw error;
      },
    );
    // Lists and counts may answer, but only with nothing.
    expect(["not_found", "invalid", "[]", '{"total":0,"withCopy":0}']).toContain(outcome);
    expect(await fingerprint(victim.teamId)).toBe(before);
  });

  test("answers one's own team without a trace of the other", async () => {
    const world = await buildWorld("OWN");
    const result = await executeInTeam(operation, world.people.owner, world.slug, input(world));
    expect(JSON.stringify(result) ?? "").not.toMatch(/VICTIM|ATTACKER/);
  });

  test.each(ROLES)("as %s", async (role) => {
    const world = await buildWorld("ROLE");
    const outcome = await attempt(world.people[role], world.slug, world);
    expect(outcome).toBe(roles.includes(role) ? "allowed" : "forbidden");
  });

  test("checks the role before it looks at the input", async () => {
    const outsider = refusal(executeInTeam(operation, attacker.people.owner, victim.slug, { nonsense: true }));
    expect(await outsider).toBe("not_found");
    expect(await refusal(executeInTeam(operation, null, victim.slug, { nonsense: true }))).toBe("unauthenticated");
  });

  test("refuses input it does not know", async () => {
    const extra = { ...(input(attacker) as object), teamId: victim.teamId };
    expect(await refusal(executeInTeam(operation, attacker.people.owner, attacker.slug, extra))).toBe("invalid");
  });
});

describe.each(personOperations.map((operation) => [operation.name, operation] as const))("%s", (name, operation) => {
  test("needs a signed-in person", async () => {
    expect(await refusal(executeAsPerson(operation, null, PERSON_CASES[name]!()))).toBe("unauthenticated");
    expect(await refusal(executeAsPerson(operation, await person("anybody"), PERSON_CASES[name]!()))).toBe("allowed");
  });
});

test("a person sees their own teams only", async () => {
  const mine = await executeAsPerson(operations.me, attacker.people.reviewer, {});
  expect(mine.teams.map((team) => team.slug)).toEqual([attacker.slug]);
  expect((await executeAsPerson(operations.me, removed, {})).teams).toEqual([]);
});

test("nothing in this file changed the victim's data", async () => {
  expect(await fingerprint(victim.teamId)).toBe(before);
});
