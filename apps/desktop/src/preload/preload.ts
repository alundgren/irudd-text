import type { AuthorityEvent } from "@irudd-text/authority";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  AUTHORITY_PORT_CHANNEL,
  AUTHORITY_PORT_REQUEST_CHANNEL,
  FORWARDED_AUTHORITY_METHODS,
  SHELL_CALL_CHANNELS,
  SHELL_EVENT_CHANNELS,
  type ForwardedCallOptions,
} from "../ipc.contract.ts";
import { AuthorityPortClient } from "./authority-port-client.ts";

type BridgeMember = (...args: unknown[]) => unknown;
type EventListener = (payload: unknown) => void;

const ELECTRON_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

function withoutElectronPrefix(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(ELECTRON_ERROR_PREFIX, "");
}

function invokeOnChannel(channel: string): BridgeMember {
  return async (...args) => {
    try {
      return await (ipcRenderer.invoke(channel, ...args) as Promise<unknown>);
    } catch (error) {
      throw new Error(withoutElectronPrefix(error));
    }
  };
}

function subscribeToChannel(channel: string): BridgeMember {
  return (listener) => {
    const forwardPayload = (_event: IpcRendererEvent, payload: unknown): void => {
      (listener as EventListener)(payload);
    };
    ipcRenderer.on(channel, forwardPayload);
    return () => {
      ipcRenderer.removeListener(channel, forwardPayload);
    };
  };
}

function subscriptionMemberName(eventName: string): string {
  return `on${eventName.charAt(0).toUpperCase()}${eventName.slice(1)}`;
}

const authorityPort = new AuthorityPortClient();

ipcRenderer.on(AUTHORITY_PORT_CHANNEL, (event) => {
  const port = event.ports[0];
  if (port) {
    authorityPort.attachPort(port);
  }
});

let authorityLostReason: string | undefined;

ipcRenderer.on(SHELL_EVENT_CHANNELS.authorityLost, (_event, payload: unknown) => {
  const reason = typeof payload === "string" ? payload : "Authority process exited unexpectedly.";
  authorityLostReason = reason;
  authorityPort.markLost(reason);
});

ipcRenderer.send(AUTHORITY_PORT_REQUEST_CHANNEL);

const desktopBridgeMembers: Record<string, BridgeMember> = {};

for (const method of FORWARDED_AUTHORITY_METHODS) {
  desktopBridgeMembers[method] = (params, options) =>
    authorityPort.call(method, params, options as ForwardedCallOptions | undefined);
}
desktopBridgeMembers["cancelAuthorityCall"] = (cancellationId) =>
  authorityPort.cancel(cancellationId);
desktopBridgeMembers["onAuthorityEvent"] = (listener) =>
  authorityPort.onEvent(listener as (event: AuthorityEvent) => void);

for (const [method, channel] of Object.entries(SHELL_CALL_CHANNELS)) {
  desktopBridgeMembers[method] = invokeOnChannel(channel);
}
for (const [eventName, channel] of Object.entries(SHELL_EVENT_CHANNELS)) {
  desktopBridgeMembers[subscriptionMemberName(eventName)] = subscribeToChannel(channel);
}
desktopBridgeMembers["onAuthorityLost"] = (listener) => {
  const unsubscribe = subscribeToChannel(SHELL_EVENT_CHANNELS.authorityLost)(
    listener,
  ) as () => void;
  if (authorityLostReason !== undefined) {
    const reason = authorityLostReason;
    let active = true;
    queueMicrotask(() => {
      if (active) {
        (listener as EventListener)(reason);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }
  return unsubscribe;
};

contextBridge.exposeInMainWorld("iruddDesktop", desktopBridgeMembers);
