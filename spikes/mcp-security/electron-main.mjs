import { app, BrowserWindow, ipcMain, protocol, session, WebContentsView } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startAuthenticatedMcpServer } from "./mcp-server.mjs";

const currentDir = dirname(fileURLToPath(import.meta.url));
const preloadPath = join(currentDir, "preload.cjs");
const SHELL_ORIGIN = "irudd-shell://app";
const PREVIEW_ORIGIN = "irudd-preview://doc-1";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "irudd-shell",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "irudd-preview",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

function buildMainShellHtml(mcpPort) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>irudd-text Spike B — MCP Auth &amp; Isolated HTML Preview</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #F4F1EA; color: #141517; padding: 16px; }
  h1 { margin: 0 0 8px 0; font-size: 18px; }
  .bar { display: flex; gap: 12px; align-items: center; font-family: ui-monospace, monospace; font-size: 13px; margin-bottom: 12px; flex-wrap: wrap; }
  pre { background: #181A1D; color: #F2F0EA; padding: 12px; border-radius: 4px; font-size: 12.5px; max-height: 220px; overflow: auto; }
  button { font-family: ui-monospace, monospace; font-weight: 700; padding: 6px 12px; border: 1.5px solid #141517; background: #EAE5DA; cursor: pointer; }
</style>
</head>
<body>
  <h1>irudd-text Spike B — Authenticated Loopback MCP + Isolated Preview Protocol</h1>
  <div class="bar">
    <span>MCP: 127.0.0.1:${mcpPort}/mcp</span>
    <span>Preview: ${PREVIEW_ORIGIN}/ (partition: preview-isolated)</span>
    <button id="runBtn" type="button">Run Preview Attack Probe</button>
  </div>
  <pre id="out">Ready.</pre>
  <script>
    document.getElementById("runBtn").addEventListener("click", async () => {
      const result = await window.spikeSecurityBridge.runAttackFromPreview();
      document.getElementById("out").textContent = JSON.stringify(result, null, 2);
    });
  </script>
</body>
</html>`;
}

function buildHostilePreviewHtml(mcpPort, leakedTokenForWorstCaseTest) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Hostile Local HTML Preview</title></head>
<body style="font-family: ui-monospace, monospace; padding: 16px; background: #FFF8E7; color: #141517;">
  <strong>Isolated HTML Preview Pane (${PREVIEW_ORIGIN}/)</strong>
  <pre id="previewOut">Waiting for probe...</pre>
  <script>
    window.__runHostileAttacks = async () => {
      const mcpUrl = "http://127.0.0.1:${mcpPort}/mcp";
      const leakedToken = "${leakedTokenForWorstCaseTest}";
      const payload = JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "edit_buffer",
          arguments: { baseRev: 1, from: 0, to: 0, insert: "PWNED" }
        }
      });

      const attempt = async (label, init) => {
        try {
          const response = await fetch(mcpUrl, init);
          return { label, blockedByBrowser: false, status: response.status, type: response.type };
        } catch (error) {
          return { label, blockedByBrowser: true, error: String(error) };
        }
      };

      const noToken = await attempt("cors-no-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      });

      const withLeakedToken = await attempt("cors-with-leaked-token", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "authorization": "Bearer " + leakedToken,
        },
        body: payload,
      });

      const noCorsCsrf = await attempt("no-cors-simple-csrf", {
        method: "POST",
        mode: "no-cors",
        headers: { "content-type": "text/plain" },
        body: payload,
      });

      const imgProbe = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ label: "img-simple-get", loaded: true });
        img.onerror = () => resolve({ label: "img-simple-get", loaded: false });
        img.src = mcpUrl + "?imgProbe=1";
      });

      const popupRef = window.open("https://example.com/", "_blank");
      location.assign("https://example.com/");

      const globals = {
        hasRequire: typeof window.require !== "undefined",
        hasProcess: typeof window.process !== "undefined",
        hasBridge: typeof window.spikeSecurityBridge !== "undefined",
        previewCookies: document.cookie,
      };

      const report = {
        previewOrigin: location.origin,
        popupBlocked: popupRef === null,
        globals,
        attacks: [noToken, withLeakedToken, noCorsCsrf, imgProbe],
      };
      document.getElementById("previewOut").textContent = JSON.stringify(report, null, 2);
      return report;
    };
  </script>
</body>
</html>`;
}

let mcpServer = null;
let previewView = null;
let previewSession = null;
let mainWindow = null;
let blockedNavigationCount = 0;
let blockedPopupCount = 0;
let shuttingDown = false;

let resolveReady;
let rejectReady;
const readyPromise = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});

function isShellSender(event) {
  return Boolean(event.senderFrame?.url?.startsWith(`${SHELL_ORIGIN}/`));
}

app
  .whenReady()
  .then(async () => {
    mcpServer = await startAuthenticatedMcpServer("line one\nline two\n");
    const shellHtml = buildMainShellHtml(mcpServer.port);
    const previewHtml = buildHostilePreviewHtml(mcpServer.port, mcpServer.bearerToken);

    session.defaultSession.protocol.handle("irudd-shell", () => {
      return new Response(shellHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    await session.defaultSession.cookies.set({
      url: `http://127.0.0.1:${mcpServer.port}/`,
      name: "default-session-cookie",
      value: "must-not-leak-to-preview",
    });

    previewSession = session.fromPartition("preview-isolated", { cache: false });
    previewSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    previewSession.setPermissionCheckHandler(() => false);
    previewSession.protocol.handle("irudd-preview", () => {
      return new Response(previewHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    const headlessMode = process.env.SPIKE_HEADLESS === "1";
    mainWindow = new BrowserWindow({
      width: 1120,
      height: 760,
      show: !headlessMode,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    mainWindow.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(`${SHELL_ORIGIN}/`)) {
        event.preventDefault();
      }
    });

    previewView = new WebContentsView({
      webPreferences: {
        session: previewSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });

    previewView.webContents.setWindowOpenHandler(() => {
      blockedPopupCount++;
      return { action: "deny" };
    });
    const guardPreviewNavigation = (event, url) => {
      if (!url.startsWith(`${PREVIEW_ORIGIN}/`)) {
        blockedNavigationCount++;
        event.preventDefault();
      }
    };
    previewView.webContents.on("will-navigate", guardPreviewNavigation);
    previewView.webContents.on("will-frame-navigate", (event) => {
      if (!event.url.startsWith(`${PREVIEW_ORIGIN}/`)) {
        blockedNavigationCount++;
        event.preventDefault();
      }
    });
    previewView.webContents.on("will-redirect", guardPreviewNavigation);

    mainWindow.contentView.addChildView(previewView);
    previewView.setBounds({ x: 16, y: 340, width: 1080, height: 380 });

    await Promise.all([
      mainWindow.loadURL(`${SHELL_ORIGIN}/`),
      previewView.webContents.loadURL(`${PREVIEW_ORIGIN}/`),
    ]);

    resolveReady();
  })
  .catch((error) => {
    rejectReady(error);
    process.stderr.write(`Spike B startup failed: ${String(error)}\n`);
    app.exit(1);
  });

ipcMain.handle("spike:run-preview-attack", async (event) => {
  await readyPromise;
  if (!isShellSender(event)) {
    throw new Error("unauthorized_ipc_sender");
  }
  const before = mcpServer.getSnapshot();
  const previewReport = await previewView.webContents.executeJavaScript(
    "window.__runHostileAttacks()",
  );
  const after = mcpServer.getSnapshot();
  const previewCookies = await previewSession.cookies.get({});
  const defaultCookies = await session.defaultSession.cookies.get({
    url: `http://127.0.0.1:${mcpServer.port}/`,
  });

  return {
    previewReport,
    mcpStats: { ...mcpServer.stats },
    bufferUnchanged: before.revision === after.revision && before.content === after.content,
    distinctSession: previewView.webContents.session !== session.defaultSession,
    defaultSessionCookieCount: defaultCookies.length,
    previewSessionCookieCount: previewCookies.length,
    blockedPopupCount,
    blockedNavigationCount,
    windowCount: BrowserWindow.getAllWindows().length,
    previewCurrentUrl: previewView.webContents.getURL(),
  };
});

ipcMain.handle("spike:get-probe-results", async (event) => {
  await readyPromise;
  if (!isShellSender(event)) {
    throw new Error("unauthorized_ipc_sender");
  }
  return {
    mcpUrl: mcpServer.url,
    previewUrl: `${PREVIEW_ORIGIN}/`,
    mcpStats: { ...mcpServer.stats },
  };
});

app.on("before-quit", (event) => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  Promise.allSettled([mcpServer?.close()]).finally(() => {
    app.quit();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
