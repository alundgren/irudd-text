import type { DocumentUri, SelectionRange, TextChange, ViewportSnapshot } from "@irudd-text/core";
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
let currentSurface: EditorSurface | undefined;
let currentController: EditorController | undefined;

function renderStatus(message?: string): void {
  const dirtyMark = currentDirty ? " *" : "";
  activePathLabel.textContent = currentUri ? `${currentUri}${dirtyMark}` : "";
  conflictBanner.dataset["visible"] = currentConflict ? "true" : "false";
  if (message !== undefined) {
    statusText.textContent = message;
  }
}

async function resyncCurrentBuffer(): Promise<void> {
  if (!currentUri) {
    return;
  }
  const snapshot = await bridge.getBufferSnapshot(currentUri);
  if (!snapshot || !currentSurface) {
    return;
  }
  currentDirty = snapshot.summary.dirty;
  currentConflict = snapshot.summary.hasDiskConflict;
  currentSurface.resync(snapshot.content, snapshot.summary.rev, snapshot.selection);
  renderStatus("");
}

async function saveCurrentBuffer(): Promise<void> {
  if (!currentUri) {
    return;
  }
  const result = await bridge.saveBuffer(currentUri);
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
}

async function mountBuffer(uri: DocumentUri): Promise<void> {
  const snapshot = await bridge.getBufferSnapshot(uri);
  if (!snapshot) {
    return;
  }
  currentSurface?.destroy();
  currentUri = uri;
  currentDirty = snapshot.summary.dirty;
  currentConflict = snapshot.summary.hasDiskConflict;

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
            void resyncCurrentBuffer();
          }
        });
    },
    onRequestResync: () => {
      void resyncCurrentBuffer();
    },
  });

  const surface = new EditorSurface({
    container: editorHost,
    controller,
    onSaveRequest: () => {
      void saveCurrentBuffer();
    },
    onUndoRequest: () => {
      void bridge.undo(uri);
    },
    onRedoRequest: () => {
      void bridge.redo(uri);
    },
    onSelectionChange: (selection) => {
      void bridge.updateSelection(uri, selection);
    },
    onViewportChange: (viewport) => {
      void bridge.updateViewport(viewport);
    },
  });

  currentController = controller;
  currentSurface = surface;
  surface.revealSelection();
  surface.focus();
  renderStatus("");
}

function handleAuthorityEvent(event: AuthorityEvent): void {
  if (event.kind === "active_buffer_changed") {
    void mountBuffer(event.uri);
    return;
  }
  if (event.kind === "buffer_committed" && event.uri === currentUri && currentSurface) {
    currentDirty = event.dirty;
    currentSurface.receiveCommit({
      rev: event.rev,
      clientEditId: event.clientEditId,
      changes: event.changes,
    });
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
  void bridge.openFileDialog().then((opened) => {
    if (opened) {
      void mountBuffer(opened.uri);
    }
  });
});

newButton.addEventListener("click", () => {
  void bridge.createUntitled("").then((created) => {
    void mountBuffer(created.uri);
  });
});

saveButton.addEventListener("click", () => {
  void saveCurrentBuffer();
});

reloadDiskButton.addEventListener("click", () => {
  if (!currentUri) return;
  void bridge.resolveDiskConflict(currentUri, "reload_disk").then(() => resyncCurrentBuffer());
});

keepBufferButton.addEventListener("click", () => {
  if (!currentUri) return;
  void bridge.resolveDiskConflict(currentUri, "keep_buffer").then((summary) => {
    currentConflict = summary.hasDiskConflict;
    currentDirty = summary.dirty;
    renderStatus("");
  });
});

bridge.onAuthorityEvent(handleAuthorityEvent);
bridge.onMenuAction((action) => {
  if (action === "open") {
    openButton.click();
  } else if (action === "new") {
    newButton.click();
  } else if (action === "save") {
    void saveCurrentBuffer();
  } else if (action === "undo" && currentUri) {
    void bridge.undo(currentUri);
  } else if (action === "redo" && currentUri) {
    void bridge.redo(currentUri);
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
  if (currentController) {
    renderStatus("");
  }
}

void init();
