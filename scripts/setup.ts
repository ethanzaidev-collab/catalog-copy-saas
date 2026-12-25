/** First run: writes a local .env with random secrets, starts PostgreSQL and creates the schema. Later runs add what is new. */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { migrate } from "../db/migrate";

const secret = (bytes: number) => randomBytes(bytes).toString("hex");
const example = readFileSync(".env.example", "utf8")
  .replaceAll("APP_DB_PASSWORD", secret(16))
  .replaceAll("AUTH_DB_PASSWORD", secret(16))
  .replaceAll("OPERATOR_DB_PASSWORD", secret(16))
  .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secret(32)}`)
  .replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, `STRIPE_WEBHOOK_SECRET=whsec_${secret(24)}`);

if (existsSync(".env")) {
  // Nothing that is there is changed. Settings that came with a newer version are added at the end.
  const has = new Set([...readFileSync(".env", "utf8").matchAll(/^\s*([A-Z_]+)=/gm)].map((match) => match[1]));
  const missing = example.split("\n").filter((line) => /^[A-Z_]+=/.test(line) && !has.has(line.split("=")[0]!));
  if (missing.length > 0) appendFileSync(".env", `\n# Added by npm run setup\n${missing.join("\n")}\n`);
  console.log(missing.length > 0 ? `.env: added ${missing.map((line) => line.split("=")[0]).join(", ")}` : ".env is complete, leaving it as it is");
} else {
  writeFileSync(".env", example, { mode: 0o600 });
  console.log("wrote .env with random local passwords");
}
process.loadEnvFile(".env");

if (!process.argv.includes("--no-docker")) {
  execFileSync("docker", ["compose", "up", "-d", "--wait", "db"], { stdio: "inherit" });
}

await migrate({
  adminUrl: process.env.DATABASE_ADMIN_URL!,
  appUrl: process.env.DATABASE_URL!,
  authUrl: process.env.AUTH_DATABASE_URL!,
  operatorUrl: process.env.OPERATOR_DATABASE_URL!,
  log: console.log,
});
console.log("\nReady. Start everything with: npm run dev");
