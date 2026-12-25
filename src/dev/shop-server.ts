/** Starts the shop stand-in. */
import { env } from "../server/env";
import { Shop } from "./shop";

const { url, token } = env().shop;
const shop = new Shop(token);
const port = Number(process.env.SHOP_PORT ?? (url.port || 80));
await shop.listen(port, process.env.STANDIN_BIND ?? "127.0.0.1");
console.log(`test shop on http://localhost:${port}`);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void shop.close().then(() => process.exit(0)));
