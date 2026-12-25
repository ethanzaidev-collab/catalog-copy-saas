/** Pausing, going on, trying again, handing over to the shop, and what happens when a worker dies half way. */
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import type { Copy } from "@/core/types";
import { closeDatabase } from "@/server/db";
import { deliver, giveUpDelivery } from "@/server/deliveries";
import { OperationError } from "@/server/errors";
import { operations } from "@/server/operations";
import { executeInTeam } from "@/server/operations/core";
import { closeQueue } from "@/server/queue";
import { giveUp, writeItem } from "@/server/writing";
import { shop } from "../support/standins";
import { admin, buildWorld, HONEST, itemsOf, startBatch, writerOf, type World } from "../support/world";

let world: World;
let batchId: string;
let ids: string[];
beforeEach(async () => {
  world = await buildWorld("RUN");
  batchId = await startBatch(world.slug, world.people.owner, world.importId);
  ids = await itemsOf(batchId);
});
afterAll(async () => {
  await closeQueue();
  await closeDatabase();
});

const editor = () => world.people.editor;
const code = (work: Promise<unknown>) => work.then(() => "allowed", (error: unknown) => (error instanceof OperationError ? error.code : `crash: ${String(error)}`));
const write = (itemId: string, copy: Copy = HONEST) => writeItem({ teamId: world.teamId, itemId }, writerOf(copy));
const batch = (id = batchId) => executeInTeam(operations.getBatch, editor(), world.slug, { batchId: id });
const pause = () => executeInTeam(operations.pauseBatch, editor(), world.slug, { batchId });
const resume = () => executeInTeam(operations.resumeBatch, editor(), world.slug, { batchId });
const query = <Row extends object>(text: string, values: unknown[]) => admin(async (client) => (await client.query<Row>(text, values)).rows);
const jobsFor = async (itemId: string) => (await query("select 1 from pgboss.job where name = 'write-copy' and data ->> 'itemId' = $1", [itemId])).length;

describe("a batch that waits", () => {
  test("nothing new is started, what is being written is still kept, and going on finishes it", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    let started = () => {};
    const underWay = new Promise<void>((resolve) => (started = resolve));
    const running = writeItem({ teamId: world.teamId, itemId: ids[0]! }, { ...writerOf(HONEST), write: async () => (started(), await slow, { copy: HONEST }) });
    await underWay;
    await pause();
    expect(await write(ids[1]!)).toBe("skipped");
    release();
    expect(await running).toBe("written");
    expect(await batch()).toMatchObject({ status: "paused", pauseReason: "person", counts: { ready: 1, queued: 2 } });

    await resume();
    // One job from the start and one from going on. The finished item gets no second one.
    expect([await jobsFor(ids[0]!), await jobsFor(ids[1]!), await jobsFor(ids[2]!)]).toEqual([1, 2, 2]);
    expect([await write(ids[1]!), await write(ids[2]!), await write(ids[2]!)]).toEqual(["written", "written", "skipped"]);
    expect(await batch()).toMatchObject({ status: "finished", pauseReason: null, counts: { ready: 3 } });
  });

  test("paused while the last one is written, it finishes instead of waiting for nothing", async () => {
    await write(ids[0]!);
    await write(ids[1]!);
    const last = writeItem({ teamId: world.teamId, itemId: ids[2]! }, { ...writerOf(HONEST), write: async () => (await pause(), { copy: HONEST }) });
    expect(await last).toBe("written");
    expect((await batch()).status).toBe("finished");
    expect(await code(resume())).toBe("conflict");
  });

  test("a finished or paused batch cannot be paused, and a running one cannot go on", async () => {
    expect(await code(resume())).toBe("conflict");
    await pause();
    expect(await code(pause())).toBe("conflict");
    expect(await code(executeInTeam(operations.pauseBatch, editor(), world.slug, { batchId: world.batchId }))).toBe("conflict");
  });

  test("a batch a person paused does not go on because credits arrive", async () => {
    await pause();
    await query("update app.usage_periods set used = allowance where team_id = $1 returning 1", [world.teamId]);
    expect(await code(resume())).toBe("invalid");
    await query("update app.usage_periods set used = 1 where team_id = $1 returning 1", [world.teamId]);
    const { housekeeping } = await import("@/server/chores");
    await housekeeping();
    expect(await batch()).toMatchObject({ status: "paused", pauseReason: "person" });
  });

  test("the database refuses a pause without a reason", async () => {
    await expect(query("update app.batches set status = 'paused' where id = $1", [batchId])).rejects.toThrow(/batches_paused_with_reason/);
  });
});

describe("trying again", () => {
  test("only what failed is written again, and the finished batch opens for it", async () => {
    await write(ids[0]!);
    await write(ids[1]!);
    await giveUp({ teamId: world.teamId, itemId: ids[2]! }, "no answer");
    expect(await batch()).toMatchObject({ status: "finished", counts: { ready: 2, failed: 1 } });
    expect(await executeInTeam(operations.retryBatch, editor(), world.slug, { batchId })).toEqual({ again: 1 });
    expect(await batch()).toMatchObject({ status: "running", counts: { ready: 2, queued: 1, failed: 0 } });
    expect(await code(executeInTeam(operations.retryBatch, editor(), world.slug, { batchId }))).toBe("invalid");
    await write(ids[2]!);
    expect((await batch()).status).toBe("finished");
  });

  test("a worker that died leaves an item half done; the next attempt or the dead letter job settles it", async () => {
    await query("update app.items set status = 'generating' where id = any($1) returning 1", [ids.slice(0, 2)]);
    expect(await write(ids[0]!)).toBe("written");
    // What the dead letter queue does with a job that never came back.
    await giveUp({ teamId: world.teamId, itemId: ids[1]! }, "Writing was interrupted several times. Try again later.");
    expect((await batch()).counts).toMatchObject({ ready: 1, failed: 1, queued: 1, generating: 0 });
    // Its original job turning up late changes nothing.
    expect(await write(ids[1]!)).toBe("skipped");
  });

  test("jobs that died end up in a queue that is there, and it is the one the worker reads", async () => {
    const rows = await query("select name, dead_letter, heartbeat_seconds from pgboss.queue where dead_letter is not null order by name", []);
    expect(rows).toEqual([
      { name: "deliver-copy", dead_letter: "deliver-copy-dead", heartbeat_seconds: null },
      // A worker that falls silent for this long has lost its jobs to another one.
      { name: "write-copy", dead_letter: "write-copy-dead", heartbeat_seconds: 30 },
    ]);
  });
});

describe("handing over to the shop", () => {
  /** Three approved products whose SKUs decide what the shop does with them. */
  async function approved(): Promise<{ sku: string; draftId: string }[]> {
    for (const id of ids) {
      await write(id);
      await executeInTeam(operations.approveItem, editor(), world.slug, { itemId: id, version: 1 });
    }
    const skus = [`${world.slug}-PLAIN`, `${world.slug}-REFUSE`, `${world.slug}-FLAKY`];
    const rows = [];
    for (const [index, id] of ids.entries()) {
      // Products are shared by the batches of a team; the marker keeps them apart.
      await query("update app.products set sku = $2 where id = (select product_id from app.items where id = $1) returning 1", [id, skus[index]]);
      const [draft] = await query<{ id: string }>("select id from app.drafts where item_id = $1", [id]);
      rows.push({ sku: skus[index]!, draftId: draft!.id });
    }
    return rows;
  }
  const send = () => executeInTeam(operations.deliverBatch, editor(), world.slug, { batchId });
  const job = (draftId: string) => ({ teamId: world.teamId, draftId });

  test("each product arrives once, a refusal is shown with its reason, and a busy shop is tried again", async () => {
    const [plain, refuse, flaky] = await approved();
    expect(await send()).toEqual({ sending: 3 });
    expect(await deliver(job(plain!.draftId))).toBe("sent");
    expect(await deliver(job(plain!.draftId))).toBe("skipped");
    expect(shop.listings.get(plain!.sku)).toMatchObject({ title: "Mug", description: "Holds 300 ml.", writtenByAi: { title: true, description: true }, times: 1 });
    expect(await deliver(job(refuse!.draftId))).toBe("refused");
    await expect(deliver(job(flaky!.draftId))).rejects.toThrow("the shop answered 503");
    await expect(deliver(job(flaky!.draftId))).rejects.toThrow("the shop answered 503");
    expect(await deliver(job(flaky!.draftId))).toBe("sent");
    expect((await batch()).delivered).toEqual({ waiting: 0, sent: 2, failed: 1 });
    expect(await query("select error from app.deliveries where draft_id = $1", [refuse!.draftId])).toEqual([{ error: "This product is locked in the shop." }]);

    // Only the one that did not arrive goes out again.
    expect(await send()).toEqual({ sending: 1 });
    expect(await code(send())).toBe("invalid");
    await giveUpDelivery(job(refuse!.draftId));
    expect((await batch()).delivered).toEqual({ waiting: 0, sent: 2, failed: 1 });
  });

  test("copy that was changed after it was sent off does not reach the shop", async () => {
    const [plain] = await approved();
    await send();
    await executeInTeam(operations.editItem, editor(), world.slug, { itemId: ids[0]!, version: 1, copy: { ...HONEST, title: { text: "Cork mug", sources: [] } } });
    expect(await deliver(job(plain!.draftId))).toBe("refused");
    expect(shop.listings.has(plain!.sku)).toBe(false);
  });

  test("nothing is sent before something is approved", async () => {
    await write(ids[0]!);
    expect(await code(send())).toBe("invalid");
  });

  test("a SKU cannot lead to another address of the shop", async () => {
    const [plain] = await approved();
    const sku = "../../listings.json?x=/#";
    await query("update app.products set sku = $2 where sku = $1 returning 1", [plain!.sku, sku]);
    await send();
    expect(await deliver(job(plain!.draftId))).toBe("sent");
    expect(shop.listings.has(sku)).toBe(true);
  });
});
