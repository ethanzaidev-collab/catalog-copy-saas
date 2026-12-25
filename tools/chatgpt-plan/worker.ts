/** The app's own worker, with the ChatGPT plan in the place of an API key. Started by `npm run plan start`. */
import { modelsFromAsk } from "@/core/writer/ask";
import { env } from "@/server/env";
import { runWorker } from "@/worker/run";
import { askOnPlan, Session } from "./plan";

const { llm } = env();
if (llm.provider === "offline") throw new Error("Start this with `npm run plan start`.");
runWorker(modelsFromAsk(askOnPlan(new Session()), llm));
