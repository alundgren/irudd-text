# Working in irudd-text

See [README.md](README.md) for what `irudd-text` is and its runtime
prerequisites.

## Documentation

- [docs/architecture.md](docs/architecture.md) — read before changing layer
  boundaries, concurrency, persistence, or agent/preview isolation
- [docs/design/journeys.md](docs/design/journeys.md) — read before scoping UI
  features or changing user-facing workflows

Add a local `AGENTS.md` inside a package only when it has rules that differ from
this file.

## Working principles

When a real case calls for departing from a principle below, explain the
tradeoff and confirm first.

- **Keep dependencies one-directional.** Host shells depend on the renderer and
  authority, which depend on the pure core.
- **Name intent clearly.** Prefer descriptive names and named constants over
  shorthand identifiers or magic numbers.
- **Validate external input where it enters:** IPC, files, and agent requests.
  Keep secrets, tokens, and personal workspace data out of the repository.
- **Test observable behavior.** Favor integration and end-to-end tests through
  public contracts, backed by unit and differential tests for self-contained
  logic.
- **Verify OS-facing changes on both target platforms:** process and window
  lifecycle, native APIs, file paths and watching, keyboard shortcuts, and text
  input (IME, AltGr, dead keys).
- **Keep experiments in `spikes/`** and delete each once its question is
  answered.
- **Run `vp run ready` before reporting work complete or pushing.**
- **Use Conventional Commits and land changes through pull requests.**
- **Keep durable docs evergreen.** State purpose, principles, and boundaries
  without duplicating facts declared in code, config, or other docs.

## File conventions

Group modules by **feature** inside packages rather than horizontal layer
folders. Only split top-level directories by runtime where OS processes differ
(e.g. `apps/desktop/src/main/`, `preload/`, `renderer/`).

Prefer these role suffixes when a file cleanly matches one — this is a
preference, not a closed list; plain `*.ts` / `*.tsx` is normal whenever a
module does not fit a suffix:

- `*.contract.ts` — shared types, interfaces, and `as const` protocol literals
  only (mechanically enforced: no functions, classes, or runtime imports).
- `*.service.ts` — headless stateful coordinators and controllers (mechanically
  enforced: no DOM globals or DOM types; inject UI/DOM adapters so services stay
  testable in Node).
- `*.config.ts` — declarative build, tool, or menu configuration with no
  side-effectful boot logic.
- `*.db.ts` — persistence and SQLite storage adapters.
- `*.test.ts` — test suites.

### `index.ts` and `main.ts` discipline

- **`index.ts` (public barrel):** strictly `export ... from` re-exports
  (mechanically enforced). Never put declarations, helpers, or side effects in
  an `index.ts`.
- **`main.ts` and `bin/*.ts` (process entrypoints):** keep strictly to boot
  composition, process lifecycle hooks (`second-instance`, shutdown, fatal exit),
  and wiring modules together. Keep security policies, IPC handler tables, menu
  templates, and domain logic in dedicated modules rather than letting the
  entrypoint accumulate unrelated concerns.
