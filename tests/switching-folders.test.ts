import type {
  AuthorityEvent,
  PersistedFolderRecord,
  SavedArrangement,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DesktopBridge } from "../apps/desktop/src/ipc.contract.ts";
import { DeskWindow } from "../apps/desktop/src/renderer/app/desk-window.ts";
import { runWindowRequest } from "../apps/desktop/src/renderer/app/window-requests.ts";
import { waitForPendingWork } from "../simulation/engine/delivery-scheduler.ts";

const SLOW_FILE = "file:///B/slow.txt";
const UNSAVED_FILE: DocumentUri = "file:///A/unsaved.txt";

function folder(name: string): PersistedFolderRecord {
  return {
    folderId: name,
    rootPath: `/${name}`,
    rootUri: `file:///${name}`,
    openedAtMs: 0,
  };
}

function arrangementOf(folderId: string, ...uris: readonly DocumentUri[]): SavedArrangement {
  return {
    folderId,
    sheets: uris.map((uri) => ({ uri, view: "preview", stashed: true })),
    shown: uris.slice(0, 1),
    share: 0.5,
    activeUri: uris[0],
    drafts: [],
  };
}

const ARRANGEMENTS: Readonly<Record<string, SavedArrangement>> = {
  A: arrangementOf("A", "file:///A/a.png"),
  B: arrangementOf("B", "file:///B/b.png", SLOW_FILE),
  C: arrangementOf("C", "file:///C/c.png"),
};

async function startWindowInFolderA() {
  const left: DocumentUri[] = [];
  const saved = new Map<string | null, readonly DocumentUri[]>();
  let letSlowFileFail: () => void = () => undefined;
  let sendEvent: (event: AuthorityEvent) => void = () => undefined;
  const bridge: Partial<DesktopBridge> = {
    loadDesk: () =>
      Promise.resolve({
        settings: null,
        folder: folder("A"),
        recentFolders: [],
        arrangement: ARRANGEMENTS["A"]!,
        questions: [],
        scenes: [],
        presence: { canSendMarks: false, agents: [] },
      }),
    getEditorState: () =>
      Promise.resolve({
        folders: [],
        buffers: [],
        activeUri: undefined,
        windowAttached: true,
        viewport: undefined,
      }),
    getExpandedPaths: () => Promise.resolve([]),
    saveSettings: () => Promise.resolve(),
    watchDirectory: ({ path }) => Promise.resolve({ path }),
    unwatchDirectory: () => Promise.resolve(),
    readDirectory: ({ path }) =>
      Promise.resolve({
        path,
        uri: `file://${path}`,
        entries: [],
        totalEntries: 0,
        truncated: false,
      }),
    openFolder: ({ path }) => {
      const opened = folder(path.slice(1));
      sendEvent({ kind: "folder_opened", folder: opened });
      return Promise.resolve(opened);
    },
    loadArrangement: ({ folderId }) => Promise.resolve(ARRANGEMENTS[folderId ?? ""] ?? null),
    saveArrangement: ({ folderId, sheets }) => {
      saved.set(
        folderId,
        sheets.map((sheet) => sheet.uri),
      );
      return Promise.resolve();
    },
    getBufferSnapshot: () => Promise.resolve(null),
    openFile: () =>
      new Promise((_resolve, reject) => {
        letSlowFileFail = () => reject(new Error("gone"));
      }),
    leaveBuffer: ({ uri }) => {
      left.push(uri);
      return Promise.resolve();
    },
    onAuthorityEvent: (listener) => {
      sendEvent = listener;
      return () => undefined;
    },
    onAuthorityLost: () => () => undefined,
  };
  const desk = new DeskWindow(bridge as DesktopBridge, runWindowRequest);
  await desk.start();
  return {
    desk,
    saved,
    left,
    letSlowFileFail: () => letSlowFileFail(),
    sendEvent: (event: AuthorityEvent) => sendEvent(event),
    shownFiles: () => desk.arrangement.get().sheets.map((sheet) => sheet.uri),
  };
}

beforeEach(() => {
  vi.stubGlobal("document", {
    documentElement: { style: { setProperty: () => undefined } },
    createElement: () => ({ getContext: () => null }),
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("switching folders", () => {
  it("ends in the folder asked for last, and every folder keeps its own files", async () => {
    const { desk, saved, letSlowFileFail, shownFiles } = await startWindowInFolderA();
    const slow = desk.openFolder(folder("B"));
    await waitForPendingWork();
    const fast = desk.openFolder(folder("C"));
    await waitForPendingWork();
    letSlowFileFail();
    await Promise.all([slow, fast]);
    await waitForPendingWork();

    expect(desk.state.get().folder?.folderId).toBe("C");
    expect(shownFiles()).toEqual(["file:///C/c.png"]);
    expect(Object.fromEntries(saved)).toEqual({
      A: ["file:///A/a.png"],
      B: ["file:///B/b.png"],
      C: ["file:///C/c.png"],
    });
  });

  it("starts afresh with files it left behind, so they are drawn on return", async () => {
    const { desk } = await startWindowInFolderA();
    desk.arrangement.set({
      sheets: [{ uri: UNSAVED_FILE, view: "text", stashed: false }],
      shown: [UNSAVED_FILE],
      share: 0.5,
      loneAt: "full",
      activeUri: UNSAVED_FILE,
    });
    const status = { uri: UNSAVED_FILE, dirty: true, hasDiskConflict: false };
    desk.fileStatus.set(new Map([[UNSAVED_FILE, { ...status, readOnly: false, message: "" }]]));

    await desk.openFolder(folder("C"));
    expect(desk.fileStatus.get().has(UNSAVED_FILE)).toBe(false);
  });

  it("lets go of the files an agent laid out when the user goes back to their own", async () => {
    const { desk, left, shownFiles } = await startWindowInFolderA();
    const own = shownFiles();
    const place = { uri: UNSAVED_FILE, anchor: { from: 0, to: 0 } };
    desk.lookAtScene({
      sceneId: "s",
      title: "Two",
      agentName: "helper",
      shownAtMs: 0,
      sheets: [{ place }],
      pointers: [],
    });
    expect(shownFiles()).toEqual([UNSAVED_FILE]);
    desk.backToOwnFiles();
    expect(shownFiles()).toEqual(own);
    expect(left).toEqual([UNSAVED_FILE]);
  });

  it("closes the answer card when its question is wiped", async () => {
    const { desk, sendEvent } = await startWindowInFolderA();
    desk.state.patch({ openReplyId: "q" });
    sendEvent({ kind: "question_removed", questionId: "q" });
    expect(desk.state.get().openReplyId).toBeUndefined();
  });
});
