import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  FORWARDED_AUTHORITY_CHANNEL_PREFIX,
  FORWARDED_AUTHORITY_METHODS,
  SHELL_CALL_CHANNELS,
  SHELL_EVENT_CHANNELS,
} from "../ipc.contract.ts";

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

const desktopBridgeMembers: Record<string, BridgeMember> = {};

for (const method of FORWARDED_AUTHORITY_METHODS) {
  desktopBridgeMembers[method] = invokeOnChannel(`${FORWARDED_AUTHORITY_CHANNEL_PREFIX}${method}`);
}
for (const [method, channel] of Object.entries(SHELL_CALL_CHANNELS)) {
  desktopBridgeMembers[method] = invokeOnChannel(channel);
}
for (const [eventName, channel] of Object.entries(SHELL_EVENT_CHANNELS)) {
  desktopBridgeMembers[subscriptionMemberName(eventName)] = subscribeToChannel(channel);
}

contextBridge.exposeInMainWorld("iruddDesktop", desktopBridgeMembers);
