# Working in irudd-text

`irudd-text` is a personal text editor for Windows 11 x64 and macOS Apple
Silicon built around a headless authority and a desktop renderer that share the
same pure editor core. Coding agents interact with the editor over MCP using the
same state, revision stream, and command model as the human.

## Documentation

- [docs/architecture.md](docs/architecture.md) — system topology and cross-layer invariants
- [docs/development.md](docs/development.md) — non-obvious prerequisites, cross-platform checks, and spikes
- [docs/design/journeys.md](docs/design/journeys.md) — user situations, core journeys, and deliberate omissions

## Workspace areas

| Area                                        | Responsibility                                                                                                          | Status  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------- |
| [`packages/core/`](packages/core/AGENTS.md) | Zero-dependency pure TypeScript text, changeset, state, and sync primitives shared by authority and renderer            | Active  |
| `spikes/`                                   | Short-lived experiments for open technical questions                                                                    | Active  |
| `packages/authority/`                       | Headless Node + Effect authority (buffers, disk watcher, workspace search, SQLite persistence, language snapshots, MCP) | Planned |
| `packages/editor-view/`                     | Browser editor surface (input handling, pooled line rendering, overlays, measured viewport state)                       | Planned |
| `packages/ui/`                              | Workspace chrome and preview panes built on `@ui-sdk/react` and shadcn                                                  | Planned |
| `apps/desktop/`                             | Thin Electron host (window lifecycle, native menus, `utilityProcess` authority host, screenshots)                       | Planned |

Add a local `AGENTS.md` inside an area when it has distinct ownership or rules,
and record only what differs from this file.

## Working principles

These are working defaults grounded in why they matter. Where a real case calls
for a departure, explain the tradeoff and confirm before changing a documented
boundary or persisted contract.

- **Keep ownership clear and dependencies directed downward.** `packages/core`
  stays free of Node, Effect, Electron, and DOM APIs so the same code runs in
  both the authority and the renderer. Higher layers depend on lower layers, not
  the reverse.
- **Write self-explanatory code with zero comments.** Comments are disallowed by
  lint. Use clear, descriptive names and named constants instead of shorthand
  identifiers or magic numbers, and keep complexity low so the code reads
  plainly to both humans and agents.
- **Keep boundaries honest and safe.** Validate external input at IPC, file,
  and MCP boundaries. Keep localhost MCP bound to loopback with authentication
  and origin checks, and isolate previewed HTML on a separate origin and session
  so previewed pages cannot reach MCP. Keep secrets, tokens, and personal
  workspace data out of the repository.
- **Test observable behavior with quiet output.** Favor integration and
  end-to-end tests through public contracts, backed by unit and differential
  tests for self-contained logic. Passing tests stay quiet; failures surface
  full detail.
- **Use Vite+ (`vp`) for development commands.**
- **Validate locally before pushing.** Run `vp run ready` before reporting work
  complete or pushing a branch; use focused checks (`vp run check` or targeted
  tests) while iterating.
- **Use Conventional Commits and land changes through pull requests.**
- **Keep durable docs evergreen.** Describe current purpose, principles, and
  constraints without duplicating facts already declared in code or other docs.
