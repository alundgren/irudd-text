import path from "node:path";
import * as Schema from "effect/Schema";
import {
  DocumentUriSchema,
  PictureMaxWidthSchema,
  type AuthorityIpcClient,
} from "@irudd-text/authority";
import {
  MessageChannelMain,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainEvent,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from "electron";
import type { AuthorityHost } from "./authority-host.ts";
import { createAuthorityPortRequestHandler } from "./authority-port-broker.ts";
import { resolveDefaultDialogDirectory, type DialogKind } from "./dialog-paths.ts";
import type { AppUpdates } from "./installation/updates.ts";
import { WINDOWS_DEFAULT_FILES_URL } from "./installation/windows-installation.ts";
import { MAX_PICTURES_AT_ONCE, type MarkPictures } from "./mark-pictures.ts";
import type { PreviewFiles } from "./preview-protocol.ts";
import {
  AUTHORITY_PORT_REQUEST_CHANNEL,
  SHELL_CALL_CHANNELS,
  type ShellCalls,
} from "../ipc.contract.ts";

export interface RunningAuthority {
  readonly host: AuthorityHost;
  readonly pictures: MarkPictures;
}

export interface RegisterIpcHandlersOptions {
  readonly authority: Promise<RunningAuthority>;
  readonly previews: PreviewFiles;
  readonly getMainWindow: () => BrowserWindow | undefined;
  readonly revealWindow: () => void;
  readonly assertShellSender: (event: Pick<IpcMainEvent, "senderFrame">) => void;
  readonly getAuthorityLostReason: () => string | undefined;
  readonly canChooseDefaultFiles: boolean;
  readonly updates: AppUpdates;
  readonly onRestartToUpdate: () => Promise<void>;
}

type MainShellCalls = Omit<ShellCalls, "cancelAuthorityCall">;

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const decodeUriParams = Schema.decodeUnknownSync(Schema.Struct({ uri: DocumentUriSchema }));
const decodeLinkParams = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }));
export const decodePictureParams = Schema.decodeUnknownSync(
  Schema.Struct({
    areas: Schema.optional(
      Schema.Array(
        Schema.Struct({
          x: Schema.Finite,
          y: Schema.Finite,
          width: Schema.Finite,
          height: Schema.Finite,
        }),
      ).check(Schema.isMaxLength(MAX_PICTURES_AT_ONCE)),
    ),
    maxWidth: Schema.optional(PictureMaxWidthSchema),
  }),
);

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): void {
  const {
    authority,
    previews,
    getMainWindow,
    revealWindow,
    assertShellSender,
    getAuthorityLostReason,
    canChooseDefaultFiles,
    updates,
    onRestartToUpdate,
  } = options;
  const authorityClient = async (): Promise<AuthorityIpcClient> => (await authority).host.client;
  let lastFileDirectory: string | undefined;
  const defaultDialogPath = async (kind: DialogKind): Promise<string | undefined> => {
    const state = await authorityClient()
      .then((client) => client.call("getEditorState", {}))
      .catch(() => undefined);
    return resolveDefaultDialogDirectory({ kind, state, lastFileDirectory }).catch(() => undefined);
  };
  const choosePath = async (kind: "openFile" | "openDirectory"): Promise<string | undefined> => {
    const defaultPath = await defaultDialogPath(
      kind === "openDirectory" ? "openFolder" : "openFile",
    );
    const dialogOptions: OpenDialogOptions = {
      properties: [kind],
      ...(defaultPath === undefined ? {} : { defaultPath }),
    };
    const windowRef = getMainWindow();
    const { canceled, filePaths } = windowRef
      ? await dialog.showOpenDialog(windowRef, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (canceled) {
      return undefined;
    }
    const selected = filePaths[0];
    if (selected !== undefined && kind === "openFile") {
      lastFileDirectory = path.dirname(selected);
    }
    return selected;
  };
  const handleFromShell = (channel: string, respond: (args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      assertShellSender(event);
      return respond(args);
    });
  };

  ipcMain.on(
    AUTHORITY_PORT_REQUEST_CHANNEL,
    createAuthorityPortRequestHandler({
      authority,
      getMainWindow,
      assertShellSender,
      getAuthorityLostReason,
      createMessageChannel: () => new MessageChannelMain(),
    }),
  );

  const shellCalls: MainShellCalls = {
    revealWindow: () => Promise.resolve(revealWindow()),
    openFileDialog: async () => {
      const selected = await choosePath("openFile");
      return selected === undefined
        ? null
        : (await authorityClient()).call("openFile", { path: selected });
    },
    openFolderDialog: async () => {
      const selected = await choosePath("openDirectory");
      return selected === undefined
        ? null
        : (await authorityClient()).call("openFolder", { path: selected });
    },
    saveUntitledFile: async (params) => {
      const { uri } = decodeUriParams(params);
      const defaultPath = await defaultDialogPath("saveFile");
      const dialogOptions: SaveDialogOptions = defaultPath === undefined ? {} : { defaultPath };
      const windowRef = getMainWindow();
      const { canceled, filePath } = windowRef
        ? await dialog.showSaveDialog(windowRef, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions);
      if (canceled || !filePath) {
        return null;
      }
      lastFileDirectory = path.dirname(filePath);
      return (await authorityClient()).call("saveUntitledAs", { uri, path: filePath });
    },
    takePictures: async (params) => {
      const { pictures } = await authority;
      const { areas, maxWidth } = decodePictureParams(params);
      return pictures.take(areas, { maxWidth });
    },
    getPreviewUrl: (params) => previews.urlFor(decodeUriParams(params).uri),
    openLink: async (params) => {
      const url = new URL(decodeLinkParams(params).url);
      if (LINK_PROTOCOLS.has(url.protocol)) {
        await shell.openExternal(url.href);
      }
    },
    canChooseDefaultFiles: () => Promise.resolve(canChooseDefaultFiles),
    chooseDefaultFiles: () => shell.openExternal(WINDOWS_DEFAULT_FILES_URL),
    getUpdateStatus: () => Promise.resolve(updates.snapshot()),
    checkForUpdates: () => {
      void updates.check();
      return Promise.resolve();
    },
    cancelUpdate: () => updates.cancel(),
    restartToUpdate: () => onRestartToUpdate(),
  };
  for (const [method, channel] of Object.entries(SHELL_CALL_CHANNELS)) {
    handleFromShell(channel, (args): unknown =>
      Reflect.apply(shellCalls[method as keyof MainShellCalls], shellCalls, args),
    );
  }
}
