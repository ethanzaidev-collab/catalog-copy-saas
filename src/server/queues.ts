import type { SegmentPath } from "@/core/types";

/** Queue names and their retry rules. Jobs carry ids only, never product data or copy. */
export const QUEUE_SCHEMA = "pgboss";

export const WRITE_COPY = "write-copy";

export interface WriteCopyJob {
  teamId: string;
  itemId: string;
  /** Set when a person asked for one part to be written again. The version is the one they were looking at. */
  rewrite?: { path: SegmentPath; version: number };
}

export const RECHECK_COPY = "recheck-copy";

/** The products of this import have changed, so copy written for them is held against the new data. */
export interface RecheckJob {
  teamId: string;
  importId: string;
  userId: string;
}

export const QUEUES = [
  {
    name: WRITE_COPY,
    retryLimit: 3,
    retryDelay: 2,
    retryBackoff: true,
    expireInSeconds: 300,
    notify: true,
  },
  { name: RECHECK_COPY, retryLimit: 5, retryDelay: 5, retryBackoff: true, expireInSeconds: 600, notify: true },
];
