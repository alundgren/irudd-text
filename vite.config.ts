import { defineConfig } from "vite-plus";
import { availableParallelism } from "node:os";

export default defineConfig({
  fmt: {
    ignorePatterns: ["docs/architecture-review.html", "**/dist/**"],
  },
  lint: {
    ignorePatterns: ["docs/architecture-review.html", "spikes/**", "**/dist/**"],
    jsPlugins: [{ name: "guardrails", specifier: "./tools/lint-guardrails.ts" }],
    rules: {
      "guardrails/no-comments": "error",
      "typescript/no-explicit-any": "error",
      "no-console": "error",
      "no-unused-vars": "error",
      eqeqeq: "error",
      complexity: ["error", { max: 15 }],
      "max-lines-per-function": ["error", { max: 150, skipBlankLines: true }],
      "max-lines": ["error", { max: 600, skipBlankLines: true }],
    },
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: true,
    },
    overrides: [
      {
        files: ["packages/core/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: [
                    "node:*",
                    "effect",
                    "effect/*",
                    "@effect/*",
                    "react",
                    "react-dom",
                    "electron",
                    "@ui-sdk/*",
                  ],
                  message:
                    "packages/core stays zero-dependency pure TypeScript so it runs identically in Node and Chromium.",
                },
              ],
            },
          ],
        },
      },
    ],
  },
  test: {
    maxWorkers: Math.min(4, Math.max(2, availableParallelism())),
    testTimeout: 30_000,
    reporters: ["dot"],
    silent: "passed-only",
    include: ["tests/**/*.test.ts"],
  },
  run: { cache: false },
});
