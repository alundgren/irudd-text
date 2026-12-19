# Architecture

`irudd-text` is built around a headless core shared between a desktop renderer
and an MCP server so humans and coding agents operate on the same live state,
revision stream, and command model.

## Topology

```text
+-------------------------------------------------------------------+
| Renderer (Electron BrowserWindow, React, @ui-sdk/react)           |
|  - Editor surface (input, pooled lines, measured wrap/viewport)   |
|  - Optimistic core replica (imports packages/core)                |
|  - Workspace shell (typed panes, data-source views, previews)     |
+---------------------------------+---------------------------------+
                                  | IPC (deltas, commands, view state)
+---------------------------------v---------------------------------+
| Headless Authority (plain Node / Electron utilityProcess, Effect) |
|  - Buffer authority & revision log (imports packages/core)        |
|  - Disk watcher -> minimal diff -> ChangeSet                      |
|  - Workspace discovery & search (git + rg on PATH)                |
|  - SQLite recovery & workspace state (node:sqlite)                |
|  - Language snapshots (TypeScript programmatic API)               |
|  - Unified command dispatch & effect/ai/McpServer                 |
+---------------------------------+---------------------------------+
                                  | Streamable HTTP (127.0.0.1 + auth)
+---------------------------------v---------------------------------+
| External Agents & Headless Clients (Claude, Codex, T3, CLI tests) |
+-------------------------------------------------------------------+
```

SQLite (`node:sqlite`) and synchronous language-service calls block the thread
they run on. Keeping the authority out of Electron's `main` process—running it
as plain Node in dev and tests, and in an Electron `utilityProcess` when
packaged—keeps window input responsive and lets headless MCP and tests run
without Electron. Long-running language-service work runs asynchronously or on a
dedicated worker.

Dependencies point strictly downward toward `packages/core`. Package-specific
responsibilities and local invariants live in each package's own `AGENTS.md`.

## Cross-layer invariants

### 1. Identity: URIs and workspaces

- Documents are identified by scheme URIs (`file:`, `untitled:`, and later
  read-only schemes such as `git:<rev>`) and carry an explicit `readOnly` flag.
- A workspace is `{ id, rootUri, repo?: { worktreeRoot, gitDir, commonDir } }`.
  Git detection handles `.git` as either a directory or a file so git worktrees
  work as first-class workspaces.
- Persisted recovery snapshots, layouts, and caches key off `workspaceId`, not
  raw filesystem path strings.

### 2. Canonical offsets

All cross-layer text offsets (core, renderer, authority, language snapshots, and
MCP) are **UTF-16 code units**, matching JavaScript strings, DOM APIs, Chromium
`EditContext`, and TypeScript positions. Convert explicitly at boundaries that
require UTF-8 byte offsets.

### 3. Concurrency and per-actor sessions

- **Renderer typing is optimistic.** Local keystrokes apply immediately to the
  renderer's `packages/core` replica and rebase when authority commits arrive.
- **Disk is a primary concurrent writer.** External tools and coding agents
  frequently edit files on disk. The authority watches open files and computes
  minimal diffs as `"disk"` changesets—updating clean buffers while preserving
  cursor, scroll, and undo, and surfacing a conflict when a buffer is dirty.
- **MCP edits detect overlap rather than silently merging.** An MCP edit carries
  a `baseRev`. Non-overlapping edits rebase forward; edits overlapping ranges
  modified since `baseRev` return a structured conflict.
- **Each actor owns its own session.** Selections and undo history are scoped
  per actor so an agent editing a buffer does not yank the human's cursor or
  pollute `Ctrl+Z`.

### 4. View state ownership and command execution sites

Measured layout (soft wrap, font fallback, tab stops, visible viewport rows,
hit-testing) depends on Chromium font metrics and lives in the renderer. The
renderer publishes revision-stamped viewport snapshots to the authority so
agents can inspect what is on screen.

Commands declare an explicit execution site:

- **`model`** — runs in the authority (works headless or with a window).
- **`view`** — targets a specific renderer pane (fails clearly when no window is
  attached).
- **`app`** — targets desktop host capabilities (windows, menus, screenshots).

### 5. MCP surface and security boundary

- Expose a small, coarse MCP tool surface (`read`, `edit`, `run_command`,
  `view_state`, `screenshot`) over the same command and query layer as the UI,
  with structured viewport text as the primary vision channel and `capturePage`
  secondary.
- Localhost MCP binds to `127.0.0.1`, requires a per-session bearer token, and
  checks `Origin`.
- HTML previews run on a dedicated origin and isolated Electron session so
  previewed pages cannot call MCP or access authority privileges.

### 6. Typed panes and data sources

Layout panes are `{ kind, state }` records resolved through a single renderer
registry, and tree/list views render a generic data source (`rows`, `children`,
`decorations`) with the filesystem as the first source. HTML preview uses a
generic sandboxed view slot with a `postMessage` bridge. This leaves room for
git-filtered trees, custom views, or sandboxed generative HTML views later
without building an extension host; code requiring trusted access or hot-path
hooks belongs in this repository.

## Provisional choices (pending spikes)

- **Editor text input:** Chromium `EditContext` vs. hidden `<textarea>` fallback
  across Windows and macOS layouts.
- **Line rendering:** `<span>` elements for syntax tokens in pooled rows paired
  with CSS Custom Highlights (`::highlight`) for overlays.
- **Backing text structure:** Immutable chunked rope vs. balanced piece tree
  after the initial `StringText` backend.
- **Syntax highlighting:** Standalone Lezer grammars vs. lightweight hand-rolled
  lexers.
