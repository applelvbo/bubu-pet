/* 桌宠与主进程之间唯一的桥：只暴露这几个方法，渲染层不开 Node 权限 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("petDesktop", {
  dragStart: () => ipcRenderer.send("pet:drag-start"),
  dragMove: () => ipcRenderer.send("pet:drag-move"),
  dragEnd: () => ipcRenderer.send("pet:drag-end"),
  setIgnore: (v) => ipcRenderer.send("pet:ignore", v),
  resize: (petWidth) => ipcRenderer.send("pet:size-changed", petWidth),
  onCommand: (cb) => ipcRenderer.on("pet:command", (_e, cmd) => cb(cmd)),
  onCursor: (cb) => ipcRenderer.on("pet:cursor", (_e, p) => cb(p)),
});
