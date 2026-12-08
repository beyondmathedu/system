import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { requireClockOverride } from "./eslint-rules/require-clock-override.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Time-bomb guard: tests calling clock-dependent grade helpers must pin
  // `todayOverride`, otherwise they break when the calendar rolls past the
  // 1 Sept academic-year promotion boundary.
  {
    files: ["src/**/*.test.ts"],
    plugins: {
      "clock-override": { rules: { "require-clock-override": requireClockOverride } },
    },
    rules: {
      "clock-override/require-clock-override": "error",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "scripts/**",
  ]),
]);

export default eslintConfig;
