import * as Schema from "effect/Schema";
import {
  DocumentUriSchema,
  type AuthorityIpcClient,
  type AuthorityParams,
} from "@irudd-text/authority";
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { AuthorityHost } from "./authority-host.ts";
import type { AppUpdates } from "./installation/updates.ts";
import type { MarkPictures } from "./mark-pictures.ts";
import type { PreviewFiles } from "./preview-protocol.ts";
import { CancellableCalls } from "./cancellable-calls.ts";
import {
  FORWARDED_AUTHORITY_CHANNEL_PREFIX,
  FORWARDED_AUTHORITY_METHODS,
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
  readonly assertShellSender: (event: IpcMainInvokeEvent) => void;
  readonly agentSetup: AgentSetup;
  readonly updates: AppUpdates;
  readonly onRestartToUpdate: () => Promise<void>;
}

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const decodeUriParams = Schema.decodeUnknownSync(Schema.Struct({ uri: DocumentUriSchema }));
const decodeLinkParams = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }));
const decodePictureParams = Schema.decodeUnknownSync(
  Schema.Struct({
    areas: Schema.Array(
      Schema.Struct({
        x: Schema.Finite,
        y: Schema.Finite,
        width: Schema.Finite,
        height: Schema.Finite,
      }),
    ),
  }),
);

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): void {
  const {
    authority,
    previews,
    getMainWindow,
    revealWindow,
    assertShellSender,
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

  const cancellableCalls = new CancellableCalls();
  for (const method of FORWARDED_AUTHORITY_METHODS) {
    handleFromShell(`${FORWARDED_AUTHORITY_CHANNEL_PREFIX}${method}`, ([params, callOptions]) =>
      cancellableCalls.run(callOptions, async (signal) =>
        (await authorityClient()).call(method, params as AuthorityParams<typeof method>, {
          signal,
        }),
      ),
    );
  }

  const shellCalls: ShellCalls = {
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
      return pictures.take(decodePictureParams(params).areas);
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
    cancelAuthorityCall: async (cancellationId) => {
      cancellableCalls.cancel(cancellationId);
    },
  };
  for (const [method, channel] of Object.entries(SHELL_CALL_CHANNELS)) {
    handleFromShell(channel, (args): unknown =>
      Reflect.apply(shellCalls[method as keyof ShellCalls], shellCalls, args),
    );
  }
}
