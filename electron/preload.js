const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  chooseDirectory: () => ipcRenderer.invoke("choose-directory"),
  getLastDirectory: () => ipcRenderer.invoke("get-last-directory"),
});
