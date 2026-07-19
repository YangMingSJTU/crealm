const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("crealmValidation", Object.freeze({
  getStatus: () => ipcRenderer.invoke("validation:get-status", Object.freeze({})),
}));
