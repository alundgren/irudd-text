# irudd-text

A personal, low-friction text editor for Windows and macOS built around a
headless core shared between the desktop UI and a Model Context Protocol (MCP)
server. The goal is fast text editing, workspace search, syntax highlighting,
Markdown and HTML preview, and codebase navigation without IDE friction, while
letting coding agents inspect and operate the editor through the same state and
command model as the human.

## Prerequisites

Exact Node, pnpm, and package versions are pinned in
[package.json](package.json) and [pnpm-workspace.yaml](pnpm-workspace.yaml).

- **Vite+ (`vp`)** for installs, formatting, linting, typechecking, and tests
- **Node.js** and **pnpm** (managed through `vp` / `devEngines`)
- **`git`** and **ripgrep (`rg`)** on `PATH` for workspace file discovery and search

## Quick start

```sh
vp install
vp run ready
```

For faster iteration while working on a single area:

```sh
vp run check
vp run test
```

## Documentation

- [AGENTS.md](AGENTS.md) — working agreement, ownership map, and task routing
- [docs/architecture.md](docs/architecture.md) — system boundaries, invariants, and provisional choices
- [docs/development.md](docs/development.md) — toolchain, validation workflow, and spikes
- [docs/design/journeys.md](docs/design/journeys.md) — core user journeys and deliberate omissions
- [docs/architecture-review.html](docs/architecture-review.html) — temporary visual architecture overview (to be replaced with a slim architecture view as the codebase matures)
