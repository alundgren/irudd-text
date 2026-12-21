import type { AuthorityCalls, AuthorityEvent, OpenFileResult } from "@irudd-text/authority";

export type MenuAction = "new" | "open" | "save" | "undo" | "redo" | "selectAll";

export const MENU_ACTION_ACCELERATORS = {
  new: ["CmdOrCtrl+N"],
  open: ["CmdOrCtrl+O"],
  save: ["CmdOrCtrl+S"],
  undo: ["CmdOrCtrl+Z"],
  redo: ["CmdOrCtrl+Shift+Z", "CmdOrCtrl+Y"],
  selectAll: ["CmdOrCtrl+A"],
} as const satisfies Record<MenuAction, readonly [string, ...string[]]>;

export const FORWARDED_AUTHORITY_METHODS = [
  "getEditorState",
  "createUntitled",
  "getBufferSnapshot",
  "applyRawChanges",
  "saveBuffer",
  "undo",
  "redo",
  "resolveDiskConflict",
  "updateSelection",
  "updateViewport",
] as const satisfies readonly (keyof AuthorityCalls)[];

export const FORWARDED_AUTHORITY_CHANNEL_PREFIX = "irudd:authority:";

export type ForwardedAuthorityMethod = (typeof FORWARDED_AUTHORITY_METHODS)[number];

export type ForwardedAuthorityCalls = Pick<AuthorityCalls, ForwardedAuthorityMethod>;

export interface ShellCalls {
  readonly openFileDialog: () => Promise<OpenFileResult | null>;
}

export const SHELL_CALL_CHANNELS = {
  openFileDialog: "irudd:shell:openFileDialog",
} as const satisfies Record<keyof ShellCalls, string>;

export interface ShellEventPayloads {
  readonly authorityEvent: AuthorityEvent;
  readonly menuAction: MenuAction;
  readonly authorityLost: string;
}

export const SHELL_EVENT_CHANNELS = {
  authorityEvent: "irudd:event:authorityEvent",
  menuAction: "irudd:event:menuAction",
  authorityLost: "irudd:event:authorityLost",
} as const satisfies Record<keyof ShellEventPayloads, string>;

export type ShellEventName = keyof ShellEventPayloads;

export type ShellEventSubscriptions = {
  readonly [EventName in ShellEventName as `on${Capitalize<EventName>}`]: (
    listener: (payload: ShellEventPayloads[EventName]) => void,
  ) => () => void;
};

export type DesktopBridge = ForwardedAuthorityCalls & ShellCalls & ShellEventSubscriptions;
