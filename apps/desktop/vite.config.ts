import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

const DESKTOP_ROOT = import.meta.dirname;

export default defineConfig({
  root: path.resolve(DESKTOP_ROOT, "src/renderer"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: path.resolve(DESKTOP_ROOT, "dist/renderer"),
    emptyOutDir: true,
    target: "chrome140",
    assetsInlineLimit: 0,
  },
  pack: [
    {
      entry: { main: "src/main/main.ts" },
      outDir: "dist/main",
      clean: true,
      minify: true,
      format: "esm",
      target: "node24",
      platform: "node",
      deps: { alwaysBundle: [/.*/], neverBundle: ["electron"] },
      outExtensions: () => ({ js: ".mjs" }),
    },
    {
      entry: { preload: "src/preload/preload.ts" },
      outDir: "dist/preload",
      clean: true,
      minify: true,
      format: "cjs",
      target: "node24",
      platform: "node",
      deps: { alwaysBundle: [/.*/], neverBundle: ["electron"] },
      outExtensions: () => ({ js: ".cjs" }),
    },
    {
      entry: { "authority-daemon": "../../packages/authority/src/bin/authority-daemon.ts" },
      outDir: "dist/daemon",
      clean: true,
      minify: true,
      format: "esm",
      target: "node24",
      platform: "node",
      deps: { alwaysBundle: [/.*/] },
      outExtensions: () => ({ js: ".mjs" }),
    },
    {
      entry: {
        "mcp-shim": "../../packages/mcp-bridge/src/bin/mcp-shim.ts",
        "mcp-server": "../../packages/mcp-bridge/src/bin/mcp-server.ts",
      },
      outDir: "dist/mcp",
      clean: true,
      minify: true,
      format: "esm",
      target: "node24",
      platform: "node",
      deps: { alwaysBundle: [/.*/] },
      outExtensions: () => ({ js: ".mjs" }),
    },
  ],
});
