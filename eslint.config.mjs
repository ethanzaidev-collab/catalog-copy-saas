import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

export default defineConfig([
  ...next,
  ...typescript,
  { rules: { "no-console": "off", "@typescript-eslint/no-explicit-any": "error", eqeqeq: "error" } },
  globalIgnores([".next/**", "node_modules/**", "next-env.d.ts", "playwright-report/**", "test-results/**", ".data/**", "dist/**"]),
]);
