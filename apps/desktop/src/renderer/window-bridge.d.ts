import type { DesktopBridge } from "../ipc.contract.ts";

declare global {
  interface Window {
    readonly iruddDesktop: DesktopBridge;
  }
}

export {};
