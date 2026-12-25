/**
 * Bundles what runs next to the web server for the container image: the worker, the migrations and the stand-ins.
 * Each becomes one file, so the image needs neither TypeScript nor the full node_modules.
 */
import { build } from "esbuild";
import { cpSync } from "node:fs";

await build({
  entryPoints: {
    worker: "src/worker/main.ts",
    migrate: "db/migrate.ts",
    mailbox: "src/dev/mailbox.ts",
    payments: "src/dev/payments-server.ts",
    shop: "src/dev/shop-server.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  // Resolves "server-only" to nothing, as Next.js does on the server.
  conditions: ["react-server"],
  external: ["pg-native"],
  // Some packages are CommonJS and call require() for Node.js's own modules.
  banner: { js: 'import { createRequire as $createRequire } from "node:module"; const require = $createRequire(import.meta.url);' },
  logLevel: "info",
});
cpSync("db/migrations", "dist/migrations", { recursive: true });
