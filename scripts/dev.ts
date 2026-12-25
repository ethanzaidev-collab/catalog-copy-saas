/** Starts the web app, the worker and the local mailbox together, and stops them together. */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".env")) {
  console.error("There is no .env yet. Run `npm run setup` first.");
  process.exit(1);
}
const built = process.argv.includes("--built");
/** tools/chatgpt-plan brings a worker of its own. */
const worker = process.argv.find((argument) => argument.startsWith("--worker="))?.slice("--worker=".length) ?? "src/worker/main.ts";
const node = (...args: string[]) => ["--env-file=.env", "--import", "tsx", "--conditions=react-server", ...args];
const parts: [string, string[]][] = [
  ["mailbox", node("src/dev/mailbox.ts")],
  ["payments", node("src/dev/payments-server.ts")],
  ["shop", node("src/dev/shop-server.ts")],
  ["worker", node(worker)],
  ["web", ["node_modules/next/dist/bin/next", built ? "start" : "dev", "-p", "8250", "-H", "127.0.0.1"]],
];

const running: ChildProcess[] = [];
let stopping = false;
function stopAll(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of running) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 1500);
}
for (const [name, args] of parts) {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  running.push(child);
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (text: string) => {
      for (const line of text.split("\n")) if (line.trim()) console.log(`${name.padEnd(9)}${line}`);
    });
  }
  child.on("exit", (code) => {
    if (!stopping) console.error(`${name} stopped. Stopping the rest.`);
    stopAll(code ?? 1);
  });
}
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
