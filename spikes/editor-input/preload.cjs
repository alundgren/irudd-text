const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("spikeBridge", {
  getRuntimeInfo: () => ipcRenderer.invoke("spike:runtime-info"),
  pingSqlite: (payload) => ipcRenderer.invoke("spike:ping-sqlite", payload),
});
