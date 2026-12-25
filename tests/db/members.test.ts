/** Who gets into a team, as what, and who can get out. */
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { mailInvitation } from "@/server/chores";
import { closeDatabase, withScope } from "@/server/db";
import { OperationError } from "@/server/errors";
import { operations } from "@/server/operations";
import { executeAsPerson, executeInTeam, type Caller } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { invitations } from "@/server/schema";
import { admin, buildWorld, join, person, type World } from "../support/world";

let world: World;
beforeEach(async () => {
  world = await buildWorld("CREW");
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const address = () => `${crypto.randomUUID()}@people.example`;
const invite = async (email: string, role: "owner" | "editor" | "reviewer" = "reviewer") => (await executeInTeam(operations.invite, world.people.owner, world.slug, { email, role })).id;
const answer = (caller: Caller, invitationId: string, accept = true) => executeAsPerson(operations.answerInvitation, caller, { invitationId, accept, personName: "Guest" });
const mine = (caller: Caller) => executeAsPerson(operations.myInvitations, caller, {});
const list = () => executeInTeam(operations.listMembers, world.people.owner, world.slug, {});
const roleOf = async (caller: Caller) => (await list()).members.find((member) => member.userId === caller.userId)?.role;

describe("an invitation", () => {
  test("lets in the person it was sent to, with the role it names, once", async () => {
    const email = address();
    const id = await invite(email.toUpperCase(), "editor");
    const guest = await person("Guest", email);
    expect(await mine(guest)).toEqual([{ id, team: world.name, role: "editor", expiresAt: expect.any(Date) }]);
    expect(await answer(guest, id)).toEqual({ slug: world.slug });
    expect(await roleOf(guest)).toBe("editor");
    expect(await mine(guest)).toEqual([]);
    expect(await code(answer(guest, id))).toBe("not_found");
    expect((await list()).invited.map((row) => row.id)).not.toContain(id);
  });

  test("is of no use to anybody else, even with its id", async () => {
    const id = await invite(address());
    const stranger = await person("Stranger");
    expect(await mine(stranger)).toEqual([]);
    expect(await code(answer(stranger, id))).toBe("not_found");
    // Somebody whose address only looks alike.
    const target = address();
    const forTarget = await invite(target);
    for (const alike of [`x${target}`, target.replace("@", "+a@"), `${target}.example`]) {
      expect(await code(answer(await person("Alike", alike), forTarget)), alike).toBe("not_found");
    }
    expect(await roleOf(stranger)).toBeUndefined();
  });

  test("does not work when it is withdrawn, declined or too old", async () => {
    const email = address();
    const guest = await person("Guest", email);
    const withdrawn = await invite(email);
    await executeInTeam(operations.withdrawInvitation, world.people.owner, world.slug, { invitationId: withdrawn });
    expect(await code(answer(guest, withdrawn))).toBe("not_found");
    const declined = await invite(email);
    expect(await answer(guest, declined, false)).toEqual({ slug: null });
    expect(await code(answer(guest, declined))).toBe("not_found");
    const old = await invite(email);
    await admin((client) => client.query("update app.invitations set expires_at = now() - interval '1 second' where id = $1", [old]));
    expect(await mine(guest)).toEqual([]);
    expect(await code(answer(guest, old))).toBe("not_found");
    expect(await roleOf(guest)).toBeUndefined();
  });

  test("answered twice at the same moment makes one member and one line in the record", async () => {
    const email = address();
    const guest = await person("Guest", email);
    const id = await invite(email);
    const outcomes = await admin(async (client) => {
      // All three have seen the invitation open before the first of them can close it.
      await client.query("begin");
      await client.query("select 1 from app.invitations where id = $1 for update", [id]);
      const answers = Promise.all([answer(guest, id), answer(guest, id), answer(guest, id)].map(code));
      // From a connection of its own: inside a transaction PostgreSQL shows this list as it was at the first look.
      const waiting = () => admin(async (other) => (await other.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows.length);
      await expect.poll(waiting).toBe(3);
      await client.query("commit");
      return answers;
    });
    expect(outcomes.filter((outcome) => outcome === "allowed")).toHaveLength(1);
    const { rows } = await executeInTeam(operations.listRecord, world.people.owner, world.slug, {});
    expect(rows.filter((row) => row.action === "member.joined")).toHaveLength(1);
  });

  test("sent again, the new one counts and the old one does not", async () => {
    const email = address();
    const first = await invite(email, "owner");
    const second = await invite(email, "reviewer");
    const guest = await person("Guest", email);
    expect((await mine(guest)).map((row) => row.id)).toEqual([second]);
    expect(await code(answer(guest, first))).toBe("not_found");
    await answer(guest, second);
    expect(await roleOf(guest)).toBe("reviewer");
  });

  test("does not change the role of somebody who is in already", async () => {
    const email = address();
    const id = await invite(email, "owner");
    const guest = await person("Guest", email);
    await join(world.slug, guest, "reviewer");
    await answer(guest, id);
    expect(await roleOf(guest)).toBe("reviewer");
    expect(await code(invite(email))).toBe("invalid");
  });

  test("the person invited can see the invitation and cannot rewrite it", async () => {
    const email = address();
    const id = await invite(email);
    const guest = await person("Guest", email);
    const changed = await withScope({ userId: guest.userId }, (tx) => tx.update(invitations).set({ role: "owner" }).returning({ id: invitations.id }));
    expect(changed).toEqual([]);
    expect((await mine(guest)).map((row) => [row.id, row.role])).toEqual([[id, "reviewer"]]);
  });

  test("a team sends 30 a day at most", async () => {
    await admin((client) =>
      client.query("insert into app.invitations (team_id, email, role, invited_by, expires_at) select $1, 'n' || n || '@people.example', 'reviewer', 'x', now() + interval '1 day' from generate_series(1, 29) n", [world.teamId]),
    );
    expect(await code(invite(address()))).toBe("limited");
  });

  test.each(["", "nobody", "a@b", "a b@people.example", `${"x".repeat(250)}@people.example`, "a@people.example\nBcc: b@people.example"])("%j is not an address to invite", async (email) => {
    expect(await code(invite(email))).toBe("invalid");
  });
});

test("one person creates five teams a day at most", async () => {
  const caller = await person("Collector");
  const create = () => code(executeAsPerson(operations.createTeam, caller, { personName: "Collector", teamName: "Another one" }));
  for (let n = 0; n < 5; n++) expect(await create()).toBe("allowed");
  expect(await create()).toBe("limited");
});

describe("the mail that goes with it", () => {
  test("is not sent for an invitation that is no longer open, nor a second time", async () => {
    const id = await invite(address());
    await admin((client) => client.query("update app.invitations set sent_at = now() where id = $1", [id]));
    expect(await mailInvitation({ teamId: world.teamId, invitationId: id })).toBe("skipped");
    const other = await invite(address());
    await executeInTeam(operations.withdrawInvitation, world.people.owner, world.slug, { invitationId: other });
    expect(await mailInvitation({ teamId: world.teamId, invitationId: other })).toBe("skipped");
  });
});

describe("a team always keeps an owner", () => {
  const demote = (by: Caller, who: Caller) => executeInTeam(operations.setRole, by, world.slug, { userId: who.userId, role: "reviewer" });
  const remove = (by: Caller, who: Caller) => executeInTeam(operations.removeMember, by, world.slug, { userId: who.userId });
  const leaveTeam = (who: Caller) => executeInTeam(operations.leaveTeam, who, world.slug, {});
  const owners = async () => (await admin(async (client) => (await client.query("select 1 from app.memberships where team_id = $1 and role = 'owner'", [world.teamId])).rows)).length;

  test("the last one cannot leave, step down or be removed", async () => {
    await leaveTeam(world.coOwner);
    const { owner } = world.people;
    expect([await code(leaveTeam(owner)), await code(demote(owner, owner)), await code(remove(owner, owner))]).toEqual(["invalid", "invalid", "invalid"]);
    expect(await owners()).toBe(1);
  });

  test("two owners going at the same moment cannot leave it without one", async () => {
    const pairs: ((one: Caller, two: Caller) => Promise<unknown>[])[] = [
      (one, two) => [leaveTeam(one), leaveTeam(two)],
      (one, two) => [demote(one, two), demote(two, one)],
      (one, two) => [remove(one, two), remove(two, one)],
    ];
    for (const pair of pairs) {
      world = await buildWorld("PAIR");
      const outcomes = await Promise.all(pair(world.people.owner, world.coOwner).map(code));
      // One of them goes. The other finds out that the first is gone, or that they no longer may.
      expect(outcomes.filter((outcome) => outcome === "allowed")).toHaveLength(1);
      expect(await owners()).toBe(1);
    }
  });

  test("a role taken away counts from the next request on", async () => {
    const { owner, editor } = world.people;
    await demote(owner, editor);
    expect(await code(executeInTeam(operations.pauseBatch, editor, world.slug, { batchId: world.failedBatchId }))).toBe("forbidden");
    await remove(owner, editor);
    expect(await code(executeInTeam(operations.listMembers, editor, world.slug, {}))).toBe("not_found");
  });
});
