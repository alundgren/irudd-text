const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("spikeSecurityBridge", {
  getProbeResults: () => ipcRenderer.invoke("spike:get-probe-results"),
  runAttackFromPreview: () => ipcRenderer.invoke("spike:run-preview-attack"),
});
