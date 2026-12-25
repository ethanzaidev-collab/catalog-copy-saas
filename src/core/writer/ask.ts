/** Turns "send this prompt, get JSON of this shape back" into a writer and a second reader. The evaluation replays saved answers through the same code. */
import type { z } from "zod";
import { COPY_SHAPE, PART_SHAPE, readerPrompt, rewritePrompt, writePrompt, WRONG_SHAPE, type Prompt } from "./prompt";
import type { SecondReader, Tokens, Writer } from "./types";

export type Ask = <Shape extends z.ZodType>(prompt: Prompt, shape: Shape, model: string) => Promise<{ value: z.output<Shape>; tokens?: Tokens }>;

export interface Models {
  writer: Writer;
  reader: SecondReader | undefined;
}

const spent = (tokens: Tokens | undefined) => (tokens ? { tokens } : {});

export function modelsFromAsk(ask: Ask, { provider, model, readerModel }: { provider: Writer["provider"]; model: string; readerModel: string | undefined }): Models {
  return {
    writer: {
      provider,
      model,
      write: async (request) => {
        const { value, tokens } = await ask(writePrompt(request), COPY_SHAPE, model);
        return { copy: value, ...spent(tokens) };
      },
      rewrite: async (request) => {
        const { value, tokens } = await ask(rewritePrompt(request), PART_SHAPE, model);
        return { segment: value, ...spent(tokens) };
      },
    },
    reader: readerModel
      ? {
          model: readerModel,
          read: async (request) => {
            const { value, tokens } = await ask(readerPrompt(request), WRONG_SHAPE, readerModel);
            return { wrong: value.wrong, ...spent(tokens) };
          },
        }
      : undefined,
  };
}
