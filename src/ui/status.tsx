import type { ItemStatus } from "@/server/schema";

export const STATUS_NAMES: Record<ItemStatus, string> = {
  queued: "Waiting",
  generating: "Being written",
  ready: "Passed the check",
  flagged: "Needs a look",
  approved: "Approved",
  rejected: "Rejected",
  failed: "Not written",
};

/** The mark is a short piece of the same thread: whole, broken, or none. Never colour alone. */
export function Status({ status }: { status: ItemStatus }) {
  const line =
    status === "flagged" || status === "failed"
      ? "border-t-2 border-dashed border-missing"
      : status === "ready"
        ? "border-t-2 border-thread"
        : status === "approved"
          ? "border-t-[6px] border-thread"
          : "border-t-2 border-line";
  return (
    <span className={`inline-flex items-center gap-2.5 align-bottom whitespace-nowrap ${status === "flagged" || status === "failed" ? "font-semibold text-missing" : ""}`}>
      <span aria-hidden="true" className={`w-5 ${line}`} />
      {STATUS_NAMES[status]}
    </span>
  );
}
