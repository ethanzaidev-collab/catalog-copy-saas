/** Creates the products and prices in Stripe's test mode, once. The app finds them by their lookup keys. */
import { PLANS } from "../src/core/plans";
import { readEnv } from "../src/server/env";
import { buildStripe } from "../src/server/payments";

const { payments } = readEnv(process.env);
if (payments.standIn) {
  console.log("No Stripe test key is set. The stand-in brings its own prices, so there is nothing to do.");
  process.exit(0);
}
const stripe = buildStripe(payments);
for (const plan of Object.values(PLANS)) {
  if (!plan.lookupKey) continue;
  const { data } = await stripe.prices.list({ lookup_keys: [plan.lookupKey], limit: 1 });
  if (data[0]) {
    console.log(`${plan.name}: ${data[0].id} is there already`);
    continue;
  }
  const price = await stripe.prices.create({
    currency: "usd",
    unit_amount: plan.price,
    recurring: { interval: "month" },
    lookup_key: plan.lookupKey,
    product_data: { name: `Factseam ${plan.name}` },
  });
  console.log(`${plan.name}: created ${price.id}`);
}
