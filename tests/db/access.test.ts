/**
 * Who may do what, tried in full: every operation, called by everybody who should be turned away and by
 * everybody who should not. An operation without a case here fails the first test, so a new one cannot be forgotten.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { closeDatabase } from "@/server/db";
import { OperationError } from "@/server/errors";
import { allOperations, operations } from "@/server/operations";
import { EDITOR, executeAsOperator, executeAsPerson, executeInTeam, outside, teamOperation, type Caller, type OperatorOperation, type PersonOperation, type TeamOperation } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { ROLES } from "@/server/schema";
import { TEAM_CASES } from "../support/cases";
import { admin, buildWorld, fingerprint, join, leave, person, type World } from "../support/world";

type Name = (typeof operations)[keyof typeof operations]["name"];

const PERSON_CASES: Record<string, () => Promise<{ caller: Caller; input: unknown }>> = {
  "account.me": async () => ({ caller: await person("anybody"), input: {} }),
  "teams.create": async () => ({ caller: await person("anybody"), input: { personName: "Someone", teamName: "Some team" } }),
  "invitations.mine": async () => ({ caller: await person("anybody"), input: {} }),
  "invitations.answer": async () => {
    const email = `${crypto.randomUUID()}@people.example`;
    const { id } = await executeInTeam(operations.invite, attacker.people.owner, attacker.slug, { email, role: "reviewer" });
    return { caller: await person("guest", email), input: { invitationId: id, accept: false } };
  },
};
const OPERATOR_CASES: Record<string, () => Promise<unknown>> = {
  "operator.overview": async () => ({}),
  "operator.retryJob": async () => ({ queue: "send-invitation", jobId: await failedJob() }),
  "operator.retryBatch": async () => ({ batchId: (await buildWorld("OPS")).failedBatchId }),
};
const failedJob = () =>
  admin(async (client) => {
    const { rows } = await client.query<{ id: string }>("update pgboss.job set state = 'failed', completed_on = now() where id = (select id from pgboss.job where name = 'send-invitation' and state = 'created' limit 1) returning id");
    return rows[0]!.id;
  });

const teamOperations = allOperations.filter((operation): operation is TeamOperation => operation.scope === "team");
const personOperations = allOperations.filter((operation): operation is PersonOperation => operation.scope === "person");
const operatorOperations = allOperations.filter((operation): operation is OperatorOperation => operation.scope === "operator");

test("every operation has a case, and every case an operation", () => {
  expect(allOperations.map((operation) => operation.name as Name).sort()).toEqual([...Object.keys(TEAM_CASES), ...Object.keys(PERSON_CASES), ...Object.keys(OPERATOR_CASES)].sort());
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

/** The address on the list in the test settings. */
const operator = async (): Promise<Caller> => {
  const [known] = await admin(async (client) => (await client.query<{ id: string }>(`select id from auth."user" where email = 'operator@factseam.example'`)).rows);
  return known ? { userId: known.id } : person("Operator", "operator@factseam.example");
};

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
    const { caller, input } = await PERSON_CASES[name]!();
    expect(await refusal(executeAsPerson(operation, null, input))).toBe("unauthenticated");
    expect(await refusal(executeAsPerson(operation, caller, input))).toBe("allowed");
  });
});

describe.each(operatorOperations.map((operation) => [operation.name, operation] as const))("%s", (name, operation) => {
  test("exists for operators only", async () => {
    const input = await OPERATOR_CASES[name]!();
    expect(await refusal(executeAsOperator(operation, null, input))).toBe("unauthenticated");
    for (const caller of [attacker.people.owner, removed]) expect(await refusal(executeAsOperator(operation, caller, input))).toBe("not_found");
    expect(await refusal(executeAsOperator(operation, await operator(), input))).toBe("allowed");
  });
});

test("an operation that comes back after it has called another service is asked again who is calling", async () => {
  const caller = await person("comes back");
  await join(attacker.slug, caller, "owner");
  let meanwhile = async () => {};
  const operation = teamOperation({
    name: "test.comesBack",
    roles: EDITOR,
    input: z.strictObject({}),
    run: async ({ role }) =>
      outside(async (again) => {
        await meanwhile();
        return again(async (context) => `${role}, then ${context.role} in ${context.team.slug}`);
      }),
  });
  const run = () => executeInTeam(operation, caller, attacker.slug, {}).catch((error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
  const become = (role: string) => () => admin(async (client) => void (await client.query("update app.memberships set role = $2 where user_id = $1", [caller.userId, role])));
  expect(await run()).toBe(`owner, then owner in ${attacker.slug}`);
  meanwhile = become("editor");
  expect(await run()).toBe(`owner, then editor in ${attacker.slug}`);
  meanwhile = become("reviewer");
  expect(await run()).toBe("forbidden");
  await become("owner")();
  meanwhile = () => leave(attacker.slug, caller);
  expect(await run()).toBe("not_found");
});

test("the operator sees numbers of every team, and nothing from inside one", async () => {
  const seen = JSON.stringify(await executeAsOperator(operations.overview, await operator(), {}));
  expect(seen).toContain(victim.name);
  // Every product and person of the test teams carries its team's marker in front of one of these.
  expect(seen).not.toMatch(/(?:VICTIM|ATTACKER)(?:-\d| Mug| owner| editor| reviewer| key)|people\.example|300 ml|cork/i);
});

test("a person sees their own teams only", async () => {
  const mine = await executeAsPerson(operations.me, attacker.people.reviewer, {});
  expect(mine.teams.map((team) => team.slug)).toEqual([attacker.slug]);
  expect((await executeAsPerson(operations.me, removed, {})).teams).toEqual([]);
});

test("nothing in this file changed the victim's data", async () => {
  expect(await fingerprint(victim.teamId)).toBe(before);
});
