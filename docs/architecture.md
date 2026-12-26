# Architecture

For a visual overview of the layers, process boundaries, data flows, and
invariants, open [architecture.html](architecture.html).

## Topology

- **Pure core:** Text, changeset, and synchronization logic shared by the
  renderer and authority; runs identically in both.
- **Headless authority:** Single source of truth for open buffers, disk sync,
  persistence, and commands. Runs out-of-process from the UI shell so blocking
  I/O never stalls typing and headless clients or tests run without a window.
- **Renderer:** Interactive UI, optimistic local replica, and measured layout.
  Reads file listings and contents through the authority rather than directly
  from the filesystem. In the desktop app, editor RPC and events travel directly
  between preload and the authority over a brokered `MessagePort`, while
  shell-only capabilities go through the Electron main process.
- **Local agent bridge:** Presents the authority to local coding agents as an
  MCP server, connecting over local IPC. An agent starts it once and keeps it for
  as long as the agent runs, so a small relay stands between the two and
  replaces the server behind it when the app is updated. The relay itself is
  never replaced, so it only knows how to find, start and greet a server.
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
- **Batched recovery edits:** Incremental typing edits are queued in the
  authority and flushed to SQLite WAL in short batches (~100 ms, and
  synchronously on any save, read, delete, move, or shutdown), trading at most
  the last 100 ms on an abrupt authority process kill for much lower disk I/O.

### Agents

Agents can see and do literally everything that a human can in the app.

### Marks, answers and arrangements

- **The authority keeps the desk.** Which files are shown and stashed, unsent
  marks, questions, answers and window settings live beside the open buffers, so they survive a restart
  and agents reach them without a window in between.
- **Marks hold on to text.** A mark on text is an anchor that moves with every
  edit, whoever made it. What an agent receives is computed when it asks, from
  the text as it is then.
- **Marks are pushed, not polled.** The bridge tells the authority which chat its
  agent runs in. Sending marks puts a message in that chat, which wakes the
  agent. A question is only kept once its message was delivered.
- **A chat outlives its connection.** The program hosting an agent may stop it
  while it is idle, so the authority remembers the chat and checks that it can
  still be reached, not that the agent is connected.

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

Measured layout belongs to the renderer, which publishes viewport snapshots to
the authority.

The window is drawn with React, and ordinary controls come from ui-sdk. The
editor, the stash and the sheets' movement, the glass, code colours and Markdown are our own,
because they are the product. They work outside React's render cycle: typing
and moving sheets write to the page directly, and React only draws what changes
because of a decision.

### Security boundaries

- **No network listener:** The authority uses OS-level local IPC rather than a
  TCP port so browsers and remote callers cannot connect to it.
- **Isolated previews:** HTML previews run in a sandboxed frame with their own
  origin, isolated from editor privileges and local IPC. They read files only
  through a dedicated protocol that serves the folder they belong to, without
  its hidden files, and cannot reach the network. What a preview reports to the
  window is treated as untrusted input. Markdown is turned into elements, never
  into markup.
- **Leaving the app is asked first:** A link in a document or an answer shows
  its address and opens in the browser only after the user agrees.
