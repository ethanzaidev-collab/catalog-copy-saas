/**
 * Stands in for the admin side of a shop. It takes copy for one product at a time and shows what it has, so
 * that handing over can be seen without a real shop account. Everything is kept in memory.
 *
 *   PUT  /api/products/:sku/copy   with "Authorization: Bearer <SHOP_TOKEN>"
 *   GET  /                         the products as the shop has them
 *
 * To see how failures are handled: a SKU that contains REFUSE is turned down, and the first two requests for one
 * that contains FLAKY get a 503.
 */
import { createServer, type Server } from "node:http";

interface Listing {
  title: string;
  bullets: string[];
  description: string;
  writtenByAi: Record<string, boolean>;
  times: number;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);

export class Shop {
  readonly listings = new Map<string, Listing>();
  private readonly stumbles = new Map<string, number>();
  private readonly server: Server;

  constructor(private readonly token: string) {
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += (chunk as Buffer).length;
        if (size > 200_000) return void response.writeHead(413).end();
        chunks.push(chunk as Buffer);
      }
      const answer = (status: number, body: object) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      const url = new URL(request.url ?? "/", "http://shop");
      const sku = /^\/api\/products\/([^/]+)\/copy$/.exec(url.pathname)?.[1];
      if (sku && request.method === "PUT") {
        if (request.headers.authorization !== `Bearer ${this.token}`) return void answer(401, { message: "Wrong token." });
        const { status, message } = this.put(decodeURIComponent(sku), Buffer.concat(chunks).toString("utf8"));
        return void answer(status, { message });
      }
      if (url.pathname === "/listings.json") return void answer(200, Object.fromEntries(this.listings));
      if (url.pathname !== "/" || request.method !== "GET") return void answer(404, { message: "Not found." });
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" }).end(this.page());
    });
  }

  private put(sku: string, body: string): { status: number; message: string } {
    if (sku.includes("REFUSE")) return { status: 422, message: "This product is locked in the shop." };
    if (sku.includes("FLAKY")) {
      const times = (this.stumbles.get(sku) ?? 0) + 1;
      this.stumbles.set(sku, times);
      if (times <= 2) return { status: 503, message: "Busy." };
    }
    try {
      const { title, bullets, description, writtenByAi } = JSON.parse(body) as Listing;
      if (typeof title !== "string" || !Array.isArray(bullets) || typeof description !== "string") throw new Error("shape");
      this.listings.set(sku, { title, bullets: bullets.map(String), description, writtenByAi, times: (this.listings.get(sku)?.times ?? 0) + 1 });
      return { status: 200, message: "ok" };
    } catch {
      return { status: 400, message: "This is not product copy." };
    }
  }

  private page(): string {
    const rows = [...this.listings].sort(([a], [b]) => a.localeCompare(b));
    const list = rows
      .map(([sku, item]) => `<article><p class="sku">${escape(sku)}</p><h2>${escape(item.title)}</h2><ul>${item.bullets.map((bullet) => `<li>${escape(bullet)}</li>`).join("")}</ul><p>${escape(item.description)}</p></article>`)
      .join("");
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Local test shop</title><style>
body{margin:0;background:#fff;color:#1d1d1b;font:16px/1.5 "Helvetica Neue",Arial,sans-serif}.note{background:#ffe9a8;padding:.6rem 1.25rem;border-bottom:1px solid #d9bd62}
main{max-width:60rem;margin:2rem auto;padding:0 1.25rem}h1{font-size:1.6rem}article{border-top:1px solid #d8d6cf;padding:1rem 0}h2{font-size:1.1rem;margin:0}.sku{color:#5d5c57;margin:0}ul{margin:.4rem 0;padding-left:1.2rem}
</style><div class="note">Local test shop. It shows what Factseam handed over and belongs to no real shop.</div><main><h1>${rows.length} ${rows.length === 1 ? "product" : "products"}</h1>${list || "<p>Nothing has arrived yet.</p>"}</main></html>`;
  }

  async listen(port: number, host = "127.0.0.1"): Promise<number> {
    await new Promise<void>((resolve, reject) => this.server.once("error", reject).listen(port, host, resolve));
    const address = this.server.address();
    return typeof address === "object" && address ? address.port : port;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}
