import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/preload"),
    emptyOutDir: true,
    target: "node22",
    lib: {
      entry: path.resolve(import.meta.dirname, "src/preload/preload.ts"),
      formats: ["cjs"],
      fileName: () => "preload.cjs",
    },
    rolldownOptions: {
      external: ["electron"],
    },
  },
});
