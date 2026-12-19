# packages/core

Zero-dependency pure TypeScript primitives for text representation, immutable
changesets, selection and undo sessions, and synchronization. Both the headless
authority and the renderer import this package directly.

## Local invariants

- **Zero runtime dependencies.** Never import Node built-ins, Effect, React,
  Electron, or DOM APIs (enforced by lint in `vite.config.ts`).
- **UTF-16 code-unit offsets.** Every position, range, and line boundary uses
  UTF-16 code units.
- **Explicit file-format preservation.** Line endings (`lf`, `crlf`, `mixed`)
  and BOM handling are explicit document metadata rather than silently
  normalized on load.
- **Permanent differential oracle.** Keep `StringText` as the simple reference
  implementation for differential fuzz testing when a rope or piece-tree
  implementation is introduced.
