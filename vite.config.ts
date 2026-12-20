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
      {
        files: ["packages/editor-view/**", "apps/desktop/src/renderer/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["electron", "node:*"],
                  message:
                    "Browser and renderer modules must not import Electron or Node built-ins; route privileged capabilities through ipc.contract.ts.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["**/index.ts"],
        rules: {
          "guardrails/barrel-only": "error",
        },
      },
      {
        files: ["**/*.contract.ts"],
        rules: {
          "guardrails/contract-only": "error",
        },
      },
      {
        files: ["**/*.service.ts"],
        rules: {
          "guardrails/no-dom-globals": "error",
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
