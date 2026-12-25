/** npm run plan login | status | models | logout | start. See plan.ts for what this is and is not for. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { NO_KEY, PlanError, Session, USAGE } from "./plan";

const session = new Session();

/** Quietly does nothing where there is no desktop: the address is printed as well. */
function open(url: string): void {
  const [command, ...before] = process.platform === "darwin" ? ["open"] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : ["xdg-open"];
  spawn(command!, [...before, url], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

const commands: Record<string, () => Promise<void>> = {
  async login() {
    const lines = createInterface({ input: process.stdin });
    try {
      await session.login({ open, say: console.log, lines });
    } finally {
      lines.close();
    }
    console.log(`Signed in. Copy will be written by ${await session.model()} on your plan.\nWhat the app uses: ${USAGE}\nStart the app with: npm run build && npm run plan start`);
  },
  async status() {
    const saved = await session.read();
    console.log(saved?.tokens ? `Signed in. Model: ${process.env.CHATGPT_MODEL ?? saved.model ?? "chosen at the first use"}` : "Not signed in.");
  },
  async models() {
    console.log((await session.models()).join("\n"));
  },
  async logout() {
    console.log((await session.logout()) ? "Signed out." : `Signed out here, but OpenAI did not confirm it. You can also disconnect the app at ${USAGE}`);
  },
  /** The built app as `npm start` runs it, on this machine only, with another worker. */
  async start() {
    if (!existsSync(".next/BUILD_ID")) throw new PlanError("The app is not built yet. Run `npm run build` first.");
    await session.token();
    // What is set here wins over .env. The pages only want to know that a model writes, and which.
    Object.assign(process.env, { LLM_PROVIDER: "openai", OPENAI_API_KEY: NO_KEY, OPENAI_MODEL: await session.model() });
    process.argv.push("--built", "--worker=tools/chatgpt-plan/worker.ts");
    await import("../../scripts/dev");
  },
};

const command = commands[process.argv[2] ?? ""];
if (!command) {
  console.error(`Usage: npm run plan ${Object.keys(commands).join(" | ")}`);
  process.exitCode = 1;
} else {
  await command().catch((error: unknown) => {
    if (!(error instanceof PlanError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  });
}
