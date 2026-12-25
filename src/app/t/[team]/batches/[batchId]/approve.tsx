"use client";

import { useState, useTransition } from "react";
import { approveReady } from "./actions";

export function ApproveReady({ team, batchId, ready }: { team: string; batchId: string; ready: number }) {
  const [busy, start] = useTransition();
  const [message, setMessage] = useState("");
  const approve = () =>
    start(async () => {
      const result = await approveReady(team, batchId);
      if (!result.ok) setMessage(result.message);
      else if (result.data.held > 0) setMessage(`${result.data.held} were held back, because their product data changed since they were written.`);
      else setMessage("");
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
