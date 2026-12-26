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
} from "electron";
import type { AuthorityHost } from "./authority-host.ts";
import { createAuthorityPortRequestHandler } from "./authority-port-broker.ts";
import type { AppUpdates } from "./installation/updates.ts";
import { MAX_PICTURES_AT_ONCE, type MarkPictures } from "./mark-pictures.ts";
import type { PreviewFiles } from "./preview-protocol.ts";
import {
  AUTHORITY_PORT_REQUEST_CHANNEL,
  SHELL_CALL_CHANNELS,
  type AgentSetup,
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
  readonly agentSetup: AgentSetup;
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
    agentSetup,
    updates,
    onRestartToUpdate,
  } = options;
  const authorityClient = async (): Promise<AuthorityIpcClient> => (await authority).host.client;
  const choosePath = async (kind: "openFile" | "openDirectory"): Promise<string | undefined> => {
    const windowRef = getMainWindow();
    const { canceled, filePaths } = windowRef
      ? await dialog.showOpenDialog(windowRef, { properties: [kind] })
      : await dialog.showOpenDialog({ properties: [kind] });
    return canceled ? undefined : filePaths[0];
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
      const windowRef = getMainWindow();
      const { canceled, filePath } = windowRef
        ? await dialog.showSaveDialog(windowRef, {})
        : await dialog.showSaveDialog({});
      return canceled || !filePath
        ? null
        : (await authorityClient()).call("saveUntitledAs", { uri, path: filePath });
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
    getAgentSetup: () => Promise.resolve(agentSetup),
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
