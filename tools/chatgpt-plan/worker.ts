/** The app's own worker, with the ChatGPT plan in the place of an API key. Started by `npm run plan start`. */
import { modelsFromAsk } from "@/core/writer/ask";
import { env } from "@/server/env";
import { runWorker } from "@/worker/run";
import { askOnPlan, NO_KEY, Session } from "./plan";

const { llm } = env();
// Any other setting would send the model names of an API key to the plan.
if (llm.provider !== "openai" || llm.apiKey !== NO_KEY) throw new Error("Start this with `npm run plan start`.");
runWorker(modelsFromAsk(askOnPlan(new Session()), llm));
