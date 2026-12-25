/** A database of its own for each kind of test, next to the development one. Never touches a database not named *_test. */
import { existsSync } from "node:fs";
import pg from "pg";
import { migrate } from "../../db/migrate";

export const E2E_DATABASE = "factseam_e2e_test";

function urlFor(variable: string, name: string): string {
  if (!process.env.DATABASE_ADMIN_URL && existsSync(".env")) process.loadEnvFile(".env");
  const value = process.env[variable];
  if (!value) throw new Error(`${variable} is not set. Run \`npm run setup\` first.`);
  const url = new URL(value);
  url.pathname = `/${name}`;
  return url.toString();
}

export const e2eDatabase = () => urlFor("DATABASE_ADMIN_URL", E2E_DATABASE);

export async function prepareDatabase(name: string): Promise<Record<string, string>> {
  if (!name.endsWith("_test")) throw new Error("test databases are named *_test");
  const urls = {
    DATABASE_ADMIN_URL: urlFor("DATABASE_ADMIN_URL", name),
    DATABASE_URL: urlFor("DATABASE_URL", name),
    AUTH_DATABASE_URL: urlFor("AUTH_DATABASE_URL", name),
    OPERATOR_DATABASE_URL: urlFor("OPERATOR_DATABASE_URL", name),
  };

  const admin = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${admin.escapeIdentifier(name)} with (force)`);
  await admin.query(`create database ${admin.escapeIdentifier(name)}`);
  await admin.end();
  await migrate({ adminUrl: urls.DATABASE_ADMIN_URL, appUrl: urls.DATABASE_URL, authUrl: urls.AUTH_DATABASE_URL, operatorUrl: urls.OPERATOR_DATABASE_URL });
  return {
    ...urls,
    BETTER_AUTH_SECRET: "only-for-tests-0123456789-abcdefghijklmnop",
    LLM_PROVIDER: "offline",
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    STRIPE_SECRET_KEY: "",
    STRIPE_WEBHOOK_SECRET: "whsec_only_for_tests_0123456789",
    OPERATOR_EMAILS: "operator@factseam.example",
  };
}
