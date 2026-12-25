import { z } from "zod";

/**
 * Every setting the app reads, validated once at startup.
 *
 * Two rules are enforced here and nowhere else, so there is one place to audit:
 *  - a live payment key anywhere in the environment stops the process;
 *  - mail can only go to a server on this machine unless that is changed on purpose.
 *
 * The stand-ins for the payment provider and the shop have to run on this machine too, so a typing mistake
 * cannot send a team's data or a payment somewhere else.
 */

/** Live-mode keys as documented at https://docs.stripe.com/keys (checked 2026-12-25). */
const LIVE_KEY = /(?:sk|rk|pk)_(?:org_)?live_/i;
/** An allow list, not a block list: a key format nobody has heard of yet is refused as well. */
const TEST_SECRET_KEY = /^(?:sk|rk)_test_[A-Za-z0-9]+$/;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

const schema = z.object({
  APP_URL: z.url().default("http://localhost:8250"),
  DATABASE_URL: z.string().min(1, "is missing. Run `npm run setup` first."),
  AUTH_DATABASE_URL: z.string().min(1, "is missing. Run `npm run setup` first."),
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters. Run `npm run setup` first."),
  SMTP_HOST: z.string().default("127.0.0.1"),
  SMTP_PORT: z.coerce.number().int().positive().default(8252),
  SMTP_ALLOW_REMOTE: z.enum(["0", "1"]).default("0"),
  MAIL_FROM: z.string().default("Factseam <no-reply@factseam.example>"),
  LLM_PROVIDER: optional.pipe(z.enum(["anthropic", "openai", "offline"]).optional()),
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: optional,
  OPENAI_API_KEY: optional,
  OPENAI_MODEL: optional,
  /** auto: on when a real model writes. */
  SECOND_READER: z.enum(["auto", "on", "off"]).default("auto"),
  SECOND_READER_MODEL: optional,
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  PAYMENTS_STANDIN_URL: z.url().default("http://127.0.0.1:8254"),
  SHOP_URL: z.url().default("http://127.0.0.1:8255"),
  SHOP_TOKEN: z.string().default("local-shop"),
  OPERATOR_DATABASE_URL: optional,
  OPERATOR_EMAILS: z.string().default(""),
});

export type LlmSetting =
  | { provider: "offline"; reason: string }
  | { provider: "anthropic" | "openai"; apiKey: string; model: string; readerModel: string | undefined };

export interface PaymentSetting {
  secretKey: string;
  webhookSecret: string;
  /** Set when the stand-in on this machine takes the place of the provider. */
  standIn: URL | undefined;
}
/** Accepted by the stand-in and by nobody else. */
export const STANDIN_KEY = "sk_test_localstandin";

export interface Env {
  appUrl: string;
  databaseUrl: string;
  authDatabaseUrl: string;
  authSecret: string;
  smtp: { host: string; port: number; from: string };
  llm: LlmSetting;
  payments: PaymentSetting;
  shop: { url: URL; token: string };
  operator: { databaseUrl: string | undefined; emails: string[] };
}

type Source = Record<string, string | undefined>;

/** Throws when any variable, whatever it is called, holds a live payment key. Never prints the value. */
export function refuseLiveKeys(source: Source): void {
  const names = Object.keys(source).filter((name) => LIVE_KEY.test(source[name] ?? ""));
  if (names.length > 0) {
    throw new ConfigError(
      `Refusing to start: ${names.sort().join(", ")} holds a live payment key. ` +
        "This project only runs in test mode. Remove the key and use a test key, or none.",
    );
  }
}

function llmSetting(values: z.output<typeof schema>): LlmSetting {
  const wanted =
    values.LLM_PROVIDER ??
    (values.ANTHROPIC_API_KEY ? "anthropic" : values.OPENAI_API_KEY ? "openai" : "offline");
  if (wanted === "offline") {
    return {
      provider: "offline",
      reason: values.LLM_PROVIDER === "offline" ? "LLM_PROVIDER is set to offline" : "no API key is set",
    };
  }
  const apiKey = wanted === "anthropic" ? values.ANTHROPIC_API_KEY : values.OPENAI_API_KEY;
  const model = wanted === "anthropic" ? values.ANTHROPIC_MODEL : values.OPENAI_MODEL;
  const prefix = wanted.toUpperCase();
  if (!apiKey) throw new ConfigError(`LLM_PROVIDER is ${wanted}, but ${prefix}_API_KEY is empty.`);
  if (!model) throw new ConfigError(`${prefix}_API_KEY is set, but ${prefix}_MODEL is empty. Name the model to use.`);
  const reads = values.SECOND_READER !== "off";
  return { provider: wanted, apiKey, model, readerModel: reads ? (values.SECOND_READER_MODEL ?? model) : undefined };
}

/** This machine, or a container next to this one: a name without a dot is not an address on the internet. */
function onThisMachine(name: string, value: string): URL {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "http:" || !(LOOPBACK.has(host) || /^[a-z][a-z0-9-]*$/i.test(host))) {
    throw new ConfigError(`Refusing to start: ${name} is ${url.origin}, which is not this machine. Only the local stand-in is supported.`);
  }
  return url;
}

function paymentSetting(values: z.output<typeof schema>): PaymentSetting {
  const { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: webhookSecret } = values;
  if (key && !TEST_SECRET_KEY.test(key)) {
    throw new ConfigError("Refusing to start: STRIPE_SECRET_KEY is not a test-mode key. It must begin with sk_test_ or rk_test_.");
  }
  if (!webhookSecret) throw new ConfigError("STRIPE_WEBHOOK_SECRET is empty. Run `npm run setup`, or copy it from your webhook endpoint.");
  if (!/^whsec_\S{16,}$/.test(webhookSecret)) throw new ConfigError("STRIPE_WEBHOOK_SECRET must begin with whsec_.");
  return key ? { secretKey: key, webhookSecret, standIn: undefined } : { secretKey: STANDIN_KEY, webhookSecret, standIn: onThisMachine("PAYMENTS_STANDIN_URL", values.PAYMENTS_STANDIN_URL) };
}

export function readEnv(source: Source): Env {
  refuseLiveKeys(source);

  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw new ConfigError(`Invalid configuration:\n  ${problems.join("\n  ")}`);
  }
  const values = parsed.data;

  if (!LOOPBACK.has(values.SMTP_HOST) && values.SMTP_ALLOW_REMOTE !== "1") {
    throw new ConfigError(
      `Refusing to start: SMTP_HOST is ${values.SMTP_HOST}, which is not this machine. ` +
        "Set SMTP_ALLOW_REMOTE=1 if real mail should be sent.",
    );
  }

  return {
    appUrl: new URL(values.APP_URL).origin,
    databaseUrl: values.DATABASE_URL,
    authDatabaseUrl: values.AUTH_DATABASE_URL,
    authSecret: values.BETTER_AUTH_SECRET,
    smtp: { host: values.SMTP_HOST, port: values.SMTP_PORT, from: values.MAIL_FROM },
    llm: llmSetting(values),
    payments: paymentSetting(values),
    shop: { url: onThisMachine("SHOP_URL", values.SHOP_URL), token: values.SHOP_TOKEN },
    operator: {
      databaseUrl: values.OPERATOR_DATABASE_URL,
      emails: values.OPERATOR_EMAILS.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean),
    },
  };
}

let cached: Env | undefined;
export function env(): Env {
  cached ??= readEnv(process.env);
  return cached;
}
