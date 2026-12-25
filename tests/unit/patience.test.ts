/** Calls to another service that a person is waiting for share one time limit. */
import { expect, test } from "vitest";
import { patiently } from "@/server/payments";

test("an answer in time is passed on, and so is an error", async () => {
  const { call, timeUp } = patiently(1_000);
  expect(await call(async () => "yes")).toBe("yes");
  await expect(call(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(timeUp.aborted).toBe(false);
});

test("when time is up the answer is no longer waited for, and nothing further is begun", async () => {
  const { call, timeUp } = patiently(50);
  let begun = 0;
  const started = Date.now();
  await expect(call(() => (begun++, new Promise((resolve) => setTimeout(resolve, 2_000))))).rejects.toMatchObject({ name: "TimeoutError" });
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(timeUp.aborted).toBe(true);
  await expect(call(async () => begun++)).rejects.toMatchObject({ name: "TimeoutError" });
  expect(begun).toBe(1);
});

test("the limit is for all calls together, not for each", async () => {
  const { call } = patiently(1_000);
  const slow = () => new Promise((resolve) => setTimeout(resolve, 400));
  await call(slow);
  await call(slow);
  await expect(call(slow)).rejects.toMatchObject({ name: "TimeoutError" });
});

test("an answer that fails after nobody waits for it any more does not bring the process down", async () => {
  const { call } = patiently(20);
  await expect(call(() => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 80)))).rejects.toMatchObject({ name: "TimeoutError" });
  await new Promise((resolve) => setTimeout(resolve, 150));
});
