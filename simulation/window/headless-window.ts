import {
  FORWARDED_AUTHORITY_METHODS,
  type DesktopBridge,
  type ForwardedAuthorityCalls,
  type ForwardedAuthorityMethod,
  type ShellCalls,
} from "@irudd-text/desktop/src/ipc.contract.ts";
import {
  DesktopSession,
  type DesktopSessionStatus,
} from "@irudd-text/desktop/src/renderer/session/desktop-session.ts";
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
  openFileDialog: () => Promise.resolve(null),
  openFolderDialog: () => Promise.resolve(null),
  saveUntitledFile: () => Promise.resolve(null),
  takePictures: () => Promise.resolve([]),
  getPreviewUrl: () => Promise.resolve(null),
  openLink: () => Promise.resolve(),
  getAgentSetup: () => Promise.resolve({ claudeCommand: "", codexCommand: "", otherClients: "" }),
  cancelAuthorityCall: () => Promise.resolve(),
};

export class HeadlessWindow {
  readonly session: DesktopSession;
  private readonly mountedSurfaces = new Map<DocumentUri, MountSurfaceOptions>();
  private latestStatus: DesktopSessionStatus | undefined;

  constructor(options: {
    readonly bridge: DesktopBridge;
    readonly onViewportReportDue?: () => void;
  }) {
    this.session = new DesktopSession({
      bridge: options.bridge,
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
      onStatusChange: (status) => {
        this.latestStatus = status;
      },
    });
  }

  get surface(): MountSurfaceOptions | undefined {
    const uri = this.session.activeFile?.uri;
    return uri === undefined ? undefined : this.mountedSurfaces.get(uri);
  }

  get controller(): EditorController | undefined {
    return this.surface?.controller;
  }

  get status(): DesktopSessionStatus | undefined {
    return this.latestStatus;
  }

  requireController(): EditorController {
    const controller = this.controller;
    if (!controller) {
      throw new Error("No editor is mounted.");
    }
    return controller;
  }

  requireStatus(): DesktopSessionStatus {
    if (!this.latestStatus) {
      throw new Error("The window has not reported a status yet.");
    }
    return this.latestStatus;
  }
}
