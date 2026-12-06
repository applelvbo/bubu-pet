#!/usr/bin/env electron
/* 移动端「显示天气」开关自测：不开 Android 也能验页面这一层
   验的是：缓存里已经有天气时，页面的显示/隐藏有没有听开关的话。
   一次只跑一个场景（一个进程里连开两个窗口，第二个会加载失败 ERR_FAILED，踩过）。

   跑法：
     E=./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
     PET_WEATHER_ON=0 env -u ELECTRON_RUN_AS_NODE $E --no-sandbox tools/test-mobile-weather.js
     PET_WEATHER_ON=1 env -u ELECTRON_RUN_AS_NODE $E --no-sandbox tools/test-mobile-weather.js

   期望：OFF → body/row 都是 none；ON → body 不是 none
*/
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const WANT_ON = (process.env.PET_WEATHER_ON || "0") === "1";
const WWW = path.join(__dirname, "..", "mobile", "www");

const CACHE = JSON.stringify({
  ok: true, city: "郑州", temp: 12, desc: "多云", min: 4, max: 14,
  feels: 11, humidity: 43, wind: "西北 2 级", rain: 10, uv: "2", sunrise: "07:12", sunset: "17:18",
  clothes: "薄外套就行", tips: ["早晚凉，出门加件外套"],
  tDesc: "小雨", tMin: 5, tMax: 12, tTip: "记得带伞",
  updated: "12-04 23:50",
});

// 冒充 Android 注入的 window.AndroidPet；相对资源照常加载，所以复制到 www 同目录
const stub = `<script>
window.AndroidPet = {
  getWeatherOn: function () { return ${WANT_ON}; },
  setWeatherOn: function () {},
  weatherCache: function () { return ${JSON.stringify(CACHE)}; },
  getWeatherCity: function () { return "郑州"; },
  refreshWeather: function () {},
  refreshWeatherForce: function () {},
  getSoundOn: function () { return true; },
  setSoundOn: function () {},
  version: function () { return "2.4.8"; },
  channel: function () { return "release"; }
};
</script>`;

const out = [];
const say = (s) => { out.push(s); };

app.whenReady().then(async () => {
  const file = path.join(WWW, `_probe_${WANT_ON ? "on" : "off"}.html`);
  const src = fs.readFileSync(path.join(WWW, "index.html"), "utf8");
  fs.writeFileSync(file, src.replace("<head>", "<head>" + stub));

  const win = new BrowserWindow({ show: false });
  let r = null;
  try {
    await win.loadFile(file);
    await new Promise((res) => setTimeout(res, 600));
    r = await win.webContents.executeJavaScript(`(() => {
      const b = document.getElementById("wx-body");
      const row = document.getElementById("row-city");
      const sw = document.getElementById("weather");
      const cs = (el) => (el ? getComputedStyle(el).display : "?");
      return {
        switchOn: sw.classList.contains("on"),
        bodyDisplay: cs(b),
        rowDisplay: cs(row),
        today: (document.getElementById("wx-temp") || {}).textContent,
        tomorrow: (document.getElementById("wx-next-desc") || {}).textContent,
      };
    })()`);
  } catch (e) {
    say(`加载失败：${(e && e.message) || e}`);
  }
  try { fs.unlinkSync(file); } catch (e) {}

  let ok = false;
  if (r) {
    if (WANT_ON) {
      ok = r.switchOn === true && r.bodyDisplay !== "none";
      say(`开关开着：switch=${r.switchOn} body=${r.bodyDisplay} 今日=${r.today || "空"} 明日=${r.tomorrow || "空"}`);
      say(`  ${ok ? "✓" : "✗"} 开着就该露出来`);
    } else {
      ok = r.switchOn === false && r.bodyDisplay === "none" && r.rowDisplay === "none";
      say(`开关关着：switch=${r.switchOn} body=${r.bodyDisplay} row=${r.rowDisplay}（数据在但藏着：今日=${r.today || "空"} 明日=${r.tomorrow || "空"}）`);
      say(`  ${ok ? "✓" : "✗"} 关着就该全藏起来`);
    }
  }

  fs.writeFileSync("/tmp/bubu-mobile-weather.txt", out.join("\n") + "\n");
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  fs.writeFileSync("/tmp/bubu-mobile-weather.txt", "FAIL " + (e && e.message) + "\n");
  app.exit(1);
});
