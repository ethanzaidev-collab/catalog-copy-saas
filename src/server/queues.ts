/** Queue names and their retry rules. Jobs carry ids only, never product data or copy. */
export const QUEUE_SCHEMA = "pgboss";

export const WRITE_COPY = "write-copy";

export interface WriteCopyJob {
  teamId: string;
  itemId: string;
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
];
