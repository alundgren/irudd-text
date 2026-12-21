import {
  FORWARDED_AUTHORITY_METHODS,
  type DesktopBridge,
  type ForwardedAuthorityCalls,
  type ForwardedAuthorityMethod,
} from "@irudd-text/desktop/src/ipc.contract.ts";
import {
  DesktopSession,
  type DesktopSessionStatus,
  type MountSurfaceOptions,
} from "@irudd-text/desktop/src/renderer/desktop-session.ts";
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

export class HeadlessWindow {
  readonly session: DesktopSession;
  private mountedSurface: MountSurfaceOptions | undefined;
  private latestStatus: DesktopSessionStatus | undefined;

  constructor(options: { readonly bridge: DesktopBridge; readonly onMount?: () => void }) {
    this.session = new DesktopSession({
      bridge: options.bridge,
      mountSurface: (surface) => {
        const { controller } = surface;
        this.mountedSurface = surface;
        options.onMount?.();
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
          destroy: () => undefined,
        };
      },
      onStatusChange: (status) => {
        this.latestStatus = status;
      },
    });
  }

  get surface(): MountSurfaceOptions | undefined {
    return this.mountedSurface;
  }

  get controller(): EditorController | undefined {
    return this.mountedSurface?.controller;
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
