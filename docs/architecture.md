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
- **Simulation:** A host for tests. Runs the authority, the editor view, and
  the renderer's window logic in one process and stands in for the disk, the
  IPC connection, and the clock. Nothing in the product depends on it.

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
- **File knowledge only moves forward:** A save, a file sync, or a reload that
  read the file earlier never overwrites what a later read found, and never
  touches a buffer that was closed and reopened since.

### Where Effect is used

- **Authority and agent bridge:** Anything that waits, can fail, or must be
  cleaned up is an Effect: file access, taking turns per file, shared loads, and
  shutdown. Closing the authority stops running work but lets a file write that
  has started finish.
- **Edits stay synchronous:** Editing, undo, and selection are plain calls, so
  nothing can happen between reading a buffer's state and replacing it.
- **Errors carry a code:** Callers in other processes tell failures apart by
  code, not by message text.
- **Not in the core or the window:** The core is pure calculation, and the window
  only awaits calls. The local IPC connection is plain sockets behind one typed
  table of calls.

### Persistence

- **The database holds what must not be lost:** Unsaved text and other state the
  user cannot recreate. Anything that can be rebuilt, such as a search index,
  belongs in a separate file that is safe to delete. Settings a person may want
  to edit or sync belong in a plain file.
- **One opener, separate owners:** One module opens the database and provides
  versioning, transactions, and the sweep. Each feature has its own store that
  owns its tables, and no other code reads or writes them.
- **Tables change through migrations:** Released migrations are never edited,
  only added to. A database from a newer version is refused, not guessed at.
- **One shared sweep:** A store that needs periodic upkeep registers it with the
  sweep instead of running its own timer. Each run must be short, because it
  shares a thread with edits.
- **Unsaved work is never swept:** Only saving, closing, or discarding removes
  it. Recovery is keyed by document URI, so it does not depend on the file still
  existing or on the document being a file on disk.

### Simulation

- **Real parts, stand-in surroundings:** The parts under test are the ones the
  app ships. Only what surrounds them is replaced, so a passing run says
  something about the product and not about a copy of it.
- **Order is an input:** A test can hold back every disk read and write,
  message, and event and release them in the order it chooses, so a timing
  failure replays the same way every time.
- **Models do not reuse product logic:** A model states what must be true, such
  as which text counts as saved, in its own terms. A model that asked the
  product would agree with the product's bugs.

### View ownership

Measured layout belongs to the
renderer, which publishes viewport snapshots to the authority so agents can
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
