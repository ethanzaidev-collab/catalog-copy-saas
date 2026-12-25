"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Counts } from "@/server/operations/batches";
import type { BatchKind } from "@/server/schema";

interface Progress {
  status: string;
  total: number;
  counts: Counts;
}

/** Asks once a second while the batch is running, and reloads the list when it is done. */
export function BatchProgress({ url, initial, kind }: { url: string; initial: Progress; kind: BatchKind }) {
  const router = useRouter();
  const [state, setState] = useState(initial);
  const [lost, setLost] = useState(false);
  const running = state.status === "running";

  useEffect(() => {
    if (!running) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const next = (await response.json()) as Progress;
        if (stopped) return;
        setLost(false);
        setState(next);
        if (next.status !== "running") router.refresh();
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
    <section aria-label="Progress" className="mb-8 max-w-2xl">
      <p className="mb-2" role="status">
        {lost ? "The connection was lost. The work goes on in the background; trying again." : `${kind === "check" ? "Checked" : "Written and checked"}: ${done} of ${state.total}`}
      </p>
      <progress value={done} max={state.total} aria-label="Products written" />
      <p className="hint mt-2">You can leave this page. The batch keeps going.</p>
    </section>
  );
}
