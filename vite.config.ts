import { defineConfig } from "vite-plus";
import { availableParallelism } from "node:os";

interface RestrictedImportPattern {
  group: string[];
  message: string;
  allowTypeImports?: boolean;
}

const AUTHORITY_PACKAGE = ["@irudd-text/authority", "@irudd-text/authority/*"];
const EDITOR_VIEW_PACKAGE = ["@irudd-text/editor-view", "@irudd-text/editor-view/*"];
const MCP_BRIDGE_PACKAGE = ["@irudd-text/mcp-bridge", "@irudd-text/mcp-bridge/*"];
const DESKTOP_PACKAGE = ["@irudd-text/desktop", "@irudd-text/desktop/*"];

const BROWSER_PRIVILEGED_IMPORTS: RestrictedImportPattern = {
  group: ["electron", "node:*"],
  message:
    "Browser and renderer modules must not import Electron or Node built-ins; route privileged capabilities through ipc.contract.ts.",
};

const CROSS_PACKAGE_RELATIVE_PATHS: RestrictedImportPattern = {
  group: [
    "**/core/src/**",
    "**/authority/src/**",
    "**/editor-view/src/**",
    "**/mcp-bridge/src/**",
    "**/desktop/src/**",
  ],
  message:
    "Import another workspace package by its package name so the layer rules can see the dependency.",
};

const SIMULATION_IMPORTS: RestrictedImportPattern = {
  group: ["@irudd-text/simulation", "@irudd-text/simulation/*", "**/simulation/**"],
  message:
    "Product code must not import the simulation. The simulation hosts the product for tests, never the other way round.",
};

const RELATIVE_PATHS_INTO_PRODUCT: RestrictedImportPattern = {
  group: ["**/packages/**", "**/apps/**"],
  message:
    "Import a workspace package by its package name so the layer rules can see the dependency.",
};

const PARTS_THE_SIMULATION_DOES_NOT_HOST: RestrictedImportPattern = {
  group: [
    "electron",
    "@irudd-text/desktop/src/main/**",
    "@irudd-text/desktop/src/preload/**",
    "**/tests/**",
  ],
  message:
    "The simulation hosts the authority, the editor view and the renderer's window logic in one Node process. Electron, the desktop main and preload processes, and test files stay out.",
};

type ImportRule = ["error", { patterns: RestrictedImportPattern[] }];

function layerImportRule(forbidden: readonly RestrictedImportPattern[]): ImportRule {
  return ["error", { patterns: [...forbidden, CROSS_PACKAGE_RELATIVE_PATHS, SIMULATION_IMPORTS] }];
}

function simulationImportRule(forbidden: readonly RestrictedImportPattern[]): ImportRule {
  return [
    "error",
    { patterns: [...forbidden, PARTS_THE_SIMULATION_DOES_NOT_HOST, RELATIVE_PATHS_INTO_PRODUCT] },
  ];
}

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
        files: ["packages/**", "apps/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
            {
              group: ["@irudd-text/*"],
              message:
                "This folder has no layer rule yet. Add one in vite.config.ts that lists the workspace packages it may import.",
            },
          ]),
        },
      },
      {
        files: ["packages/core/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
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
                "@irudd-text/*",
              ],
              message:
                "packages/core stays zero-dependency pure TypeScript so it runs identically in Node and Chromium.",
            },
          ]),
        },
      },
      {
        files: ["packages/authority/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
            {
              group: [
                "electron",
                ...EDITOR_VIEW_PACKAGE,
                ...MCP_BRIDGE_PACKAGE,
                ...DESKTOP_PACKAGE,
              ],
              message:
                "The authority stays headless and depends only on the pure core: no Electron, editor view, agent bridge, or host shell imports.",
            },
          ]),
        },
      },
      {
        files: ["packages/mcp-bridge/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
            {
              group: ["electron", ...EDITOR_VIEW_PACKAGE, ...DESKTOP_PACKAGE],
              message:
                "The agent bridge stays headless: no Electron, editor view, or host shell imports.",
            },
          ]),
        },
      },
      {
        files: ["packages/editor-view/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
            BROWSER_PRIVILEGED_IMPORTS,
            {
              group: [...AUTHORITY_PACKAGE, ...MCP_BRIDGE_PACKAGE, ...DESKTOP_PACKAGE],
              message:
                "The editor view depends only on the pure core; a host shell connects it to the authority.",
            },
          ]),
        },
      },
      {
        files: ["apps/desktop/src/renderer/**", "apps/desktop/src/*.contract.ts"],
        rules: {
          "no-restricted-imports": layerImportRule([
            BROWSER_PRIVILEGED_IMPORTS,
            {
              group: AUTHORITY_PACKAGE,
              allowTypeImports: true,
              message:
                "Renderer code may import authority types only; the authority runs in a Node process and is reached through ipc.contract.ts.",
            },
            {
              group: MCP_BRIDGE_PACKAGE,
              message: "The agent bridge is a separate Node process, not part of the renderer.",
            },
          ]),
        },
      },
      {
        files: ["apps/desktop/src/main/**", "apps/desktop/src/preload/**"],
        rules: {
          "no-restricted-imports": layerImportRule([
            {
              group: [...EDITOR_VIEW_PACKAGE, ...MCP_BRIDGE_PACKAGE],
              message:
                "The Electron main and preload processes have no DOM; the editor view belongs to the renderer.",
            },
          ]),
        },
      },
      {
        files: ["simulation/**"],
        rules: {
          "no-restricted-imports": simulationImportRule([]),
        },
      },
      {
        files: ["simulation/engine/**"],
        rules: {
          "no-restricted-imports": simulationImportRule([
            {
              group: ["@irudd-text/*", "../**", "vite-plus/*"],
              message:
                "The simulation engine knows nothing about irudd-text or the test runner: it only picks seeds, shrinks failing runs and decides what is delivered next.",
            },
          ]),
        },
      },
      {
        files: ["simulation/**/model.ts", "simulation/**/*-model.ts"],
        rules: {
          "no-restricted-imports": simulationImportRule([
            {
              group: ["@irudd-text/*"],
              allowTypeImports: true,
              message:
                "A model says what must be true without running the product's own logic, so it may import product types only.",
            },
            {
              group: ["node:*", "vite-plus/*", "../fakes/**"],
              message:
                "A model is plain bookkeeping: no disk, no clock, no test runner and no stand-ins.",
            },
          ]),
        },
      },
      {
        files: ["tests/**"],
        rules: {
          "guardrails/test-files-only": "error",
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
