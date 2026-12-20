# Architecture

## Topology

- **Pure core:** Text, changeset, and synchronization logic shared by the
  renderer and authority; runs identically in both.
- **Headless authority:** Single source of truth for open buffers, disk sync,
  persistence, and commands. Runs out-of-process from the UI shell so blocking
  I/O never stalls typing and headless clients or tests run without a window.
- **Renderer:** Interactive UI, optimistic local replica, and measured layout.
  Reads file listings and contents through the authority rather than directly
  from the filesystem.
- **Local agent bridge:** Presents the authority to local coding agents as an
  MCP server, connecting over local IPC.

## Boundaries

### Identity

Documents are addressed by URI rather than raw file paths so disk files,
unsaved buffers, and virtual or read-only views share one model. Open folders
carry stable identities rather than raw path strings so persisted recovery
state, layouts, and caches survive path changes.

### Concurrency and actor isolation

- **Optimistic UI:** Keystrokes apply immediately to a local replica and
  reconcile when authority commits arrive.
- **Disk as a concurrent writer:** External edits on disk update clean buffers
  without disrupting cursor or undo, and surface conflicts on dirty buffers.
- **Stale agent edits:** Agent edits against stale state rebase when disjoint
  and return a conflict when overlapping.
- **Per-actor sessions:** Selection and undo history are scoped per actor so
  agent edits do not disturb the human's cursor or undo stack.
- **Events carry buffer state:** The window takes a buffer's saved, conflict,
  and active state from authority events, which arrive in the order the
  authority made the changes. A reply only says whether its own call worked,
  because a reply can arrive after a newer event.
- **One file operation at a time:** Saving, following a file change, and
  reloading run one after another per file, so none of them acts on an old
  read of that file.

### View ownership

Measured layout (wrap, font metrics, visible viewport, hit-testing) belongs to
the renderer, which publishes viewport snapshots to the authority so agents can
inspect what is on screen. Commands distinguish headless document operations
from operations that require an attached window.

### Security boundaries

- **No network listener:** The authority uses OS-level local IPC rather than a
  TCP port so browsers and remote callers cannot connect to it.
- **Attachment is trust:** Connecting a local agent grants user-level editor
  access (opening folders and files, reading and editing buffers, inspecting
  view state).
- **Isolated previews:** Rendered previews run isolated from editor privileges
  and local IPC.
