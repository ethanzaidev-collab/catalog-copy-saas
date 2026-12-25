/** Starts the payment stand-in. Not needed when a Stripe test key is set. */
import { STANDIN_KEY, env } from "../server/env";
import { StandIn } from "./payments";

const { payments, appUrl } = env();
if (!payments.standIn) {
  console.log("a Stripe test key is set, so the payment stand-in is not needed");
  // Stays alive: scripts/dev.ts stops everything when one part ends.
  setInterval(() => {}, 1 << 30);
} else {
  const standIn = new StandIn({
    key: STANDIN_KEY,
    webhookUrl: process.env.PAYMENTS_WEBHOOK_URL ?? `${appUrl.replace("localhost", "127.0.0.1")}/api/webhooks/payments`,
    webhookSecret: payments.webhookSecret,
    file: process.env.PAYMENTS_FILE ?? ".data/payments.json",
    log: console.log,
  });
  const port = Number(process.env.PAYMENTS_PORT ?? (payments.standIn.port || 80));
  await standIn.listen(port, process.env.STANDIN_BIND ?? "127.0.0.1");
  console.log(`payment stand-in on http://localhost:${port}`);
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void standIn.close().then(() => process.exit(0)));
}
