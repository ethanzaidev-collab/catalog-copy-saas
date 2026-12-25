"use client";

import { useState, useTransition } from "react";
import { approveReady } from "./actions";

export function ApproveReady({ team, batchId, ready }: { team: string; batchId: string; ready: number }) {
  const [busy, start] = useTransition();
  const [message, setMessage] = useState("");
  const approve = () =>
    start(async () => {
      const result = await approveReady(team, batchId);
      if (!result.ok) return setMessage(result.message);
      const { held, own } = result.data;
      setMessage(
        [
          held > 0 && `${held} ${held === 1 ? "was" : "were"} held back, because the product data changed since then.`,
          own > 0 && `${own} ${own === 1 ? "waits" : "wait"} for somebody else, because you made the last edit.`,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });
  return (
    <>
      {ready > 0 && (
        <button type="button" className="button button-main" onClick={approve} disabled={busy}>
          {busy ? "Approving" : `Approve the ${ready.toLocaleString("en-US")} that passed`}
        </button>
      )}
      {message && (
        <p role="status" className="basis-full">
          {message}
        </p>
      )}
    </>
  );
}
