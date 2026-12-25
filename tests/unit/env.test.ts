import { describe, expect, test } from "vitest";
import { ConfigError, readEnv } from "@/server/env";

const good = {
  DATABASE_URL: "postgresql://a:b@localhost/x",
  AUTH_DATABASE_URL: "postgresql://a:b@localhost/x",
  BETTER_AUTH_SECRET: "0123456789abcdef0123456789abcdef",
};
const problem = (extra: Record<string, string>) => {
  try {
    readEnv({ ...good, ...extra });
    return "";
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
};

describe("live payment keys", () => {
  // Put together here, so that no string in the repository looks like a real key.
  const live = ["sk", "rk", "pk", "sk_org"].map((kind) => `${kind}_${"live"}_51Abc`);

  test.each(live)("%s stops the start, whatever the variable is called", (key) => {
    for (const name of ["STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "SOMETHING_ELSE", "OPENAI_API_KEY"]) {
      const message = problem({ [name]: key });
      expect(message).toContain(name);
      expect(message).toMatch(/live payment key/);
      expect(message, "the message must not repeat the key").not.toContain(key);
    }
  });

  test.each([live[0]!.toUpperCase(), ` ${live[0]} `, `"${live[0]}"`, `prefix:${live[1]}`])("a disguised one is found too: %s", (key) => {
    expect(problem({ ANYTHING: key })).toMatch(/live payment key/);
  });

  test("a key that is not clearly a test key is refused as well", () => {
    for (const key of ["sk_new_format_123", "whatever", "pk_test_123", "sk_org_test_123", "sk_test_"]) {
      expect(problem({ STRIPE_SECRET_KEY: key }), key).toMatch(/not a test-mode key/);
    }
  });

  test("test keys and no key are fine", () => {
    for (const key of ["sk_test_abc123", "rk_test_abc123", ""]) expect(problem({ STRIPE_SECRET_KEY: key }), key).toBe("");
  });
});

describe("mail", () => {
  test("goes to this machine unless that is changed on purpose", () => {
    expect(problem({ SMTP_HOST: "smtp.mail.example" })).toMatch(/not this machine/);
    expect(problem({ SMTP_HOST: "smtp.mail.example", SMTP_ALLOW_REMOTE: "1" })).toBe("");
  });
});

describe("model", () => {
  const llm = (extra: Record<string, string>) => readEnv({ ...good, ...extra }).llm;
  test("offline without a key, and it says why", () => {
    expect(llm({})).toEqual({ provider: "offline", reason: "no API key is set" });
    expect(llm({ LLM_PROVIDER: "offline", OPENAI_API_KEY: "k" }).provider).toBe("offline");
  });
  test("a key needs a model name; nothing is guessed", () => {
    expect(problem({ ANTHROPIC_API_KEY: "k" })).toMatch(/ANTHROPIC_MODEL is empty/);
    expect(problem({ LLM_PROVIDER: "openai" })).toMatch(/OPENAI_API_KEY is empty/);
    expect(llm({ OPENAI_API_KEY: "k", OPENAI_MODEL: "m" })).toMatchObject({ provider: "openai", model: "m" });
  });
});

test("a missing setting is named", () => {
  expect(() => readEnv({})).toThrow(/DATABASE_URL/);
  expect(problem({ BETTER_AUTH_SECRET: "short" })).toMatch(/at least 32/);
});
