const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  chooseDirectory: () => ipcRenderer.invoke("choose-directory"),
  chooseFile: (filters) => ipcRenderer.invoke("choose-file", filters),
  getSetting: (key) => ipcRenderer.invoke("get-setting", key),
  setSetting: (key, value) => ipcRenderer.invoke("set-setting", key, value),
  getDefaultDownloadDir: () => ipcRenderer.invoke("get-default-download-dir"),
  // Resolve to null on success, or a readable error string.
  openPath: (target) => ipcRenderer.invoke("open-path", target),
  showInFolder: (target) => ipcRenderer.invoke("show-in-folder", target),
  pathExists: (target) => ipcRenderer.invoke("path-exists", target),
  readHistory: () => ipcRenderer.invoke("read-history"),
  writeHistory: (entries) => ipcRenderer.invoke("write-history", entries),
});
