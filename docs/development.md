# Development

Exact runtime, package manager, and dependency versions are pinned in
[package.json](../package.json) and [pnpm-workspace.yaml](../pnpm-workspace.yaml).
Treat those files—not prose documentation—as the source of truth for versions.

## Prerequisites

- **Vite+ (`vp`)** on `PATH`
- **Node.js** and **pnpm** (matched to `devEngines` in `package.json`)
- **`git`** and **ripgrep (`rg`)** on `PATH` (used by workspace discovery and
  content search)

## Common commands

Run commands through `vp` so formatting, linting, typechecking, and tests use
the workspace's pinned toolchain:

| Command        | What it runs                                                                  |
| -------------- | ----------------------------------------------------------------------------- |
| `vp install`   | Install workspace dependencies from `pnpm-lock.yaml`                          |
| `vp run ready` | Full pre-push gate: format check, type-aware lint + typecheck, and test suite |
| `vp run check` | Fast static check: format check and type-aware lint + typecheck               |
| `vp run test`  | Run the Vitest suite                                                          |
| `vp fmt`       | Format files in place                                                         |

Run `vp run ready` locally before pushing any branch, including documentation
changes. During iteration, run `vp run check` and targeted test files rather
than the full suite on every edit. Do not install git hooks to enforce checks.

## Cross-platform validation

`irudd-text` targets **Windows 11 x64** and **macOS Apple Silicon**. Pure core
logic (`packages/core`) is platform-independent, while Electron lifecycle,
`utilityProcess` + `node:sqlite`, shortcuts, and IME/AltGr/dead-key input need
verification on both operating systems when changed.

## Spikes

Short-lived experiments that answer concrete architectural questions live under
`spikes/`. Keep spike code separate from `packages/` so throwaway code does not
leak into production boundaries. Once a spike settles a question, record the
decision and reasoning in [architecture.md](architecture.md) and either graduate
the useful parts cleanly into a package or delete the spike.

## Dependencies and native addons

Keep runtime dependencies lean and avoid native C++ Node addons that require
per-Electron ABI rebuilds. Prefer built-in runtime capabilities (`node:sqlite`,
`effect/ai/McpServer`, TypeScript's programmatic API) and standard CLI tools on
`PATH` (`git`, `rg`).
