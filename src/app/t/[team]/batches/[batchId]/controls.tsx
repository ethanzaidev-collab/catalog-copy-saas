"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { Result } from "@/web/call";
import { Problem } from "@/ui/shell";
import { deliverBatch, pauseBatch, resumeBatch, retryBatch } from "./actions";

function useAct() {
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState("");
  const run = (work: () => Promise<Result<unknown>>) =>
    start(async () => {
      const result = await work();
      setProblem(result.ok ? "" : result.message);
    });
  return { busy, problem, run };
}

export function Pause({ team, batchId }: { team: string; batchId: string }) {
  const { busy, problem, run } = useAct();
  return (
    <>
      <button type="button" className="button" disabled={busy} onClick={() => run(() => pauseBatch(team, batchId))}>
        Pause
      </button>
      {problem && <Problem>{problem}</Problem>}
    </>
  );
}

interface PausedProps {
  team: string;
  batchId: string;
  reason: "person" | "credits";
  waiting: number;
  creditsLeft: number;
  mayWrite: boolean;
}

export function Paused({ team, batchId, reason, waiting, creditsLeft, mayWrite }: PausedProps) {
  const { busy, problem, run } = useAct();
  const router = useRouter();
  // New credits set the batch going again without anybody pressing a button here.
  useEffect(() => {
    if (reason !== "credits") return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [reason, router]);
  const products = `${waiting.toLocaleString("en-US")} ${waiting === 1 ? "product" : "products"}`;
  return (
    <section aria-label="Paused" className={`mb-8 grid max-w-3xl gap-3 border-l-4 bg-paper px-4 py-3 ${reason === "credits" ? "border-missing" : "border-ink"}`}>
      <p>
        {reason === "credits" ? (
          <>
            <strong>The credits of this period are used up.</strong> {products} {waiting === 1 ? "waits" : "wait"}. The batch goes on by itself when there are new credits.
          </>
        ) : (
          <>
            <strong>Paused.</strong> {products} {waiting === 1 ? "waits" : "wait"}. What was being written when you paused is finished.
          </>
        )}
      </p>
      <p className="flex flex-wrap gap-3">
        {reason === "credits" && (
          <Link className="button button-main" href={`/t/${team}/usage`}>
            See the plans
          </Link>
        )}
        {mayWrite && (reason === "person" || creditsLeft > 0) && (
          <button type="button" className="button button-main" disabled={busy} onClick={() => run(() => resumeBatch(team, batchId))}>
            Go on
          </button>
        )}
      </p>
      <Problem>{problem}</Problem>
    </section>
  );
}

export function Failed({ team, batchId, failed }: { team: string; batchId: string; failed: number }) {
  const { busy, problem, run } = useAct();
  return (
    <section aria-label="Not written" className="mb-8 flex max-w-3xl flex-wrap items-center justify-between gap-3 border-l-4 border-missing bg-paper px-4 py-3">
      <p>
        <strong>
          {failed.toLocaleString("en-US")} {failed === 1 ? "product" : "products"}
        </strong>{" "}
        could not be written. Their credits were given back.
      </p>
      <button type="button" className="button" disabled={busy} onClick={() => run(() => retryBatch(team, batchId))}>
        Try again
      </button>
      {problem && <Problem>{problem}</Problem>}
    </section>
  );
}

interface DeliverProps {
  team: string;
  batchId: string;
  approved: number;
  delivered: { waiting: number; sent: number; failed: number };
}

export function Deliver({ team, batchId, approved, delivered }: DeliverProps) {
  const { busy, problem, run } = useAct();
  const router = useRouter();
  const { waiting, sent, failed } = delivered;
  useEffect(() => {
    if (waiting === 0) return;
    const timer = setInterval(() => router.refresh(), 1000);
    return () => clearInterval(timer);
  }, [waiting, router]);
  const left = approved - sent - waiting;
  const told = sent + failed + waiting > 0;
  return (
    <section aria-label="Shop" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 bg-paper px-4 py-3.5">
      <p role="status" className="min-w-0 flex-1 basis-64">
        <strong>Test shop:</strong>{" "}
        {told ? `${sent.toLocaleString("en-US")} handed over${waiting > 0 ? `, ${waiting.toLocaleString("en-US")} on the way` : ""}${failed > 0 ? `, ${failed.toLocaleString("en-US")} refused or not reached` : ""}.` : "approved copy can be handed over to a shop on this machine."}
      </p>
      {left > 0 && (
        <button type="button" className="button" disabled={busy || waiting > 0} onClick={() => run(() => deliverBatch(team, batchId))}>
          Hand over {left.toLocaleString("en-US")} {told ? "more" : "approved"}
        </button>
      )}
      {problem && <Problem>{problem}</Problem>}
    </section>
  );
}
