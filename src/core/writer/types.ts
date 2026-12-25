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

/** What a call used, as the provider counted it. The stand-in counts nothing. */
export interface Tokens {
  input: number;
  output: number;
}

export interface Writer {
  provider: "offline" | "anthropic" | "openai";
  model: string;
  write(request: WriteRequest): Promise<{ copy: Copy; tokens?: Tokens }>;
  /** One part only; everything else stays word for word. */
  rewrite(request: RewriteRequest): Promise<{ segment: Segment; tokens?: Tokens }>;
}

export interface FoundWrong {
  sentence: number;
  words: string;
  reason: string;
}

/** A failure that another attempt cannot mend: a refused key, or a model that declines. The message is for the person who reads the batch. */
export class WriterStopped extends Error {}

/**
 * A second model that reads finished copy next to the product data and says what it finds untrue.
 * It can object, and that is all it can do: an answer that approves has no effect (see withObjections).
 */
export interface SecondReader {
  model: string;
  read(request: { facts: ProductFacts; sentences: string[] }): Promise<{ wrong: FoundWrong[]; tokens?: Tokens }>;
}
