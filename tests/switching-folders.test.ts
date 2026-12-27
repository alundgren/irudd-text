import type {
  AuthorityEvent,
  PersistedFolderRecord,
  Question,
  SavedArrangement,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DesktopBridge } from "../apps/desktop/src/ipc.contract.ts";
import { stepBack } from "../apps/desktop/src/renderer/app/commands.ts";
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

const ANSWERED_WITH_WORDS: Question = {
  questionId: "q",
  folderId: "A",
  message: "What is this?",
  marks: [],
  picturePaths: [],
  askedAtMs: 0,
  status: "answered",
  answers: [
    { answerId: "one", text: "A test" },
    { answerId: "two", text: "Of answers" },
  ],
};

async function startWindowInFolderA() {
  const wiped: string[] = [];
  const saved = new Map<string | null, readonly DocumentUri[]>();
  let chosenFolder = "";
  let letSlowFileFail: () => void = () => undefined;
  let sendEvent: (event: AuthorityEvent) => void = () => undefined;
  const bridge: Partial<DesktopBridge> = {
    loadDesk: () =>
      Promise.resolve({
        settings: null,
        folder: folder("A"),
        homePath: "/",
        arrangement: ARRANGEMENTS["A"]!,
        questions: [],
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
    wipeAnswer: ({ answerId }) => {
      wiped.push(answerId);
      return Promise.resolve();
    },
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
    openFolderDialog: () => {
      const opened = folder(chosenFolder);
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
    leaveBuffer: () => Promise.resolve(),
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
    wiped,
    saved,
    letSlowFileFail: () => letSlowFileFail(),
    sendEvent: (event: AuthorityEvent) => sendEvent(event),
    chooseFolder: (name: string) => {
      chosenFolder = name;
      return desk.openFolderDialog();
    },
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
    const { desk, chooseFolder, saved, letSlowFileFail, shownFiles } = await startWindowInFolderA();
    const slow = chooseFolder("B");
    await waitForPendingWork();
    const fast = chooseFolder("C");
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
    const { desk, chooseFolder } = await startWindowInFolderA();
    desk.arrangement.set({
      sheets: [{ uri: UNSAVED_FILE, view: "text", stashed: false }],
      shown: [UNSAVED_FILE],
      share: 0.5,
      loneAt: "full",
      activeUri: UNSAVED_FILE,
    });
    const status = { uri: UNSAVED_FILE, dirty: true, hasDiskConflict: false };
    desk.fileStatus.set(new Map([[UNSAVED_FILE, { ...status, readOnly: false, message: "" }]]));

    await chooseFolder("C");
    expect(desk.fileStatus.get().has(UNSAVED_FILE)).toBe(false);
  });

  it("closes the answer card when its question is wiped", async () => {
    const { desk, sendEvent } = await startWindowInFolderA();
    desk.state.patch({ openReplyId: "q" });
    sendEvent({ kind: "question_removed", questionId: "q" });
    expect(desk.state.get().openReplyId).toBeUndefined();
  });

  it("steps back from a closing question first, then wipes every answer on the card", async () => {
    const { desk, wiped } = await startWindowInFolderA();
    desk.glass.questionChanged(ANSWERED_WITH_WORDS);
    desk.state.patch({ openReplyId: "q", closingUri: UNSAVED_FILE });
    stepBack(desk);
    expect(desk.state.get()).toMatchObject({ openReplyId: "q", closingUri: undefined });
    expect(wiped).toEqual([]);
    stepBack(desk);
    expect(desk.state.get().openReplyId).toBeUndefined();
    expect(desk.glass.state.get().unseenAnswerIds.size).toBe(0);
    expect(wiped).toEqual(["one", "two"]);
  });

  it("wipes answers whose card was closed early once the agent finishes without more words", async () => {
    const { desk, sendEvent, wiped } = await startWindowInFolderA();
    desk.glass.questionChanged({ ...ANSWERED_WITH_WORDS, status: "looking" });
    desk.state.patch({ openReplyId: "q" });
    desk.closeReply();
    expect(wiped).toEqual([]);
    sendEvent({ kind: "question_changed", question: ANSWERED_WITH_WORDS });
    expect(wiped).toEqual(["one", "two"]);
  });
});
