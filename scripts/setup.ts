/** First run: writes a local .env with random secrets, starts PostgreSQL and creates the schema. */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { migrate } from "../db/migrate";

const secret = (bytes: number) => randomBytes(bytes).toString("hex");

if (existsSync(".env")) {
  console.log(".env already exists, leaving it as it is");
} else {
  const filled = readFileSync(".env.example", "utf8")
    .replaceAll("APP_DB_PASSWORD", secret(16))
    .replaceAll("AUTH_DB_PASSWORD", secret(16))
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secret(32)}`);
  writeFileSync(".env", filled, { mode: 0o600 });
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
  log: console.log,
});
console.log("\nReady. Start everything with: npm run dev");
