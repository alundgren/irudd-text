import { app, BrowserWindow, ipcMain, Menu, utilityProcess } from "electron";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const workerPath = join(currentDir, "utility-worker.mjs");
const preloadPath = join(currentDir, "preload.cjs");
const htmlPath = join(currentDir, "renderer.html");
const TEMP_DIR_PREFIX = "irudd-text-spike-sqlite-";

let workerProcess = null;
let workerReadyPromise = null;
let sqliteDir = null;
let quittingWithWorker = false;
let nextRequestId = 1;
const pendingRequests = new Map();

function sweepStaleTempDirs() {
  const tempRoot = app.getPath("temp");
  try {
    for (const entry of readdirSync(tempRoot)) {
      if (entry.startsWith(TEMP_DIR_PREFIX)) {
        rmSync(join(tempRoot, entry), { recursive: true, force: true });
      }
    }
  } catch {
    return;
  }
}

function ensureSqliteDir() {
  if (!sqliteDir) {
    sweepStaleTempDirs();
    sqliteDir = mkdtempSync(join(app.getPath("temp"), TEMP_DIR_PREFIX));
  }
  return sqliteDir;
}

function cleanupSqliteDir() {
  if (!sqliteDir) return;
  try {
    rmSync(sqliteDir, { recursive: true, force: true });
  } catch {
    return;
  }
  sqliteDir = null;
}

function rejectPendingRequests(reason) {
  for (const [, pending] of pendingRequests) {
    pending.reject(reason);
  }
  pendingRequests.clear();
}

function ensureWorkerReady() {
  if (workerProcess) {
    return Promise.resolve(workerProcess);
  }
  if (workerReadyPromise) {
    return workerReadyPromise;
  }

  workerReadyPromise = new Promise((resolve, reject) => {
    let settled = false;
    const child = utilityProcess.fork(workerPath, [], {
      serviceName: "irudd-text-spike-sqlite",
      env: {
        ...process.env,
        SPIKE_SQLITE_DIR: ensureSqliteDir(),
      },
    });

    child.on("message", (message) => {
      if (message?.type === "ready" && !settled) {
        settled = true;
        workerProcess = child;
        resolve(child);
        return;
      }
      const pending = pendingRequests.get(message?.requestId);
      if (pending) {
        pendingRequests.delete(message.requestId);
        pending.resolve(message);
      }
    });

    child.on("exit", (code) => {
      if (workerProcess === child) {
        workerProcess = null;
      }
      workerReadyPromise = null;
      const error = new Error(`Utility process exited with code ${code}`);
      if (!settled) {
        settled = true;
        reject(error);
      }
      rejectPendingRequests(error);
    });

    child.once("error", (error) => {
      if (workerProcess === child) {
        workerProcess = null;
      }
      workerReadyPromise = null;
      if (!settled) {
        settled = true;
        reject(error);
      }
      rejectPendingRequests(error);
    });
  });

  return workerReadyPromise;
}

async function sendToWorker(payload) {
  const child = await ensureWorkerReady();
  const requestId = nextRequestId++;
  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    child.postMessage({ ...payload, requestId });
  });
}

function installMacMenus() {
  if (process.platform !== "darwin") return;
  const template = [
    { role: "appMenu" },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const headlessMode = process.env.SPIKE_HEADLESS === "1";
  const mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    show: !headlessMode,
    paintWhenInitiallyHidden: true,
    title: "irudd-text Spike A — EditContext vs Textarea + Pooled DOM + SQLite utilityProcess",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(htmlPath);
  return mainWindow;
}

ipcMain.handle("spike:runtime-info", () => ({
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
}));

ipcMain.handle("spike:ping-sqlite", async (_event, payload) => {
  return sendToWorker({
    type: "ping-sqlite",
    id: String(payload?.id ?? "doc-1"),
    revision: Number(payload?.revision ?? 1),
    content: String(payload?.content ?? ""),
  });
});

app
  .whenReady()
  .then(async () => {
    installMacMenus();
    await ensureWorkerReady();
    createWindow();
  })
  .catch((error) => {
    process.stderr.write(`Spike A startup failed: ${String(error)}\n`);
    cleanupSqliteDir();
    app.exit(1);
  });

app.on("before-quit", (event) => {
  if (quittingWithWorker || !workerProcess) {
    cleanupSqliteDir();
    return;
  }
  event.preventDefault();
  quittingWithWorker = true;
  const child = workerProcess;
  const timeout = setTimeout(() => {
    child.kill();
    cleanupSqliteDir();
    app.quit();
  }, 1500);
  child.once("exit", () => {
    clearTimeout(timeout);
    cleanupSqliteDir();
    app.quit();
  });
  child.postMessage({ type: "shutdown" });
});

app.on("window-all-closed", () => {
  app.quit();
});
