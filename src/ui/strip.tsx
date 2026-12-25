/** Where a batch stands, as one length of thread: done, passed, broken where somebody has to look, and what is still to come. */
import type { Counts } from "@/server/operations/batches";

const PIECES = [
  { of: ["approved"], className: "stroke-thread", width: 10 },
  { of: ["ready"], className: "stroke-thread", width: 3 },
  { of: ["flagged", "failed"], className: "stroke-missing", width: 3, dashed: true },
  { of: ["rejected"], className: "stroke-muted", width: 3 },
  { of: ["queued", "generating"], className: "stroke-line", width: 3 },
] as const;

export function Strip({ counts, total, className = "" }: { counts: Counts; total: number; className?: string }) {
  const share = (statuses: readonly (keyof Counts)[]) => (total === 0 ? 0 : (100 * statuses.reduce((sum, status) => sum + counts[status], 0)) / total);
  const pieces = PIECES.map((piece, index) => {
    const start = PIECES.slice(0, index).reduce((sum, before) => sum + share(before.of), 0);
    return { ...piece, start, end: start + share(piece.of) };
  }).filter((piece) => piece.end > piece.start);
  return (
    <svg aria-hidden="true" className={`block h-3 w-full ${className}`}>
      {pieces.map((piece) => (
        <line
          key={piece.of[0]}
          x1={`${piece.start}%`}
          x2={`${piece.end}%`}
          y1="6"
          y2="6"
          className={piece.className}
          strokeWidth={piece.width}
          {...("dashed" in piece ? { strokeDasharray: "6 4" } : {})}
        />
      ))}
    </svg>
  );
}
