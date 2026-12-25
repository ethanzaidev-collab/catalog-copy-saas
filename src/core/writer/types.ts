import type { Channel, Copy, ProductFacts, Voice } from "../types";

export interface WriteRequest {
  facts: ProductFacts;
  channel: Channel;
  voice: Voice;
  /** Set on a rewrite: the draft that failed, and what the check said about it. */
  previous?: Copy;
  problems?: string[];
}

export interface Writer {
  provider: "offline" | "anthropic" | "openai";
  model: string;
  write(request: WriteRequest): Promise<Copy>;
}
