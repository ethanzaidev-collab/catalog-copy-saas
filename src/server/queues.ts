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

/** Something about this subscription, or about this team's checkout, may have changed at the payment provider. */
export const SYNC_BILLING = "sync-billing";
export type BillingJob = { subscriptionId: string; eventId?: string } | { teamId: string };

export const SEND_INVITATION = "send-invitation";
export interface InvitationJob {
  teamId: string;
  invitationId: string;
}

export const DELIVER_COPY = "deliver-copy";
export interface DeliveryJob {
  teamId: string;
  draftId: string;
}

/** Runs on a timer: lets batches go on when a new month has brought new credits, and looks after missed renewals. */
export const HOUSEKEEPING = "housekeeping";

/** Where jobs end up whose worker died on every attempt. Without it their items would say "being written" for ever. */
export const deadLetterOf = (name: string) => `${name}-dead`;

const patient = { retryLimit: 5, retryDelay: 5, retryBackoff: true, notify: true };

/** In this order: a dead letter queue has to exist before the queue that names it. */
export const QUEUES = [
  { name: deadLetterOf(WRITE_COPY), ...patient },
  { name: deadLetterOf(DELIVER_COPY), ...patient },
  // The worker reports every few seconds that it is still writing. When it falls silent, its jobs are given to another.
  { name: WRITE_COPY, retryLimit: 3, retryDelay: 2, retryBackoff: true, expireInSeconds: 300, heartbeatSeconds: 30, notify: true, deadLetter: deadLetterOf(WRITE_COPY) },
  { name: DELIVER_COPY, ...patient, expireInSeconds: 60, deadLetter: deadLetterOf(DELIVER_COPY) },
  { name: RECHECK_COPY, ...patient, expireInSeconds: 600 },
  { name: SYNC_BILLING, ...patient, retryLimit: 10, expireInSeconds: 60 },
  { name: SEND_INVITATION, ...patient, expireInSeconds: 60 },
  { name: HOUSEKEEPING, retryLimit: 0, expireInSeconds: 300 },
];
