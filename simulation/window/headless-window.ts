import {
  FORWARDED_AUTHORITY_METHODS,
  type DesktopBridge,
  type ForwardedAuthorityCalls,
  type ForwardedAuthorityMethod,
  type ShellCalls,
} from "@irudd-text/desktop/src/ipc.contract.ts";
import { DesktopSession } from "@irudd-text/desktop/src/renderer/session/desktop-session.ts";
import type { MountSurfaceOptions } from "@irudd-text/desktop/src/renderer/session/open-file.ts";
import type { DocumentUri } from "@irudd-text/core";
import type { EditorController } from "@irudd-text/editor-view";

export function forwardAuthorityCalls(
  send: (method: ForwardedAuthorityMethod, params: unknown) => Promise<unknown>,
): ForwardedAuthorityCalls {
  const calls = Object.fromEntries(
    FORWARDED_AUTHORITY_METHODS.map((method) => [
      method,
      (params: unknown): Promise<unknown> => send(method, params),
    ]),
  );
  return calls as unknown as ForwardedAuthorityCalls;
}

export const SHELL_CALLS_THAT_CHOOSE_NOTHING: ShellCalls = {
  revealWindow: () => Promise.resolve(),
  openFileDialog: () => Promise.resolve(null),
  openFolderDialog: () => Promise.resolve(null),
  saveUntitledFile: () => Promise.resolve(null),
  takePictures: () => Promise.resolve([]),
  getPreviewUrl: () => Promise.resolve(null),
  openLink: () => Promise.resolve(),
  canChooseDefaultFiles: () => Promise.resolve(false),
  chooseDefaultFiles: () => Promise.resolve("asked"),
  getUpdateStatus: () => Promise.resolve({ phase: "unmanaged", message: "" }),
  checkForUpdates: () => Promise.resolve(),
  cancelUpdate: () => Promise.resolve(),
  restartToUpdate: () => Promise.resolve(),
  cancelAuthorityCall: () => Promise.resolve(),
};

export type MenuChoice = "save" | "undo" | "redo" | "new";

export interface ShownFileStatus {
  readonly uri: DocumentUri | undefined;
  readonly dirty: boolean;
  readonly hasDiskConflict: boolean;
  readonly authorityDisconnected: boolean;
  readonly problem: string | undefined;
}

export class HeadlessWindow {
  readonly session: DesktopSession;
  private readonly mountedSurfaces = new Map<DocumentUri, MountSurfaceOptions>();
  private readonly bridge: DesktopBridge;
  private authorityDisconnected = false;
  private problem: string | undefined;
  private wasToldWhatToShow = false;

  constructor(options: {
    readonly bridge: DesktopBridge;
    readonly onViewportReportDue?: () => void;
  }) {
    const { bridge } = options;
    this.bridge = bridge;
    this.session = new DesktopSession({
      bridge: {
        ...bridge,
        onAuthorityEvent: (listener) =>
          bridge.onAuthorityEvent((event) => {
            this.wasToldWhatToShow ||= event.kind === "active_buffer_changed";
            listener(event);
          }),
      },
      mountSurface: (surface) => {
        const { controller } = surface;
        this.mountedSurfaces.set(controller.uri, surface);
        return {
          focus: () => undefined,
          receiveCommit: (commit) => {
            controller.receiveAuthorityCommit(commit);
          },
          resync: (content, rev, selection) => {
            controller.resync(content, rev, selection);
          },
          revealSelection: () => undefined,
          refresh: () => undefined,
          reportViewport: () => options.onViewportReportDue?.(),
          moveTo: (uri) => {
            this.mountedSurfaces.delete(controller.uri);
            controller.moveTo(uri);
            this.mountedSurfaces.set(uri, surface);
          },
          textChanged: () => undefined,
          destroy: () => {
            this.mountedSurfaces.delete(controller.uri);
          },
        };
      },
      onAuthorityLost: () => {
        this.authorityDisconnected = true;
      },
      onFileProblem: (problem) => {
        this.problem = problem;
      },
    });
  }

  async showActiveFile(): Promise<void> {
    const { activeUri } = await this.bridge.getEditorState({});
    if (activeUri !== undefined && !this.wasToldWhatToShow) {
      await this.session.mountBuffer(activeUri);
    }
  }

  async choose(menu: MenuChoice): Promise<void> {
    if (menu === "new") {
      await this.bridge.createUntitled({});
    } else if (menu === "save") {
      await this.session.activeFile?.save();
    } else {
      await this.session[menu]();
    }
  }

  get surface(): MountSurfaceOptions | undefined {
    const uri = this.session.activeFile?.uri;
    return uri === undefined ? undefined : this.mountedSurfaces.get(uri);
  }

  get controller(): EditorController | undefined {
    return this.surface?.controller;
  }

  get status(): ShownFileStatus {
    const status = this.session.activeFile?.status;
    return {
      uri: status?.uri,
      dirty: status?.dirty ?? false,
      hasDiskConflict: status?.hasDiskConflict ?? false,
      authorityDisconnected: this.authorityDisconnected,
      problem: this.problem,
    };
  }

  requireController(): EditorController {
    const controller = this.controller;
    if (!controller) {
      throw new Error("No editor is mounted.");
    }
    return controller;
  }
}
