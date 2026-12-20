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
|  - Application shell (typed panes, data-source views, previews)   |
+---------------------------------+---------------------------------+
                                  | IPC (deltas, commands, view state)
+---------------------------------v---------------------------------+
| Headless Authority (plain Node / Electron utilityProcess, Effect) |
|  - Buffer authority & revision log (imports packages/core)        |
|  - Disk watcher -> minimal diff -> ChangeSet                      |
|  - Folder discovery & search (git + rg on PATH)                   |
|  - SQLite recovery & app state (node:sqlite)                      |
|  - Unified command dispatch & local Effect RPC server             |
+---------------------------------+---------------------------------+
                                  | Unix socket / Windows named pipe (no TCP)
+---------------------------------v---------------------------------+
| Local MCP stdio shim (McpServer.layerStdio -> authority RPC)      |
|  - Claude Code, Codex, T3 Code (one RPC connection = one actor)   |
+-------------------------------------------------------------------+
```

SQLite (`node:sqlite`) calls are synchronous and block the thread they run on.
Keeping the authority out of Electron's `main` process—running it as plain Node
in dev and tests, and in an Electron `utilityProcess` when packaged—keeps
window input responsive and lets headless MCP and tests run without Electron.

## Cross-layer invariants

### 1. Identity: URIs and open folders

- Documents are identified by scheme URIs (`file:`, `untitled:`, and later
  read-only schemes such as `git:<rev>`) with an explicit `readOnly` flag.
- An open folder carries a stable identifier, its root URI, and optional git
  repository/worktree metadata detected whether `.git` is a directory or a
  file. Persisted recovery snapshots, layouts, and caches key off that stable
  identifier rather than raw filesystem path strings.

### 2. Canonical offsets

All internal cross-layer text offsets (core, renderer, and authority) are
**UTF-16 code units**, matching JavaScript strings, DOM APIs, and Chromium
`EditContext`. Convert explicitly at external boundaries (such as line/text
ranges on the MCP surface or UTF-8 byte offsets where required).

### 3. Concurrency and per-actor sessions

- **Renderer typing is optimistic.** Local keystrokes apply immediately to the
  renderer's `packages/core` replica and rebase when authority commits arrive.
  While an IME composition is active, incoming remote edits are queued and
  flushed on `compositionend` so Chromium's `EditContext` composition range is
  never corrupted.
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
editor surface uses Chromium `EditContext` windowed around the active viewport
with pooled `<span>` rows for syntax tokens and CSS Custom Highlights
(`::highlight`) for overlays. The renderer publishes revision-stamped viewport
snapshots to the authority so agents can inspect what is on screen.

Commands declare an explicit execution site:

- **`model`** — runs in the authority (works headless or with a window).
- **`view`** — targets a specific renderer pane (fails clearly when no window is
  attached).
- **`app`** — targets desktop host capabilities (windows, menus, screenshots).

### 5. MCP surface and security boundary

- Expose a small, static, typed MCP tool surface over the same command and
  query layer as the UI, with structured viewport text as the primary vision
  channel and screenshots secondary.
- The authority binds no TCP listener. It serves local Effect RPC over a Unix
  domain socket (short path in a `0700` directory on macOS) or a Windows named
  pipe (with a per-user handshake secret), and agents connect via a
  `McpServer.layerStdio` shim. Browsers and network callers cannot reach the
  authority, and the shim stays alive across editor restarts.
- The trust boundary is attaching the MCP server: connected local agents act
  with user-level editor access (opening local folders/worktrees and files,
  reading and editing buffers, inspecting view state) rather than re-imposing a
  workspace trust sandbox inside the editor.
- Rendered HTML previews run on a dedicated custom Electron protocol
  (`irudd-preview://`) and isolated session partition (no loopback TCP preview
  listener, popups and off-origin navigations blocked) so previewed pages
  cannot reach local IPC or access authority privileges.

### 6. Extensible panes and data sources

Panes are resolved by kind through a single renderer registry, list and tree
views read from a data-source abstraction rather than directly from the
filesystem, and rendered previews run inside a generic isolated sandboxed slot.
This leaves room for git-filtered views, custom repo-exploration views, or
sandboxed generative HTML views later without building an extension host; code
requiring trusted access or hot-path hooks belongs in this repository.

## Provisional choices (pending spikes)

- **Backing text structure:** Immutable chunked rope vs. balanced piece tree
  after the initial `StringText` backend.
- **Syntax highlighting:** Standalone Lezer grammars vs. lightweight hand-rolled
  lexers.
