import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { E2E_DATABASE, prepareDatabase } from "../support/test-env";

if (!existsSync(".next/BUILD_ID")) {
  console.error("There is no production build. Run `npm run build` first.");
  process.exit(1);
}
const env = {
  ...process.env,
  ...(await prepareDatabase(E2E_DATABASE)),
  APP_URL: "http://localhost:8257",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "8259",
  MAILBOX_SMTP_PORT: "8259",
  MAILBOX_HTTP_PORT: "8258",
};
const tsx = ["--import", "tsx", "--conditions=react-server"];
const children = [
  [...tsx, "src/dev/mailbox.ts"],
  [...tsx, "src/worker/main.ts"],
  ["node_modules/next/dist/bin/next", "start", "-p", "8257", "-H", "127.0.0.1"],
].map((args) => spawn(process.execPath, args, { env, stdio: "inherit" }));

const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
