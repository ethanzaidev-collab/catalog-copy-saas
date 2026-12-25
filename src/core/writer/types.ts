import type { Channel, Copy, ProductFacts, Segment, SegmentPath, Voice } from "../types";

export interface WriteRequest {
  facts: ProductFacts;
  channel: Channel;
  voice: Voice;
  /** Set on a second attempt: the draft that failed, and what the check said about it. */
  previous?: Copy;
  problems?: string[];
}

export interface RewriteRequest extends WriteRequest {
  /** The copy as it stands, and the one part of it to write again. */
  previous: Copy;
  path: SegmentPath;
}

export interface Writer {
  provider: "offline" | "anthropic" | "openai";
  model: string;
  write(request: WriteRequest): Promise<Copy>;
  /** One part only; everything else stays word for word. */
  rewrite(request: RewriteRequest): Promise<Segment>;
}

/**
 * A second model that reads finished copy next to the product data and says what it finds untrue.
 * It can object, and that is all it can do: an answer that approves has no effect (see withObjections).
 */
export interface SecondReader {
  model: string;
  read(request: { facts: ProductFacts; sentences: string[] }): Promise<{ sentence: number; words: string; reason: string }[]>;
}
