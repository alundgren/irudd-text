# Development

## External prerequisites

In addition to the JS toolchain declared in `package.json` and
`pnpm-workspace.yaml`, workspace file discovery and content search require
`git` and ripgrep (`rg`) on `PATH`.

## Cross-platform checks

`irudd-text` targets **Windows 11 x64** and **macOS Apple Silicon**. Pure core
logic (`packages/core`) is platform-independent; changes to Electron lifecycle,
`utilityProcess` + `node:sqlite`, keyboard shortcuts, or IME/AltGr/dead-key
input need verification on both platforms.

## Spikes

Short-lived experiments for open technical questions live under `spikes/` so
throwaway code stays out of `packages/`. Delete a spike once it has served its
purpose.
