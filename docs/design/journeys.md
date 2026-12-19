# User journeys

> - **Job:** Who `irudd-text` serves, the situations they work in, the core journeys that must feel effortless, and what the product deliberately leaves out.
> - **Read when:** Scoping a feature, cutting chrome, or checking whether a spike or slice meets real usage.
> - **Does not hold:** Visual identity, tokens, or component rules (those will live in `docs/design/system.md` once real UI tokens and components exist after the input spikes).

## Primary user and situations

`irudd-text` is a single-user personal editor used across Windows 11 and macOS
Apple Silicon. The same person operates in three recurring situations:

1. **Focused editing and reading** — Opening a source file, Markdown document,
   or local HTML file and editing or previewing it immediately with zero
   prompts, banners, or assistant chrome competing for attention.
2. **Inspecting a git repo or worktree** — Opening a repository root or git
   worktree to search, browse changed or matching files, jump to symbols, and
   understand code quickly without spinning up a full IDE.
3. **Co-editing alongside coding agents** — Working in a repo while external
   agents edit files on disk or interact with the open editor over MCP to read
   the active view, navigate, or apply targeted edits.

## Anchor journeys

### 1. Open and type immediately

Open a file or folder, place the cursor, and type—including Nordic/AltGr
characters (`{ [ ] } \ @ ~`), dead keys, clipboard operations, undo/redo, and
search—with immediate visual response and no workspace-trust dialog or indexing
stall blocking input.

_Where this fails if built poorly:_ IME/composition glitches, AltGr accidentally
triggering `Ctrl+Alt` shortcuts, noticeable keystroke latency, or broken soft
wrap on long Markdown paragraphs.

### 2. Edit while an agent touches the same repo

Keep reading or typing while an agent modifies files on disk or calls MCP tools
to inspect the current viewport and apply edits. Clean buffers update cleanly
without losing scroll position or cursor; overlapping MCP edits conflict rather
than corrupting in-progress typing; pressing `Ctrl+Z` / `Cmd+Z` undoes the
human's edit, not the agent's.

_Where this fails if built poorly:_ File reloads jumping the viewport to line 1,
agents hijacking cursor focus, silent overwrites on concurrent edits, or remote
edits breaking an active IME composition.

### 3. Read and edit Markdown and local HTML

Edit a Markdown file beside a live preview that stays aligned with the current
section, or inspect a local HTML file/report in a preview pane without risking
that page reaching the editor's MCP server or filesystem privileges.

_Where this fails if built poorly:_ Preview scroll drifting out of sync, raw
HTML inside Markdown getting stripped unexpectedly, or preview panes sharing
credentials/origin with localhost MCP.

### 4. Navigate a codebase quickly

Open a git repo or worktree, jump to files, run fast `.gitignore`-respecting
text search that includes unsaved buffer edits, and follow definitions,
references, and diagnostics using the same navigation model exposed to agents.

_Where this fails if built poorly:_ Stale search results that ignore unsaved
buffers, worktrees misidentified because `.git` is a file, or slow cold startup.

## Deliberately left out

- Extension marketplace, plugin lifecycle, or third-party extension host
- Built-in chat/copilot sidebars or inline ghost-text completion chrome
- Workspace trust prompts, telemetry banners, or onboarding tours
- Mobile or narrow-screen layouts
