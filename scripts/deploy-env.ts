/** Writes deploy/.env with random secrets. Never changes one that is there. */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync("deploy/.env")) {
  console.log("deploy/.env is there already, leaving it as it is");
} else {
  const text = readFileSync("deploy/.env.example", "utf8").replace(/^([A-Z_]+=.*?)RANDOM$/gm, (_, start: string) => start + randomBytes(24).toString("hex"));
  writeFileSync("deploy/.env", text, { mode: 0o600 });
  console.log("wrote deploy/.env with random secrets");
}
