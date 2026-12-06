/* ===== 卜卜桌宠 · Electron 主进程 =====
   窗口：无边框 / 全透明 / 置顶 / 不占任务栏 / 拖拽即移动窗口 / 空白处点击穿透
   托盘：说句话、动一动、惹它生气、尺寸（小中大）、定时提醒、开机自启、退出
*/

const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen,
  globalShortcut, nativeImage,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const SIZES = { s: 85, m: 108, l: 133 };   // 画布宽度，与 prototype/pet.js 的 SIZES 保持一致
const REMINDERS = {
  water: "喝水 · 每 45 分钟",
  move: "起身动动 · 每 60 分钟",
  toilet: "上厕所 · 每 90 分钟",
};

const isMac = process.platform === "darwin";
const SMOKE = !!process.env.PET_SMOKE;

let win = null;
let tray = null;
let dragOffset = null;
let cursorTimer = null;
let ignoring = null;
let quitting = false;

/* ---------- 窗口尺寸换算：宠物画布 300×420 ---------- */
function windowSize(petW) {
  // 宽度固定，保证气泡（最宽 250）放得下；高度跟着宠物走
  return { width: 264, height: Math.round((petW * 420) / 300) + 146 };
}

/* ---------- 状态存取 ---------- */
const statePath = () => path.join(app.getPath("userData"), "pet-state.json");

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }, null, 2));
  } catch {
    /* 写不进去不影响使用 */
  }
}

/* ---------- 窗口 ---------- */
function createWindow() {
  const st = readState();
  const querySize = process.env.PET_SMOKE_QUERY
    ? new URLSearchParams(process.env.PET_SMOKE_QUERY).get("size")
    : null;
  const petW = SIZES[querySize] || SIZES[st.size] || SIZES.m;
  const { width, height } = windowSize(petW);
  const { workArea } = screen.getPrimaryDisplay();
  const x = Number.isFinite(st.x) ? st.x : workArea.x + workArea.width - width - 12;
  const y = Number.isFinite(st.y) ? st.y : workArea.y + workArea.height - height - 12;

  win = new BrowserWindow({
    width,
    height,
    x,
    y,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, "screen-saver");
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const query = { app: "1" };
  if (process.env.PET_SMOKE_QUERY) {
    new URLSearchParams(process.env.PET_SMOKE_QUERY).forEach((v, k) => { query[k] = v; });
  }
  win.loadFile(path.join(__dirname, "..", "prototype", "index.html"), { query });

  win.webContents.on("did-finish-load", () => {
    // 启动参数里已经指定尺寸时以参数为准（调试/截图用）
    if (!("size" in query)) win.webContents.send("pet:command", `size:${st.size || "m"}`);
    const on = Array.isArray(st.reminders) ? st.reminders.join(",") : "";
    if (on) win.webContents.send("pet:command", `remind:${on}`);
  });

  win.once("ready-to-show", () => {
    win.showInactive();
    // 全局鼠标位置：瞳孔要跟着鼠标转，但窗口只有一小块，得由主进程喂坐标
    clearInterval(cursorTimer);
    cursorTimer = setInterval(() => {
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      const c = screen.getCursorScreenPoint();
      const [wx, wy] = win.getPosition();
      win.webContents.send("pet:cursor", { x: c.x, y: c.y, wx, wy });
    }, 60);
    if (SMOKE) {
      setTimeout(async () => {
        if (process.env.PET_SMOKE_JS) {
          try {
            const r = await win.webContents.executeJavaScript(process.env.PET_SMOKE_JS);
            console.log("SMOKE_JS_RESULT", JSON.stringify(r));
          } catch (e) {
            console.error("SMOKE_JS_ERROR", e.message);
          }
        }
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.PET_SMOKE, img.toPNG());
        quitting = true;
        app.quit();
      }, Number(process.env.PET_SMOKE_DELAY || 2600));
    }
  });

  win.on("closed", () => {
    clearInterval(cursorTimer);
    cursorTimer = null;
    win = null;
  });

  win.on("moved", () => {
    if (!win || dragOffset) return;
    const [wx, wy] = win.getPosition();
    writeState({ x: wx, y: wy });
  });
}

/* ---------- 尺寸切换 ---------- */
function applySize(key) {
  if (!SIZES[key] || !win) return;
  const { width, height } = windowSize(SIZES[key]);
  const b = win.getBounds();
  const cx = b.x + b.width / 2;
  win.setBounds({
    x: Math.round(cx - width / 2),
    y: b.y + b.height - height,
    width,
    height,
  });
  writeState({ size: key });
  win.webContents.send("pet:command", `size:${key}`);
  tray?.setContextMenu(trayMenu());
}

/* ---------- 托盘 ---------- */
function trayIcon() {
  const p = path.join(__dirname, "..", "assets", "tray-32.png");
  const img = nativeImage.createFromPath(p);
  return isMac ? img.resize({ width: 18, height: 18 }) : img.resize({ width: 16, height: 16 });
}

function trayMenu() {
  const st = readState();
  const size = st.size || "m";
  const active = Array.isArray(st.reminders) ? st.reminders : [];

  return Menu.buildFromTemplate([
    { label: "说句话（念句歌词）", click: () => win?.webContents.send("pet:command", "say") },
    { label: "让它动一动", click: () => win?.webContents.send("pet:command", "fidget") },
    { label: "惹它生气 👿", click: () => win?.webContents.send("pet:command", "angry") },
    { type: "separator" },
    {
      label: "大小",
      submenu: [
        { label: "小", type: "radio", checked: size === "s", click: () => applySize("s") },
        { label: "中", type: "radio", checked: size === "m", click: () => applySize("m") },
        { label: "大", type: "radio", checked: size === "l", click: () => applySize("l") },
      ],
    },
    {
      label: "定时提醒",
      submenu: [
        ...Object.entries(REMINDERS).map(([key, label]) => ({
          label,
          type: "checkbox",
          checked: active.includes(key),
          click: (item) => {
            const now = new Set(Array.isArray(readState().reminders) ? readState().reminders : []);
            item.checked ? now.add(key) : now.delete(key);
            writeState({ reminders: [...now] });
            win?.webContents.send("pet:command", `remind:${[...now].join(",")}`);
            tray?.setContextMenu(trayMenu());
          },
        })),
        { type: "separator" },
        { label: "现在就试一下", click: () => win?.webContents.send("pet:command", "remind:test") },
      ],
    },
    { type: "separator" },
    { label: "显示 / 隐藏（⌘/Ctrl+Alt+B）", click: () => toggleVisible() },
    {
      label: "开机自启",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: "separator" },
    { label: "退出", click: () => { quitting = true; app.quit(); } },
  ]);
}

function buildTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("卜卜桌宠");
  tray.setContextMenu(trayMenu());
  tray.on("click", () => toggleVisible());
}

function toggleVisible() {
  if (!win) return createWindow();
  if (win.isVisible()) win.hide();
  else { win.showInactive(); win.setAlwaysOnTop(true, "screen-saver"); }
}

/* ---------- IPC ---------- */
ipcMain.on("pet:ignore", (_e, shouldIgnore) => {
  if (!win) return;
  if (shouldIgnore === ignoring) return;
  ignoring = shouldIgnore;
  win.setIgnoreMouseEvents(!!shouldIgnore, { forward: true });
});

ipcMain.on("pet:drag-start", () => {
  if (!win) return;
  const c = screen.getCursorScreenPoint();
  const [wx, wy] = win.getPosition();
  dragOffset = { x: c.x - wx, y: c.y - wy };
  win.setIgnoreMouseEvents(false);
  ignoring = false;
});

ipcMain.on("pet:drag-move", () => {
  if (!win || !dragOffset) return;
  const c = screen.getCursorScreenPoint();
  win.setPosition(Math.round(c.x - dragOffset.x), Math.round(c.y - dragOffset.y), false);
});

ipcMain.on("pet:drag-end", () => {
  dragOffset = null;
  if (!win) return;
  const [wx, wy] = win.getPosition();
  writeState({ x: wx, y: wy });
});

ipcMain.on("pet:size-changed", (_e, petW) => {
  // 渲染层自己换了尺寸（托盘以外的情况），窗口跟着走
  if (!win) return;
  const key = Object.keys(SIZES).find((k) => SIZES[k] === petW);
  if (key) applySize(key);
});

/* ---------- 生命周期 ---------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) createWindow();
    win.showInactive();
  });

  app.whenReady().then(() => {
    if (isMac) app.dock?.hide();
    createWindow();
    buildTray();
    globalShortcut.register("CommandOrControl+Alt+B", toggleVisible);
    app.on("activate", () => { if (!win) createWindow(); });
  });

  app.on("window-all-closed", () => {
    if (!isMac || quitting) app.quit();
  });

  app.on("before-quit", () => { quitting = true; });
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
