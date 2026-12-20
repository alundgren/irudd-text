import {
  HUMAN_ACTOR_ID,
  type DocumentUri,
  type SelectionRange,
  type TextChange,
  type ViewportSnapshot,
} from "@irudd-text/core";
import type {
  AuthorityEvent,
  BufferEditOutcome,
  EditorStateSnapshot,
  OpenBufferSummary,
  OpenFileResult,
  SaveBufferResult,
} from "@irudd-text/authority";
import { EditorController, EditorSurface } from "@irudd-text/editor-view";

interface DesktopBridge {
  getState(): Promise<EditorStateSnapshot>;
  openFile(
    filePath: string,
    options?: { readonly line?: number; readonly column?: number },
  ): Promise<OpenFileResult>;
  openFileDialog(): Promise<OpenFileResult | null>;
  createUntitled(content?: string): Promise<OpenFileResult>;
  getBufferSnapshot(uri: DocumentUri): Promise<{
    readonly summary: OpenBufferSummary;
    readonly content: string;
    readonly selection: SelectionRange;
    readonly diskConflictContent?: string | undefined;
  } | null>;
  applyRawChanges(payload: {
    readonly uri: DocumentUri;
    readonly baseRev: number;
    readonly changes: readonly TextChange[];
    readonly clientEditId?: string;
    readonly selectionAfter?: SelectionRange;
    readonly groupable?: boolean;
  }): Promise<BufferEditOutcome>;
  saveBuffer(uri: DocumentUri, options?: { readonly force?: boolean }): Promise<SaveBufferResult>;
  undo(uri: DocumentUri): Promise<BufferEditOutcome>;
  redo(uri: DocumentUri): Promise<BufferEditOutcome>;
  resolveDiskConflict(
    uri: DocumentUri,
    resolution: "keep_buffer" | "reload_disk",
  ): Promise<OpenBufferSummary>;
  updateSelection(uri: DocumentUri, selection: SelectionRange): Promise<void>;
  updateViewport(snapshot: ViewportSnapshot): Promise<void>;
  onAuthorityEvent(listener: (event: AuthorityEvent) => void): () => void;
  onMenuAction(listener: (action: string) => void): () => void;
  onAuthorityLost(listener: (reason: string) => void): () => void;
}

declare global {
  interface Window {
    readonly iruddDesktop: DesktopBridge;
  }
}

const bridge = window.iruddDesktop;
const editorHost = document.getElementById("editorHost") as HTMLElement;
const activePathLabel = document.getElementById("activePath") as HTMLElement;
const statusText = document.getElementById("statusText") as HTMLElement;
const conflictBanner = document.getElementById("conflictBanner") as HTMLElement;
const openButton = document.getElementById("openButton") as HTMLButtonElement;
const newButton = document.getElementById("newButton") as HTMLButtonElement;
const saveButton = document.getElementById("saveButton") as HTMLButtonElement;
const reloadDiskButton = document.getElementById("reloadDiskButton") as HTMLButtonElement;
const keepBufferButton = document.getElementById("keepBufferButton") as HTMLButtonElement;

const SESSION_PREFIX = `win-${Math.random().toString(36).slice(2, 10)}`;

let currentUri: DocumentUri | undefined;
let currentDirty = false;
let currentConflict = false;
let authorityDisconnected = false;
let currentSurface: EditorSurface | undefined;
let currentController: EditorController | undefined;
let mountSequence = 0;
let resyncInFlight: Promise<void> | undefined;

function renderStatus(message?: string): void {
  const dirtyMark = currentDirty ? " *" : "";
  activePathLabel.textContent = currentUri ? `${currentUri}${dirtyMark}` : "";
  conflictBanner.dataset["visible"] = currentConflict ? "true" : "false";
  if (message !== undefined) {
    statusText.textContent = message;
  }
}

async function resyncCurrentBuffer(): Promise<void> {
  if (!currentUri || authorityDisconnected) {
    return;
  }
  if (resyncInFlight) {
    return resyncInFlight;
  }
  const targetUri = currentUri;
  resyncInFlight = (async () => {
    try {
      const snapshot = await bridge.getBufferSnapshot(targetUri);
      if (!snapshot || !currentSurface || currentUri !== targetUri) {
        return;
      }
      currentDirty = snapshot.summary.dirty;
      currentConflict = snapshot.summary.hasDiskConflict;
      currentSurface.resync(snapshot.content, snapshot.summary.rev, snapshot.selection);
      renderStatus("");
    } catch (error) {
      renderStatus(error instanceof Error ? error.message : String(error));
    }
  })().finally(() => {
    resyncInFlight = undefined;
  });
  return resyncInFlight;
}

async function saveCurrentBuffer(): Promise<void> {
  if (!currentUri || !currentController || authorityDisconnected) {
    return;
  }
  const targetUri = currentUri;
  await currentController.whenSettled();
  if (currentUri !== targetUri) {
    return;
  }
  try {
    const result = await bridge.saveBuffer(targetUri);
    if (result.saved) {
      currentDirty = false;
      currentConflict = false;
      renderStatus("Saved");
    } else if (result.conflict) {
      currentConflict = true;
      renderStatus("Disk conflict");
    } else {
      renderStatus(result.error ?? "Save failed");
    }
  } catch (error) {
    renderStatus(error instanceof Error ? error.message : String(error));
  }
}

async function undoCurrentBuffer(): Promise<void> {
  if (!currentUri || !currentController || authorityDisconnected) {
    return;
  }
  const targetUri = currentUri;
  await currentController.whenSettled();
  if (currentUri !== targetUri) {
    return;
  }
  try {
    await bridge.undo(targetUri);
  } catch (error) {
    renderStatus(error instanceof Error ? error.message : String(error));
  }
}

async function redoCurrentBuffer(): Promise<void> {
  if (!currentUri || !currentController || authorityDisconnected) {
    return;
  }
  const targetUri = currentUri;
  await currentController.whenSettled();
  if (currentUri !== targetUri) {
    return;
  }
  try {
    await bridge.redo(targetUri);
  } catch (error) {
    renderStatus(error instanceof Error ? error.message : String(error));
  }
}

function createMountedController(
  uri: DocumentUri,
  snapshot: {
    readonly summary: OpenBufferSummary;
    readonly content: string;
    readonly selection: SelectionRange;
  },
): EditorController {
  const controller = new EditorController({
    uri,
    content: snapshot.content,
    rev: snapshot.summary.rev,
    selection: snapshot.selection,
    readOnly: snapshot.summary.readOnly,
    sessionPrefix: SESSION_PREFIX,
    onSendEdit: (outbound) => {
      void bridge
        .applyRawChanges({
          uri,
          baseRev: outbound.baseRev,
          changes: outbound.changes,
          clientEditId: outbound.clientEditId,
          selectionAfter: controller.selection,
          groupable: true,
        })
        .then((outcome) => {
          if (!outcome.applied) {
            renderStatus(outcome.error ?? "Edit rejected; resyncing");
            void resyncCurrentBuffer();
          }
        })
        .catch((error: unknown) => {
          renderStatus(error instanceof Error ? error.message : String(error));
          void resyncCurrentBuffer();
        });
    },
    onRequestResync: () => {
      void resyncCurrentBuffer();
    },
  });
  return controller;
}

function applyJumpIfPresent(
  controller: EditorController,
  surface: EditorSurface,
  jumpTarget?: { readonly line?: number | undefined; readonly column?: number | undefined },
): void {
  if (jumpTarget?.line === undefined) {
    surface.revealSelection("nearest");
    return;
  }
  controller.moveToLineColumn(jumpTarget.line, jumpTarget.column ?? 1);
  surface.revealSelection("center");
}

function createMountedSurface(uri: DocumentUri, controller: EditorController): EditorSurface {
  return new EditorSurface({
    container: editorHost,
    controller,
    onSaveRequest: () => {
      void saveCurrentBuffer();
    },
    onUndoRequest: () => {
      void undoCurrentBuffer();
    },
    onRedoRequest: () => {
      void redoCurrentBuffer();
    },
    onSelectionChange: (selection) => {
      void bridge.updateSelection(uri, selection).catch(() => undefined);
    },
    onViewportChange: (viewport) => {
      void bridge.updateViewport(viewport).catch(() => undefined);
    },
  });
}

async function mountBuffer(
  uri: DocumentUri,
  jumpTarget?: { readonly line?: number | undefined; readonly column?: number | undefined },
): Promise<void> {
  if (authorityDisconnected) {
    return;
  }
  if (uri === currentUri && currentController && currentSurface) {
    applyJumpIfPresent(currentController, currentSurface, jumpTarget);
    currentSurface.focus();
    return;
  }

  const token = ++mountSequence;
  if (currentController) {
    await currentController.whenSettled();
  }
  if (token !== mountSequence) {
    return;
  }

  const snapshot = await bridge.getBufferSnapshot(uri);
  if (!snapshot || token !== mountSequence) {
    return;
  }

  currentSurface?.destroy();
  currentUri = uri;
  currentDirty = snapshot.summary.dirty;
  currentConflict = snapshot.summary.hasDiskConflict;

  const controller = createMountedController(uri, snapshot);
  const surface = createMountedSurface(uri, controller);
  currentController = controller;
  currentSurface = surface;
  applyJumpIfPresent(controller, surface, jumpTarget);
  surface.focus();
  renderStatus("");
}

function handleAuthorityEvent(event: AuthorityEvent): void {
  if (event.kind === "active_buffer_changed") {
    void mountBuffer(event.uri, { line: event.line, column: event.column });
    return;
  }
  if (event.kind === "buffer_committed" && event.uri === currentUri && currentSurface) {
    currentDirty = event.dirty;
    currentSurface.receiveCommit({
      rev: event.rev,
      clientEditId: event.clientEditId,
      changes: event.changes,
    });
    const isAuthorityHumanAction =
      event.actorId === HUMAN_ACTOR_ID &&
      (event.clientEditId === undefined || !event.clientEditId.startsWith(`${SESSION_PREFIX}-`));
    if (isAuthorityHumanAction && currentController) {
      currentController.setSelection(event.humanSelection);
      currentSurface.revealSelection("nearest");
    }
    renderStatus("");
    return;
  }
  if (event.kind === "disk_conflict" && event.uri === currentUri) {
    currentConflict = true;
    renderStatus("Disk conflict");
    return;
  }
  if (event.kind === "buffer_saved" && event.uri === currentUri) {
    currentDirty = false;
    currentConflict = false;
    renderStatus("Saved");
  }
}

openButton.addEventListener("click", () => {
  void bridge.openFileDialog().catch((error: unknown) => {
    renderStatus(error instanceof Error ? error.message : String(error));
  });
});

newButton.addEventListener("click", () => {
  void bridge
    .createUntitled("")
    .then((created) => mountBuffer(created.uri))
    .catch((error: unknown) => {
      renderStatus(error instanceof Error ? error.message : String(error));
    });
});

saveButton.addEventListener("click", () => {
  void saveCurrentBuffer();
});

reloadDiskButton.addEventListener("click", () => {
  if (!currentUri) return;
  void bridge
    .resolveDiskConflict(currentUri, "reload_disk")
    .then(() => resyncCurrentBuffer())
    .catch((error: unknown) => {
      renderStatus(error instanceof Error ? error.message : String(error));
    });
});

keepBufferButton.addEventListener("click", () => {
  if (!currentUri) return;
  void bridge
    .resolveDiskConflict(currentUri, "keep_buffer")
    .then((summary) => {
      currentConflict = summary.hasDiskConflict;
      currentDirty = summary.dirty;
      renderStatus("");
    })
    .catch((error: unknown) => {
      renderStatus(error instanceof Error ? error.message : String(error));
    });
});

bridge.onAuthorityEvent(handleAuthorityEvent);
bridge.onAuthorityLost((reason) => {
  authorityDisconnected = true;
  currentController?.setReadOnly(true);
  renderStatus(reason);
});
bridge.onMenuAction((action) => {
  if (action === "open") {
    openButton.click();
  } else if (action === "new") {
    newButton.click();
  } else if (action === "save") {
    void saveCurrentBuffer();
  } else if (action === "undo") {
    void undoCurrentBuffer();
  } else if (action === "redo") {
    void redoCurrentBuffer();
  } else if (action === "selectAll" && currentController && currentSurface) {
    currentController.selectAll();
    currentSurface.refresh();
  }
});

async function init(): Promise<void> {
  const state = await bridge.getState();
  const initialUri = state.activeUri ?? state.buffers[0]?.uri;
  if (initialUri) {
    await mountBuffer(initialUri);
  } else {
    const created = await bridge.createUntitled("");
    await mountBuffer(created.uri);
  }
}

void init();
