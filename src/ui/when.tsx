"use client";

import { useSyncExternalStore } from "react";

const STYLES = {
  day: { day: "numeric", month: "short", year: "numeric" },
  minute: { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  full: { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const never = () => () => {};

/** The server does not know where the reader is. It writes the time in UTC, and the browser puts its own in place. */
export function When({ at, as }: { at: Date; as: keyof typeof STYLES }) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return <time dateTime={at.toISOString()}>{new Intl.DateTimeFormat("en-GB", { ...STYLES[as], ...(inBrowser ? {} : { timeZone: "UTC" }) }).format(at)}</time>;
}
