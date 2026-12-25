import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { E2E_DATABASE, prepareDatabase } from "../support/test-env";

if (!existsSync(".next/BUILD_ID")) {
  console.error("There is no production build. Run `npm run build` first.");
  process.exit(1);
}
const taken = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer().once("error", () => resolve(true)).listen(port, "127.0.0.1", () => probe.close(() => resolve(false)));
  });
if ((await Promise.all([8254, 8255].map(taken))).includes(true)) {
  console.error("Port 8254 or 8255 is in use. Stop `npm run dev` first: these tests bring their own payment and shop stand-ins.");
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
  PAYMENTS_STANDIN_URL: "http://127.0.0.1:8254",
  // Kept in memory: each run starts without customers.
  PAYMENTS_FILE: "",
  SHOP_URL: "http://127.0.0.1:8255",
};
const tsx = ["--import", "tsx", "--conditions=react-server"];
const children = [
  [...tsx, "src/dev/mailbox.ts"],
  [...tsx, "src/dev/payments-server.ts"],
  [...tsx, "src/dev/shop-server.ts"],
  [...tsx, "src/worker/main.ts"],
  ["node_modules/next/dist/bin/next", "start", "-p", "8257", "-H", "127.0.0.1"],
].map((args) => spawn(process.execPath, args, { env, stdio: "inherit" }));

const stop = () => {
  for (const child of children) child.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
