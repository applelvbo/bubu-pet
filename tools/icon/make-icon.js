/* ===== App 图标渲染工具 =====
   把 tools/icon/icon.html 的三种模式渲染成 1024x1024 PNG。
   （无头 Chrome 在这台机器上截出来是白的，所以走 Electron。）

   用法：
     MODE=legacy OUT=/tmp/icon-legacy.png ./node_modules/.bin/electron tools/icon/make-icon.js

   MODE  legacy / fg / bg
   OUT   输出路径

   注意：从 WorkBuddy 里调用要先 `env -u ELECTRON_RUN_AS_NODE`，
   否则 Electron 会当纯 Node 跑，require("electron") 拿不到 app。
*/

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const MODE = process.env.MODE || "legacy";
const OUT = process.env.OUT || "/tmp/icon.png";

app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  // 这台机器逻辑分辨率只有 1280x800，放不下 1024 高的窗口（超出部分会被裁掉），
  // 所以窗口开小一点，用 CSS transform 把 1024 的画布整体缩到窗口里，
  // 截完再放大回 1024 —— Retina 2x 下仍有 1.3 倍以上的像素冗余，不会糊。
  const SCALE = Number(process.env.SCALE || 0.7);
  const WIN = Math.round(1024 * SCALE);

  const win = new BrowserWindow({
    width: WIN,
    height: WIN,
    show: true,
    transparent: true,
    frame: false,
    backgroundColor: "#00000000",
    useContentSize: true,
    webPreferences: { backgroundThrottling: false, zoomFactor: 1 },
  });
  win.setContentSize(WIN, WIN);

  await win.loadFile(path.join(ROOT, "tools", "icon", "icon.html"), { query: { mode: MODE } });
  await win.webContents.executeJavaScript(`
    (() => {
      const s = document.getElementById("stage");
      s.style.transformOrigin = "top left";
      s.style.transform = "scale(${SCALE})";
      document.body.style.overflow = "hidden";
      return true;
    })()
  `);
  // 等图片解码完再截，否则截到空白
  await win.webContents.executeJavaScript(`
    new Promise((res) => {
      const img = document.getElementById("pet");
      if (img.complete && img.naturalWidth) return res(true);
      img.onload = () => res(true);
      img.onerror = () => res("img-error");
      setTimeout(() => res("timeout"), 3000);
    })
  `);
  await new Promise((r) => setTimeout(r, 400));

  const img = await win.webContents.capturePage();
  fs.writeFileSync(OUT, img.toPNG());
  console.log("wrote", OUT, img.getSize());
  app.quit();
});
