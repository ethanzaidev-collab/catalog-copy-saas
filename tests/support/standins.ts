/** Runs before each file of database tests: a payment provider and a shop of its own, on free ports. */
import { afterAll } from "vitest";
import { StandIn } from "@/dev/payments";
import { Shop } from "@/dev/shop";
import { closeOperatorDatabase } from "@/server/operator-db";

export const provider = new StandIn({ key: "sk_test_localstandin", webhookUrl: "http://127.0.0.1:9/", webhookSecret: process.env.STRIPE_WEBHOOK_SECRET! });
// Tests hand the events over themselves, in the order they want.
provider.delivering = false;
export const shop = new Shop("test-token");

process.env.PAYMENTS_STANDIN_URL = `http://127.0.0.1:${await provider.listen(0)}`;
process.env.SHOP_URL = `http://127.0.0.1:${await shop.listen(0)}`;
process.env.SHOP_TOKEN = "test-token";

afterAll(async () => {
  await provider.close();
  await shop.close();
  await closeOperatorDatabase();
});
