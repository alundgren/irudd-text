# Architecture

`irudd-text` is designed to replace an IDE for fast text editing, syntax
highlighting, workspace search, Markdown and HTML preview, and codebase
navigation, while giving coding agents first-class access to the live editor
over MCP.

It intentionally omits an extension host, trusted-workspace gates, and built-in
chat sidebars. Because this is a personal editor, new first-party capabilities
belong directly in the repository rather than behind a plugin runtime.

## Topology

The system splits cleanly into three layers so the editor core can run without
a window, synchronous backend work never stalls rendering, and agents observe
the same live state as the human:

```text
+-------------------------------------------------------------------+
| Renderer (Electron BrowserWindow, React, @ui-sdk/react)           |
|  - Editor surface (input, pooled lines, measured wrap/viewport)   |
|  - Optimistic core replica (imports packages/core)                |
|  - Workspace shell (panes, tree/list views, isolated previews)    |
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

### Why the authority stays out of Electron `main`

SQLite (`node:sqlite`) and synchronous language-service calls block the thread
they run on. Running the authority as a plain Node process—spawned directly in
dev and tests, and hosted inside an Electron `utilityProcess` when packaged—
keeps window input responsive and lets headless MCP and tests run without
Electron. Language-service work that can take tens of milliseconds belongs on
an async API or dedicated worker rather than on the authority's main loop.

## Layer boundaries

- **`packages/core`** — Zero-dependency pure TypeScript. Holds canonical text,
  `ChangeSet` algebra, selection/undo/session models, and sync rebase logic.
  Runs identically in Node and Chromium; imports no Node, Effect, React, or
  Electron APIs.
- **`packages/authority`** _(planned)_ — Node + Effect + SQLite. Owns open
  documents, disk synchronization, workspace indexing/search, persistence,
  language snapshots, and the MCP server. Imports `packages/core`, never UI or
  Electron renderer APIs.
- **`packages/editor-view`** _(planned)_ — Browser editor surface. Owns input
  handling, pooled line DOM, overlay highlights, and measured glyph/wrap
  geometry. Imports `packages/core`.
- **`packages/ui`** _(planned)_ — Workspace chrome, typed panes, and preview
  containers built on `@ui-sdk/react` and shadcn.
- **`apps/desktop`** _(planned)_ — Thin Electron host for window lifecycle,
  native menus, `utilityProcess` supervision, and `capturePage`.

Dependencies point strictly downward toward `packages/core`. Within each
package, organize by domain folders rather than splitting tiny sibling packages
before boundaries stabilize.

## Core invariants

### 1. Identity: URIs and workspaces, not raw paths

- Documents are identified by scheme URIs (`file:`, `untitled:`, and later
  read-only schemes such as `git:<rev>`) and carry an explicit `readOnly` flag.
- A workspace is `{ id, rootUri, repo?: { worktreeRoot, gitDir, commonDir } }`.
  Git detection handles `.git` as either a directory or a file so git worktrees
  work as first-class workspaces.
- Recovery snapshots, layout state, and caches in SQLite are keyed by
  `workspaceId`, not by raw filesystem path strings.

### 2. Text representation and file formats

- **Canonical offsets are UTF-16 code units**, matching JavaScript strings, DOM
  APIs, Chromium `EditContext`, and TypeScript positions. Convert explicitly at
  external boundaries that require UTF-8 byte offsets.
- **Line endings and encoding are explicit document properties.** Open files
  preserve LF, CRLF, or mixed line endings and BOM policy rather than silently
  normalizing on load.

### 3. Concurrency, disk sync, and per-actor sessions

- **Renderer typing is optimistic.** Local keystrokes apply immediately to the
  renderer's `packages/core` replica and rebase when authority commits arrive.
- **Disk is a primary concurrent writer.** External tools and coding agents
  frequently edit files on disk. The authority watches open files and computes
  minimal diffs as `"disk"` changesets—updating clean buffers while preserving
  cursor, scroll, and undo, and surfacing an explicit conflict when a buffer
  has unsaved edits.
- **MCP edits detect overlap rather than silently merging.** An MCP edit carries
  a `baseRev`. The authority maps non-overlapping edits forward, and rejects
  edits whose target range was modified since `baseRev` with a structured
  conflict so an agent never silently overwrites concurrent human edits.
- **Each actor owns its own session.** Selections and undo history are scoped
  per actor/session so an agent editing a buffer does not yank the human's
  cursor or pollute `Ctrl+Z`.

### 4. View state ownership and command execution sites

Measured layout—soft wrap, font fallback, tab stops, visible viewport rows, and
hit-testing—depends on Chromium's font metrics and lives in the renderer. The
renderer publishes revision-stamped viewport snapshots back to the authority so
agents can inspect what is on screen.

Because not every action makes sense without a window, commands declare their
execution site:

- **`model`** — runs in the authority (works headless or with a window).
- **`view`** — targets a specific renderer pane/view (fails clearly when no
  window is attached).
- **`app`** — targets desktop host capabilities (windows, menus, screenshots).

### 5. MCP surface and security boundary

- Expose a small, coarse MCP tool surface (`read`, `edit`, `run_command`,
  `view_state`, `screenshot`) backed by the same command and query layer as the
  UI. Structured viewport text (visible lines, selections, diagnostics) is the
  primary agent vision channel; `capturePage` is secondary.
- Localhost MCP binds exclusively to `127.0.0.1`, requires a per-session bearer
  token, and checks `Origin`.
- HTML previews run on a dedicated origin and isolated Electron session so
  previewed documents—even trusted interactive local HTML—cannot `fetch` the
  MCP server or access authority privileges.

### 6. Workspace file discovery and search

Workspace discovery and search assume `git` and ripgrep (`rg`) on `PATH` rather
than bundling platform binaries:

- **File discovery:** `git ls-files --cached --others --exclude-standard -z`
  inside git repositories, falling back to `rg --files --null` outside git.
- **Content search:** `rg --json` on disk, excluding dirty open buffers and
  merging in-memory matches from the authority. Missing `rg` surfaces a clear
  prerequisite message.

### 7. Typed panes and data sources

Layout panes are represented as `{ kind, state }` records resolved through a
single renderer registry, and tree/list views render a generic data source
(`rows`, `children`, `decorations`) with the filesystem as the first source.
HTML preview uses a generic sandboxed view slot with a `postMessage` bridge.

This keeps room for future git-filtered trees, custom repo views, or sandboxed
generative HTML views without building a plugin system. Untrusted or generated
code stays isolated behind the sandboxed pane or declarative view specs—never in
the trusted renderer/main realm or on the keystroke/row-rendering hot path.

## Provisional choices (pending spikes)

The following technical choices are intentionally unsettled until the early
experiments in `spikes/` produce evidence on Windows 11 and macOS:

- **Editor text input primitive:** Chromium `EditContext` vs. hidden `<textarea>`
  fallback across Nordic/AltGr/dead-key layouts, emoji pickers, macOS
  press-and-hold, and remote edits arriving mid-composition.
- **Line rendering split:** `<span>` elements for syntax tokens in the pooled
  visible rows combined with CSS Custom Highlights (`::highlight`) for overlays
  (selections, search matches, diagnostics, agent cursors).
- **Production text structure:** Swapping the initial `StringText` stub for an
  immutable chunked rope (or balanced piece tree) once real file editing works,
  using `StringText` as the permanent differential fuzz oracle.
- **Syntax highlighting backend:** Standalone Lezer grammars vs. lightweight
  hand-written stateful lexers for TypeScript/TSX, Markdown fences, and HTML.
