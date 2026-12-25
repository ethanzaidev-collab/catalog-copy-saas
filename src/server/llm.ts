/**
 * The real models, behind the same interface as the offline stand-in. Both providers are asked for JSON of a
 * given shape, and the answer is still parsed and checked here: a refusal or a token limit can end it early.
 *   https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 *   https://developers.openai.com/api/docs/guides/structured-outputs   (both read 2026-12-25)
 */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { z } from "zod";
import { offlineWriter } from "@/core/writer/offline";
import { COPY_SHAPE, PART_SHAPE, readerPrompt, rewritePrompt, writePrompt, WRONG_SHAPE, type Prompt } from "@/core/writer/prompt";
import { WriterStopped, type SecondReader, type Tokens, type Writer } from "@/core/writer/types";
import type { LlmSetting } from "./env";

/** Room for the copy and for what a model thinks before it writes. */
const MAX_TOKENS = 8_000;
const TIMEOUT = 90_000;

type Ask = <Shape extends z.ZodType>(prompt: Prompt, shape: Shape, model: string) => Promise<{ value: z.output<Shape>; tokens: Tokens }>;

function parse<Shape extends z.ZodType>(text: string, shape: Shape): z.output<Shape> {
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

const DECLINED = "The model declined to write about this product. Write the copy by hand, or look at what the product data says.";
const REFUSED = "The model provider refused our key or does not know the model. Whoever runs this service has to look at its settings.";

/** A key or a model name does not get better by trying again. Everything else may, so it goes back to the queue. */
function explain(error: unknown): never {
  if (error instanceof WriterStopped) throw error;
  const status = error instanceof Anthropic.APIError || error instanceof OpenAI.APIError ? (error.status as number | undefined) : undefined;
  if (status === 401 || status === 403 || status === 404) throw new WriterStopped(REFUSED);
  // The provider's message can repeat what was sent, so only the kind of failure is passed on.
  if (status !== undefined) throw new Error(`the model provider answered ${status}`);
  if (error instanceof Anthropic.APIConnectionError || error instanceof OpenAI.APIConnectionError) throw new Error("the model provider could not be reached");
  throw error;
}

function askAnthropic(apiKey: string, baseURL?: string): Ask {
  const client = new Anthropic({ apiKey, timeout: TIMEOUT, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  return async (prompt, shape, model) => {
    const answer = await client.messages
      .create({ model, max_tokens: MAX_TOKENS, system: prompt.system, messages: [{ role: "user", content: prompt.user }], output_config: { format: zodOutputFormat(shape) } })
      .catch(explain);
    if (answer.stop_reason === "refusal") throw new WriterStopped(DECLINED);
    if (answer.stop_reason !== "end_turn") throw new Error(`the model stopped early: ${answer.stop_reason}`);
    const text = answer.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    return { value: parse(text, shape), tokens: { input: answer.usage.input_tokens, output: answer.usage.output_tokens } };
  };
}

function askOpenAi(apiKey: string, baseURL?: string): Ask {
  const client = new OpenAI({ apiKey, timeout: TIMEOUT, maxRetries: 2, ...(baseURL ? { baseURL } : {}) });
  return async (prompt, shape, model) => {
    const answer = await client.responses
      // Not kept at the provider: product data belongs to the team.
      .create({ model, max_output_tokens: MAX_TOKENS, instructions: prompt.system, input: prompt.user, text: { format: zodTextFormat(shape, "answer") }, store: false })
      .catch(explain);
    const parts = answer.output.flatMap((item) => (item.type === "message" ? item.content : []));
    if (parts.some((part) => part.type === "refusal") || answer.incomplete_details?.reason === "content_filter") throw new WriterStopped(DECLINED);
    if (answer.status !== "completed") throw new Error(`the model stopped early: ${answer.incomplete_details?.reason ?? answer.status}`);
    const text = parts.flatMap((part) => (part.type === "output_text" ? [part.text] : [])).join("");
    return { value: parse(text, shape), tokens: { input: answer.usage?.input_tokens ?? 0, output: answer.usage?.output_tokens ?? 0 } };
  };
}

export interface Models {
  writer: Writer;
  reader: SecondReader | undefined;
}

export function modelsFor(setting: LlmSetting, baseURL?: string): Models {
  if (setting.provider === "offline") return { writer: offlineWriter, reader: undefined };
  const { provider, apiKey, model, readerModel } = setting;
  const ask = provider === "anthropic" ? askAnthropic(apiKey, baseURL) : askOpenAi(apiKey, baseURL);
  return {
    writer: {
      provider,
      model,
      write: async (request) => {
        const { value, tokens } = await ask(writePrompt(request), COPY_SHAPE, model);
        return { copy: value, tokens };
      },
      rewrite: async (request) => {
        const { value, tokens } = await ask(rewritePrompt(request), PART_SHAPE, model);
        return { segment: value, tokens };
      },
    },
    reader: readerModel
      ? {
          model: readerModel,
          read: async (request) => {
            const { value, tokens } = await ask(readerPrompt(request), WRONG_SHAPE, readerModel);
            return { wrong: value.wrong, tokens };
          },
        }
      : undefined,
  };
}
