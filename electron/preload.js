const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  chooseDirectory: () => ipcRenderer.invoke("choose-directory"),
  getLastDirectory: () => ipcRenderer.invoke("get-last-directory"),
  getMaxConcurrentDownloads: () => ipcRenderer.invoke("get-max-concurrent-downloads"),
  setMaxConcurrentDownloads: (value) => ipcRenderer.invoke("set-max-concurrent-downloads", value),
});
