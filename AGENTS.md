# Working in irudd-text

See [README.md](README.md) for what `irudd-text` is and its runtime
prerequisites.

## Documentation

- [docs/architecture.md](docs/architecture.md) — read before changing layer
  boundaries, concurrency, persistence, or agent/preview isolation

Add a local `AGENTS.md` inside a package only when it has rules that differ from
this file.

## UI work

| Task                                                                 | Read                                                                                                            |
| :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| Deciding scope, what goes on a screen or in the top bar, what to cut | [docs/design/journeys.md](docs/design/journeys.md)                                                              |
| Building or styling anything people see, or writing UI copy          | [docs/design/system.md](docs/design/system.md)                                                                  |
| Changing one area                                                    | [docs/design/system.md](docs/design/system.md) and that area's file in [docs/design/areas/](docs/design/areas/) |
| Reviewing a UI change                                                | [docs/design/review.md](docs/design/review.md)                                                                  |
| Changing the design guidance itself                                  | [docs/design/index.md](docs/design/index.md)                                                                    |

Don't add or change a decision in `docs/design/` in the same change as the code
it covers without the owner's explicit approval
([the decision rule](docs/design/index.md#the-decision-rule)). If the code needs
a decision changed, leave the decision and flag the conflict.

After a UI change, run `vp run ready`, look at the change with
`vp run look --check` in a large and a small window, then get one review from a
subagent or new session given only the diff and `docs/design/review.md`. If you
can't, say so in the change description.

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
- **Fix a flaky test for good, or delete it.** This applies to every test that
  flakes, including one your change didn't touch. Make it wait for a definite
  signal, so the flake can't happen again. A rerun, a longer wait or a higher
  time limit is not a fix. If no such signal exists, delete the test.
- **Verify OS-facing changes on both target platforms:** process and window
  lifecycle, native APIs, file paths and watching, keyboard shortcuts, and text
  input (IME, AltGr, dead keys).
- **Look at UI changes in the running app.** `vp run look` saves a picture of
  it; `vp run look --help` lists what it can do and what it cannot see.
- **Test with hidden windows.** Open a visible one only when the check needs it,
  such as how the window opens, takes focus or meets the system's own bars. A
  visible window gets in the way of whoever is using the computer.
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

### Runtime zones

The folder a file lives in decides what it may use: nothing but the language
(pure), Node, or the browser. Each package and runtime folder declares its zone
in its own `tsconfig.json` and its allowed workspace imports in the lint config,
so a browser global in Node code, or an import that points up the layers, fails
`vp lint`. A new package fails the checks until it declares both.

### Role suffixes

Use a suffix when a file cleanly matches one; plain `*.ts` is normal otherwise.
Each suffix is a promise that lint checks:

- `*.contract.ts` — types and constant literals only, so any zone can import
  it.
- `index.ts` — a package's public barrel: re-exports only.

### Process entrypoints

Keep `main.ts` and `bin/*.ts` to boot composition, process lifecycle hooks
(`second-instance`, shutdown, fatal exit), and wiring modules together. Keep
security policies, IPC handler tables, menu templates, and domain logic in
dedicated modules.
