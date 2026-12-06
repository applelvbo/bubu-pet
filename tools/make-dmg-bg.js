/* ===== 把 prototype/dmg-bg.html 渲染成 dmg 背景图 =====
   dmg 窗口默认 640×400，Retina 下要 2 倍图才不糊，所以按 1280×800 渲染。
   注意：这台机器 deviceScaleFactor=4，窗口宽度要给 2 倍才拿到 640 CSS 宽的视口，
   抓出来是 2560×1600，最后缩到 1280×800 才是标准 @2x。
   跑法： env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
            --no-sandbox tools/make-dmg-bg.js
   产物： prototype/dmg-bg@2x.png (1280×800)
*/
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "prototype", "dmg-bg.html");
const OUT = path.join(ROOT, "prototype", "dmg-bg@2x.png");

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    useContentSize: true,
    webPreferences: { offscreen: false },
  });
  await win.loadFile(SRC);
  await new Promise((r) => setTimeout(r, 500));
  const vp = await win.webContents.executeJavaScript("[innerWidth, innerHeight, devicePixelRatio]");
  console.log("viewport", vp, "（应为 [640,400,...]）");
  const img = await win.webContents.capturePage();
  const png = img.toPNG();
  fs.writeFileSync(OUT, png);
  console.log("size", img.getSize(), "bytes", png.length, "->", OUT);
  win.destroy();
  app.exit(0);
});
