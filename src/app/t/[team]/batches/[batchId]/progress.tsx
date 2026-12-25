"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Counts } from "@/server/operations/batches";
import type { BatchKind } from "@/server/schema";
import { Strip } from "@/ui/strip";

interface Progress {
  status: string;
  total: number;
  counts: Counts;
}

/** Asks once a second while the batch is running, brings the list up to date every few seconds, and once more at the end. */
export function BatchProgress({ url, initial, kind }: { url: string; initial: Progress; kind: BatchKind }) {
  const router = useRouter();
  const [state, setState] = useState(initial);
  const [lost, setLost] = useState(false);
  const running = state.status === "running";

  useEffect(() => {
    if (!running) return;
    let stopped = false;
    let ticks = 0;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const next = (await response.json()) as Progress;
        if (stopped) return;
        setLost(false);
        setState(next);
        ticks++;
        if (next.status !== "running" || ticks % (next.total > 500 ? 10 : 3) === 0) router.refresh();
      } catch {
        if (!stopped) setLost(true);
      }
    }, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [running, router, url]);

  if (!running) return null;
  const open = state.counts.queued + state.counts.generating;
  const done = state.total - open;
  return (
    <section aria-label="Progress" className="mb-8">
      <p className="mb-2 text-xl" role="status">
        {lost ? "The connection was lost. The work goes on in the background; trying again." : `${kind === "check" ? "Checked" : "Written and checked"}: ${done} of ${state.total}`}
      </p>
      <Strip counts={state.counts} total={state.total} />
      <p className="hint mt-2">You can leave this page. The batch keeps going.</p>
    </section>
  );
}
