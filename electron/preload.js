/* 桌宠与主进程之间唯一的桥：只暴露这几个方法，渲染层不开 Node 权限 */
const { contextBridge, ipcRenderer } = require("electron");

/* 宠物窗口用的桥 */
contextBridge.exposeInMainWorld("petDesktop", {
  dragStart: (pt) => ipcRenderer.send("pet:drag-start", pt),
  dragMove: (pt) => ipcRenderer.send("pet:drag-move", pt),
  dragEnd: () => ipcRenderer.send("pet:drag-end"),
  setIgnore: (v) => ipcRenderer.send("pet:ignore", v),
  resize: (petWidth) => ipcRenderer.send("pet:size-changed", petWidth),
  openMenu: () => ipcRenderer.send("pet:open-menu"),
  track: (name, props) => ipcRenderer.send("pet:track", name, props),
  onCommand: (cb) => ipcRenderer.on("pet:command", (_e, cmd) => cb(cmd)),
  onCursor: (cb) => ipcRenderer.on("pet:cursor", (_e, p) => cb(p)),
  onPhysics: (cb) => ipcRenderer.on("pet:physics", (_e, s) => cb(s)),
  onState: (cb) => ipcRenderer.on("pet:state", (_e, s) => cb(s)),
});

/* 设置窗口用的桥：设置页只读状态 + 发指令，不碰文件系统 */
contextBridge.exposeInMainWorld("settingsBridge", {
  getState: () => ipcRenderer.invoke("settings:get-state"),
  onState: (cb) => ipcRenderer.on("settings:state", (_e, s) => cb(s)),
  onWeather: (cb) => ipcRenderer.on("settings:weather", (_e, w) => cb(w)),
  setSize: (key) => ipcRenderer.send("settings:set-size", key),
  setAutostart: (on) => ipcRenderer.send("settings:set-autostart", on),
  setReminders: (keys) => ipcRenderer.send("settings:set-reminders", keys),
  setSoundOn: (on) => ipcRenderer.send("settings:set-sound", on),
  setWeatherOn: (on) => ipcRenderer.send("settings:set-weather", on),
  setAnalytics: (on) => ipcRenderer.send("settings:set-analytics", on),
  refreshWeather: (force) => ipcRenderer.send("settings:refresh-weather", force),
  command: (cmd) => ipcRenderer.send("settings:command", cmd),
  close: () => ipcRenderer.send("settings:close"),
});

/* 状态栏菜单（自绘面板）用的桥：读状态、发动作，关不关由主进程看失焦决定 */
contextBridge.exposeInMainWorld("trayBridge", {
  getState: () => ipcRenderer.invoke("tray:get-state"),
  onState: (cb) => ipcRenderer.on("tray:state", (_e, s) => cb(s)),
  act: (action, arg) => ipcRenderer.send("tray:act", { action, arg }),
  askHeight: (h) => ipcRenderer.send("tray:height", h),
  close: () => ipcRenderer.send("tray:close"),
});

/* 更新窗口用的桥：只看进度 / 点按钮，不许碰文件系统 */contextBridge.exposeInMainWorld("updateBridge", {
  getState: () => ipcRenderer.invoke("update:get-state"),
  onState: (cb) => ipcRenderer.on("update:state", (_e, s) => cb(s)),
  check: () => ipcRenderer.send("update:check"),
  start: () => ipcRenderer.send("update:start"),
  close: () => ipcRenderer.send("update:close"),
  askHeight: (h) => ipcRenderer.send("update:height", h),
});
