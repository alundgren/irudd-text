const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("iruddDesktop", {
  getState: () => ipcRenderer.invoke("irudd:getState"),
  openFile: (filePath, options) => ipcRenderer.invoke("irudd:openFile", filePath, options),
  openFileDialog: () => ipcRenderer.invoke("irudd:openFileDialog"),
  createUntitled: (content) => ipcRenderer.invoke("irudd:createUntitled", content),
  getBufferSnapshot: (uri) => ipcRenderer.invoke("irudd:getBufferSnapshot", uri),
  applyRawChanges: (payload) => ipcRenderer.invoke("irudd:applyRawChanges", payload),
  saveBuffer: (uri, options) => ipcRenderer.invoke("irudd:saveBuffer", uri, options),
  undo: (uri) => ipcRenderer.invoke("irudd:undo", uri),
  redo: (uri) => ipcRenderer.invoke("irudd:redo", uri),
  resolveDiskConflict: (uri, resolution) =>
    ipcRenderer.invoke("irudd:resolveDiskConflict", uri, resolution),
  updateSelection: (uri, selection) => ipcRenderer.invoke("irudd:updateSelection", uri, selection),
  updateViewport: (snapshot) => ipcRenderer.invoke("irudd:updateViewport", snapshot),
  onAuthorityEvent: (listener) => {
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on("irudd:authorityEvent", wrapped);
    return () => {
      ipcRenderer.removeListener("irudd:authorityEvent", wrapped);
    };
  },
  onMenuAction: (listener) => {
    const wrapped = (_event, action) => listener(action);
    ipcRenderer.on("irudd:menuAction", wrapped);
    return () => {
      ipcRenderer.removeListener("irudd:menuAction", wrapped);
    };
  },
  onAuthorityLost: (listener) => {
    const wrapped = (_event, reason) => listener(reason);
    ipcRenderer.on("irudd:authorityLost", wrapped);
    return () => {
      ipcRenderer.removeListener("irudd:authorityLost", wrapped);
    };
  },
});
