# Working in irudd-text

`irudd-text` is a personal text editor for Windows 11 and macOS Apple Silicon
built around a headless authority and a desktop renderer that share the same
pure editor core. Coding agents interact with the editor over MCP using the same
state, revision stream, and command model as the human.

## Read the right document for the task

| Task                                                                    | Read                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------- |
| Changing ownership, data models, sync, search, or MCP boundaries        | [docs/architecture.md](docs/architecture.md)       |
| Setting up the environment, running checks, or writing spikes           | [docs/development.md](docs/development.md)         |
| Scoping features, cutting chrome, or checking spike acceptance criteria | [docs/design/journeys.md](docs/design/journeys.md) |

UI design guidance (`docs/design/system.md`, area files, and `review.md`) will
be added once the editor input spikes settle and real UI tokens and components
exist.

## Workspace areas

| Area                    | Responsibility                                                                                                          | Status  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------- |
| `packages/core/`        | Zero-dependency pure TypeScript text, changeset, state, and sync primitives shared by authority and renderer            | Active  |
| `spikes/`               | Short-lived experiments that settle open architectural questions before committing to package code                      | Active  |
| `packages/authority/`   | Headless Node + Effect authority (buffers, disk watcher, workspace search, SQLite persistence, language snapshots, MCP) | Planned |
| `packages/editor-view/` | Browser editor surface (input handling, pooled line rendering, overlays, measured viewport state)                       | Planned |
| `packages/ui/`          | Workspace chrome and preview panes built on `@ui-sdk/react` and shadcn                                                  | Planned |
| `apps/desktop/`         | Thin Electron host (window lifecycle, native menus, `utilityProcess` authority host, screenshots)                       | Planned |

Add a local `AGENTS.md` inside an area only when that area has distinct rules,
and record only what differs from this file.

## Working principles

These are working defaults grounded in why they matter. Where a real case calls
for a departure, explain the tradeoff and confirm before changing a documented
boundary or persisted contract.

- **Keep ownership clear and dependencies directed downward.** `packages/core`
  stays free of Node, Effect, Electron, and DOM APIs so the exact same code can
  run in the authority and the renderer. Higher layers depend on lower layers,
  not the reverse.
- **Prefer direct code and small public surfaces.** Introduce a module, package,
  or abstraction when a concrete consumer needs it rather than for speculative
  reuse. When moving or renaming an internal file, update its callers directly
  instead of leaving forwarding shims behind.
- **Keep boundaries honest and safe.** Validate external input at IPC, file,
  and MCP boundaries. Keep localhost MCP bound to loopback with authentication
  and origin checks, and isolate previewed HTML on a separate origin and session
  so previewed pages cannot reach MCP. Keep secrets, tokens, and personal
  workspace data out of the repository.
- **Test observable behavior.** Favor integration and end-to-end tests through
  public contracts, backed by focused unit and differential fuzz tests where
  logic is self-contained (such as text structures and edit rebasing). Avoid
  tests that freeze private helpers or incidental formatting.
- **Use Vite+ for development commands.** Prefer `vp install`, `vp run`,
  `vp fmt`, `vp lint`, `vp test`, and `vp exec` so formatting, typechecking,
  linting, and tests run under the pinned toolchain.
- **Validate locally before pushing.** Run `vp run ready` before reporting work
  complete or pushing a branch; use focused checks (`vp run check` or targeted
  test files) while iterating. Do not install git hooks to enforce validation.
- **Use Conventional Commits and pull requests.** Format commit subjects and PR
  titles as `type: description` or `type(scope): description`. `main` is
  protected and changes land through pull requests.
- **Keep durable docs evergreen.** Docs describe current purpose, principles,
  and constraints—not sprint plans, issue numbers, or pinned version lists
  (those live in `package.json` and `pnpm-workspace.yaml`). When a provisional
  choice is settled, update `docs/architecture.md` to record the outcome and
  reason.
