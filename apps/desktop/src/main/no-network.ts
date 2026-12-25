import { app, type Session, type WebContents } from "electron";

const NOWHERE_PROXY = "http://127.0.0.1:9";

export function refuseToResolveHostNames(): void {
  app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
}

export async function sendRequestsNowhere(session: Session): Promise<void> {
  await session.setProxy({
    mode: "fixed_servers",
    proxyRules: NOWHERE_PROXY,
    proxyBypassRules: "<-loopback>",
  });
}

export function keepCallsOffTheNetwork(webContents: WebContents): void {
  webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}
