"use client";

import { useState, useTransition } from "react";
import { retryBatch, retryJob } from "./actions";

type Props = { label: string } & ({ kind: "batch"; batchId: string } | { kind: "job"; queue: string; jobId: string });

export function Again(props: Props) {
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState("");
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = props.kind === "batch" ? await retryBatch(props.batchId) : await retryJob(props.queue, props.jobId);
            setProblem(result.ok ? "" : result.message);
          })
        }
      >
        {props.label}
      </button>
      {problem && (
        <span role="alert" className="basis-full text-missing">
          {problem}
        </span>
      )}
    </>
  );
}
