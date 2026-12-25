/** Turns "send this prompt, get JSON of this shape back" into a writer and a second reader. The evaluation replays saved answers through the same code. */
import type { z } from "zod";
import { COPY_SHAPE, PART_SHAPE, readerPrompt, rewritePrompt, writePrompt, WRONG_SHAPE, type Prompt } from "./prompt";
import type { SecondReader, Tokens, Writer } from "./types";

export type Ask = <Shape extends z.ZodType>(prompt: Prompt, shape: Shape, model: string) => Promise<{ value: z.output<Shape>; tokens?: Tokens }>;

export interface Models {
  writer: Writer;
  reader: SecondReader | undefined;
}

export const DECLINED = "The model declined to write about this product. Write the copy by hand, or look at what the product data says.";

/** A model asked for JSON of a given shape usually returns it. "Usually" is why this exists. */
export function parseAnswer<Shape extends z.ZodType>(text: string, shape: Shape): z.output<Shape> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("the model's answer was not JSON");
  }
  const parsed = shape.safeParse(json);
  if (!parsed.success) throw new Error("the model's answer did not have the expected shape");
  return parsed.data;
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
