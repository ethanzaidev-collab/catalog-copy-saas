import { env } from "./server/env";

/** A wrong setting, above all a live payment key, stops the server here with a plain message. */
try {
  env();
} catch (error) {
  console.error(`\n${(error as Error).message}\n`);
  process.exit(1);
}
