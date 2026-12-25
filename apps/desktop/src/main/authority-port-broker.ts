import {
  AUTHORITY_PORT_CHANNEL,
  FORWARDED_AUTHORITY_METHODS,
  SHELL_EVENT_CHANNELS,
} from "../ipc.contract.ts";

export interface TransferablePort {
  close(): void;
}

export interface PortRequestFrame {
  isDestroyed(): boolean;
}

export interface PortRequestWindow<Port extends TransferablePort> {
  isDestroyed(): boolean;
  readonly webContents: {
    readonly mainFrame: PortRequestFrame;
    postMessage(channel: string, message: unknown, transfer?: Port[]): void;
    send(channel: string, ...args: unknown[]): void;
  };
}

export interface PortAttachmentHost<Port extends TransferablePort> {
  readonly attachRendererPort: (port: Port, allowedMethods?: readonly string[]) => boolean;
}

export interface AuthorityPortRequestHandlerOptions<
  Port extends TransferablePort,
  Frame extends PortRequestFrame,
> {
  readonly authority: Promise<{ readonly host: PortAttachmentHost<Port> }>;
  readonly getMainWindow: () => PortRequestWindow<Port> | undefined;
  readonly assertShellSender: (event: { readonly senderFrame: Frame | null }) => void;
  readonly getAuthorityLostReason: () => string | undefined;
  readonly createMessageChannel: () => { readonly port1: Port; readonly port2: Port };
}

function closePortQuietly(port: TransferablePort): void {
  try {
    port.close();
  } catch {
    return;
  }
}

function isAuthorizedFrame<Frame extends PortRequestFrame>(
  assertShellSender: (event: { readonly senderFrame: Frame | null }) => void,
  senderFrame: Frame | null,
): boolean {
  try {
    assertShellSender({ senderFrame });
    return true;
  } catch {
    return false;
  }
}

export function createAuthorityPortRequestHandler<
  Port extends TransferablePort,
  Frame extends PortRequestFrame,
>(
  options: AuthorityPortRequestHandlerOptions<Port, Frame>,
): (event: { readonly senderFrame: Frame | null }) => void {
  const {
    authority,
    getMainWindow,
    assertShellSender,
    getAuthorityLostReason,
    createMessageChannel,
  } = options;
  let latestRequestSequence = 0;

  const isCurrentMainFrame = (
    windowRef: PortRequestWindow<Port> | undefined,
    senderFrame: Frame | null,
  ): windowRef is PortRequestWindow<Port> =>
    windowRef !== undefined &&
    !windowRef.isDestroyed() &&
    senderFrame !== null &&
    !senderFrame.isDestroyed() &&
    windowRef.webContents.mainFrame === senderFrame &&
    isAuthorizedFrame(assertShellSender, senderFrame);

  return (event) => {
    const { senderFrame } = event;
    if (!isAuthorizedFrame(assertShellSender, senderFrame)) {
      return;
    }
    const requestSequence = ++latestRequestSequence;
    const lostReason = getAuthorityLostReason();
    if (lostReason !== undefined) {
      const windowRef = getMainWindow();
      if (isCurrentMainFrame(windowRef, senderFrame)) {
        windowRef.webContents.send(SHELL_EVENT_CHANNELS.authorityLost, lostReason);
      }
      return;
    }
    void authority
      .then(({ host }) => {
        if (requestSequence !== latestRequestSequence) {
          return;
        }
        const windowRef = getMainWindow();
        if (!isCurrentMainFrame(windowRef, senderFrame)) {
          return;
        }
        const currentLostReason = getAuthorityLostReason();
        if (currentLostReason !== undefined) {
          windowRef.webContents.send(SHELL_EVENT_CHANNELS.authorityLost, currentLostReason);
          return;
        }
        const { port1, port2 } = createMessageChannel();
        if (!host.attachRendererPort(port1, FORWARDED_AUTHORITY_METHODS)) {
          closePortQuietly(port1);
          closePortQuietly(port2);
          const lateLostReason = getAuthorityLostReason();
          if (lateLostReason !== undefined) {
            windowRef.webContents.send(SHELL_EVENT_CHANNELS.authorityLost, lateLostReason);
          }
          return;
        }
        try {
          windowRef.webContents.postMessage(AUTHORITY_PORT_CHANNEL, null, [port2]);
        } catch {
          closePortQuietly(port2);
        }
      })
      .catch(() => undefined);
  };
}
