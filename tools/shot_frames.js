/* ===== 定格截帧工具 =====
   把 mobile/www/float.html 的某个动画状态定格成 PNG，用来肉眼确认动画/描边效果。
   （这台机器上无头 Chrome 的合成器是坏的，截出来全白，所以走 Electron。）

   用法：
     OUT=/tmp/f.png T=0.36 A=fidget W=150 ./node_modules/.bin/electron tools/shot_frames.js

   OUT  输出路径
   T    动画定格时间（秒，对应 animation-delay: -T）
   A    一次性动作 class：fidget / tilt-l / tilt-r / tap / angry（可空）
   W    宠物画布宽度（CSS px，默认 150）

   注意：从 WorkBuddy 里调用要先 `env -u ELECTRON_RUN_AS_NODE`，
   否则 Electron 会当纯 Node 跑，require("electron") 拿不到 app。
*/

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const OUT = process.env.OUT || "/tmp/frame.png";
const T = process.env.T || "0";
const A = process.env.A || "";
const W = process.env.W || "150";

app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: Number(W) + 20,
    height: Math.round(Number(W) * 1.4) + 20,
    show: true,
    transparent: true,
    frame: false,
    backgroundColor: "#00000000",
    webPreferences: { backgroundThrottling: false },
  });
  win.setContentSize(Number(W) + 20, Math.round(Number(W) * 1.4) + 20);

  await win.loadFile(path.join(ROOT, "mobile", "www", "float.html"), { query: { w: W } });
  // 加状态 class，然后把页面上所有动画统一定格到第 T 秒
  await win.webContents.executeJavaScript(`
    (() => {
      const pet = document.getElementById("pet");
      const a = "${A}";
      if (a === "angry") pet.classList.add(a);
      else if (a === "cheer") { if (window.cmdCheer) window.cmdCheer(); else pet.classList.add("cheer"); }
      else if (a) pet.classList.add(a);
      return true;
    })()
  `);
  await new Promise((r) => setTimeout(r, 120));
  await win.webContents.executeJavaScript(`
    (() => {
      const t = ${Number(T)} * 1000;
      document.getAnimations({ subtree: true }).forEach((an) => {
        an.pause();
        try { an.currentTime = t; } catch (e) {}
      });
      return document.getAnimations({ subtree: true }).length;
    })()
  `);
  await new Promise((r) => setTimeout(r, 350));

  const img = await win.webContents.capturePage();
  fs.writeFileSync(OUT, img.toPNG());
  console.log("wrote", OUT, img.getSize());
  app.quit();
});
