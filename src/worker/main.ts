import { env } from "@/server/env";
import { modelsFor } from "@/server/llm";
import { runWorker } from "./run";

runWorker(modelsFor(env().llm));
