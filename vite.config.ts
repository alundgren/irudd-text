import { defineConfig } from "vite-plus";
import { availableParallelism } from "node:os";

export default defineConfig({
  fmt: {
    ignorePatterns: ["docs/architecture-review.html"],
  },
  lint: {
    ignorePatterns: ["docs/architecture-review.html", "spikes/**"],
    rules: {
      "typescript/no-explicit-any": "error",
    },
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: false,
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
    reporters: ["minimal"],
    include: ["tests/**/*.test.ts"],
  },
  run: { cache: false },
});
