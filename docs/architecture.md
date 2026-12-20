# Architecture

`irudd-text` is built around a headless core shared between a desktop UI and a
local MCP surface so humans and coding agents work on the same live state,
revision stream, and command model.

## Topology

- **Renderer:** Interactive UI, optimistic local replica, and measured layout.
- **Headless authority:** Single source of truth for open buffers, disk sync,
  persistence, and commands. Runs out-of-process from the UI shell so blocking
  I/O never stalls typing and headless clients or tests run without a window.
- **Local agent bridge:** Connects local coding agents to the authority over
  local IPC with no network listener.

## Architectural boundaries

### Identity

Documents are addressed by URI rather than raw file paths so disk files,
unsaved buffers, and virtual or read-only views share one model. Open folders
carry stable identities rather than raw path strings.

### Concurrency and actor isolation

- **Optimistic UI:** Keystrokes apply immediately to a local replica and
  reconcile when authority commits arrive.
- **Disk as a concurrent writer:** External edits on disk update clean buffers
  without disrupting cursor or undo, and surface conflicts on dirty buffers.
- **No silent merges for agents:** Agent edits against stale state rebase when
  disjoint and return a conflict when overlapping.
- **Per-actor sessions:** Selection and undo history are scoped per actor so
  agent edits do not disturb the human's cursor or undo stack.

### View ownership

Measured layout (wrap, font metrics, visible viewport, hit-testing) belongs to
the renderer, which publishes viewport snapshots to the authority so agents can
inspect what is on screen. Commands distinguish headless document operations
from operations that require an attached window.

### Security boundaries

- **Local IPC only:** The authority opens no network port, keeping browsers and
  remote callers unreachable.
- **Attachment is trust:** Connecting a local agent grants user-level editor
  access (opening folders and files, reading and editing buffers, inspecting
  view state) rather than imposing a workspace-trust sandbox inside the editor.
- **Isolated previews:** Rendered previews run isolated from editor privileges
  and local IPC.

### Extensibility without a plugin host

Panes and list views consume abstractions rather than raw filesystem reads so
filtered views, repo-level views, and sandboxed custom previews fit cleanly
later. Code that needs trusted editor access belongs in this repository.
