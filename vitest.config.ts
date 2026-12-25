import path from "node:path";
import { defineConfig } from "vitest/config";

const alias = {
  "@": path.resolve(import.meta.dirname, "src"),
  // Next.js resolves this marker itself; outside Next.js it is an empty module.
  "server-only": path.resolve(import.meta.dirname, "tests/support/empty.ts"),
};

const unit = { resolve: { alias }, test: { name: "unit", include: ["tests/unit/**/*.test.{ts,tsx}"], testTimeout: 30_000 } };
const db = {
  resolve: { alias },
  test: {
    name: "db",
    include: ["tests/db/**/*.test.ts"],
    globalSetup: ["tests/support/database.ts"],
    setupFiles: ["tests/support/standins.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
  },
};
/** Needs stripe-mock running (see compose.yaml), so it has a command of its own: `npm run test:contract`. */
const contract = { resolve: { alias }, test: { name: "contract", include: ["tests/contract/**/*.test.ts"] } };

export default defineConfig(({ mode }) => ({ test: { projects: mode === "contract" ? [contract] : [unit, db] } }));
