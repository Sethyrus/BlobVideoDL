const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  isElectron: true,
  chooseDirectory: () => ipcRenderer.invoke("choose-directory"),
  chooseFile: (filters) => ipcRenderer.invoke("choose-file", filters),
  getSetting: (key) => ipcRenderer.invoke("get-setting", key),
  setSetting: (key, value) => ipcRenderer.invoke("set-setting", key, value),
});
