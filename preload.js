// 管理画面から使える操作だけを、決まった窓口として渡す
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sts", {
  getState: () => ipcRenderer.invoke("get-state"),
  onState: (callback) => ipcRenderer.on("state", (_e, state) => callback(state)),
  setPaused: (paused) => ipcRenderer.invoke("set-paused", paused),
  saveConfig: (partial) => ipcRenderer.invoke("save-config", partial),
  chooseFile: (kind) => ipcRenderer.invoke("choose-file", kind),
  issueKey: (name) => ipcRenderer.invoke("issue-key", name),
  revokeKey: (id) => ipcRenderer.invoke("revoke-key", id),
  glossaryUpsert: (term) => ipcRenderer.invoke("glossary-upsert", term),
  glossaryUpdate: (index, term) => ipcRenderer.invoke("glossary-update", index, term),
  glossaryRemove: (index) => ipcRenderer.invoke("glossary-remove", index),
  glossaryImport: (format, mode) => ipcRenderer.invoke("glossary-import", format, mode),
  glossaryExport: (format) => ipcRenderer.invoke("glossary-export", format),
  copyIssuedKey: () => ipcRenderer.invoke("copy-issued-key"),
  forgetIssuedKey: () => ipcRenderer.invoke("forget-issued-key"),
  openLink: (url) => ipcRenderer.invoke("open-link", url),
  hideWindow: () => ipcRenderer.invoke("hide-window"),
});
