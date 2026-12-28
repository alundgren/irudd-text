import type {
  AuthorityCalls,
  AuthorityEvent,
  AuthorityParams,
  AuthorityResult,
  OpenFileResult,
  PersistedFolderRecord,
} from "@irudd-text/authority";
import type { DocumentUri } from "@irudd-text/core";

export type MenuAction =
  | "new"
  | "open"
  | "openFolder"
  | "save"
  | "close"
  | "undo"
  | "redo"
  | "selectAll"
  | "find"
  | "findInFolder"
  | "goToFile"
  | "toggleFiles"
  | "toggleDrawer"
  | "sendMarks"
  | "markSelection"
  | "stash"
  | "backToFiles"
  | "putAway"
  | "previousFile"
  | "closeUp"
  | "zoomIn"
  | "zoomOut"
  | "nextInStash"
  | "previousInStash";

export const MENU_ACTION_ACCELERATORS = {
  new: ["CmdOrCtrl+N"],
  open: ["CmdOrCtrl+O"],
  openFolder: ["CmdOrCtrl+Shift+O"],
  save: ["CmdOrCtrl+S"],
  close: ["CmdOrCtrl+W"],
  undo: ["CmdOrCtrl+Z"],
  redo: ["CmdOrCtrl+Shift+Z", "CmdOrCtrl+Y"],
  selectAll: ["CmdOrCtrl+A"],
  find: ["CmdOrCtrl+F"],
  findInFolder: ["CmdOrCtrl+Shift+F"],
  goToFile: ["CmdOrCtrl+P"],
  toggleFiles: ["CmdOrCtrl+B"],
  toggleDrawer: ["CmdOrCtrl+,"],
  sendMarks: ["CmdOrCtrl+Enter"],
  markSelection: ["CmdOrCtrl+Shift+M"],
  stash: ["CmdOrCtrl+9"],
  backToFiles: ["CmdOrCtrl+0"],
  putAway: ["CmdOrCtrl+D"],
  previousFile: ["CmdOrCtrl+J"],
  closeUp: ["CmdOrCtrl+E"],
  zoomIn: ["CmdOrCtrl+Plus", "CmdOrCtrl+="],
  zoomOut: ["CmdOrCtrl+-"],
  nextInStash: ["CmdOrCtrl+PageDown"],
  previousInStash: ["CmdOrCtrl+PageUp"],
} as const satisfies Record<MenuAction, readonly [string, ...string[]]>;

export const FORWARDED_AUTHORITY_METHODS = [
  "getEditorState",
  "openFolder",
  "folderAround",
  "listFolderFiles",
  "createFile",
  "createFolder",
  "renameEntry",
  "deleteEntry",
  "readDirectory",
  "watchDirectory",
  "unwatchDirectory",
  "getExpandedPaths",
  "saveExpandedPaths",
  "searchFolder",
  "openFile",
  "createUntitled",
  "closeBuffer",
  "leaveBuffer",
  "getBufferSnapshot",
  "applyRawChanges",
  "saveBuffer",
  "undo",
  "redo",
  "resolveDiskConflict",
  "updateSelection",
  "updateViewport",
  "loadDesk",
  "loadArrangement",
  "saveArrangement",
  "saveSettings",
  "askQuestion",
  "wipeMarks",
  "wipeAnswer",
  "windowAnswered",
] as const satisfies readonly (keyof AuthorityCalls)[];

export const AUTHORITY_PORT_REQUEST_CHANNEL = "irudd:authority:requestPort";
export const AUTHORITY_PORT_CHANNEL = "irudd:authority:port";

export type ForwardedAuthorityMethod = (typeof FORWARDED_AUTHORITY_METHODS)[number];

export const CANCELLED_IPC_RESULT_TAG = "__iruddCancelled" as const;

export interface CancelledIpcResult {
  readonly [CANCELLED_IPC_RESULT_TAG]: true;
}

export interface ForwardedCallOptions {
  readonly cancellationId?: string | undefined;
}

export type ForwardedAuthorityCalls = {
  readonly [Method in ForwardedAuthorityMethod]: (
    params: AuthorityParams<Method>,
    options?: ForwardedCallOptions,
  ) => Promise<AuthorityResult<Method>>;
};

export const PREVIEW_SCHEME = "irudd-preview";

export interface PictureArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface UpdateStatus {
  readonly phase: "unmanaged" | "idle" | "checking" | "building" | "ready" | "error";
  readonly message: string;
  readonly currentCommit?: string | undefined;
  readonly nextCommit?: string | undefined;
  readonly output?: string | undefined;
  readonly restarting?: boolean | undefined;
  readonly restartFailed?: boolean | undefined;
}

export type DefaultFilesOutcome = "asked" | "nothingLeft";

export interface ShellCalls {
  readonly revealWindow: () => Promise<void>;
  readonly openFileDialog: () => Promise<OpenFileResult | null>;
  readonly openFolderDialog: () => Promise<PersistedFolderRecord | null>;
  readonly saveUntitledFile: (params: {
    readonly uri: DocumentUri;
  }) => Promise<OpenFileResult | null>;
  readonly takePictures: (params: {
    readonly areas?: readonly PictureArea[] | undefined;
    readonly maxWidth?: number | undefined;
  }) => Promise<readonly string[]>;
  readonly getPreviewUrl: (params: { readonly uri: DocumentUri }) => Promise<string | null>;
  readonly openLink: (params: { readonly url: string }) => Promise<void>;
  readonly canChooseDefaultFiles: () => Promise<boolean>;
  readonly chooseDefaultFiles: () => Promise<DefaultFilesOutcome>;
  readonly getUpdateStatus: () => Promise<UpdateStatus>;
  readonly checkForUpdates: () => Promise<void>;
  readonly cancelUpdate: () => Promise<void>;
  readonly restartToUpdate: () => Promise<void>;
  readonly cancelAuthorityCall: (cancellationId: string) => Promise<void>;
}

export const SHELL_CALL_CHANNELS = {
  revealWindow: "irudd:shell:revealWindow",
  openFileDialog: "irudd:shell:openFileDialog",
  openFolderDialog: "irudd:shell:openFolderDialog",
  saveUntitledFile: "irudd:shell:saveUntitledFile",
  takePictures: "irudd:shell:takePictures",
  getPreviewUrl: "irudd:shell:getPreviewUrl",
  openLink: "irudd:shell:openLink",
  canChooseDefaultFiles: "irudd:shell:canChooseDefaultFiles",
  chooseDefaultFiles: "irudd:shell:chooseDefaultFiles",
  getUpdateStatus: "irudd:shell:getUpdateStatus",
  checkForUpdates: "irudd:shell:checkForUpdates",
  cancelUpdate: "irudd:shell:cancelUpdate",
  restartToUpdate: "irudd:shell:restartToUpdate",
} as const satisfies Record<Exclude<keyof ShellCalls, "cancelAuthorityCall">, string>;

export interface ShellEventPayloads {
  readonly authorityEvent: AuthorityEvent;
  readonly menuAction: MenuAction;
  readonly authorityLost: string;
  readonly problem: string;
  readonly updateStatus: UpdateStatus;
}

export type ShellEventName = keyof ShellEventPayloads;
export type MainShellEventName = Exclude<ShellEventName, "authorityEvent">;

export const SHELL_EVENT_CHANNELS = {
  menuAction: "irudd:event:menuAction",
  authorityLost: "irudd:event:authorityLost",
  problem: "irudd:event:problem",
  updateStatus: "irudd:event:updateStatus",
} as const satisfies Record<MainShellEventName, string>;

export type ShellEventSubscriptions = {
  readonly [EventName in ShellEventName as `on${Capitalize<EventName>}`]: (
    listener: (payload: ShellEventPayloads[EventName]) => void,
  ) => () => void;
};

export type DesktopBridge = ForwardedAuthorityCalls & ShellCalls & ShellEventSubscriptions;
