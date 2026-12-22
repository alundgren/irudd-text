import { app, session, type WebContents } from "electron";

const NOWHERE_PROXY = "http://127.0.0.1:9";

export function refuseToResolveHostNames(): void {
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
}

export async function sendRequestsNowhere(): Promise<void> {
  await session.defaultSession.setProxy({
    mode: "fixed_servers",
    proxyRules: NOWHERE_PROXY,
    proxyBypassRules: "<-loopback>",
  });
}

export function keepCallsOffTheNetwork(webContents: WebContents): void {
  webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}
