#!/usr/bin/env node
/* 静态检查 preload 暴露的桥方法和页面实际调用是否一一对应。
   这类错在 Electron 起不来的环境里只能靠静态比对发现：
   页面写 B.setWeathrOn() 而 preload 里叫 setWeatherOn，运行时就是 undefined is not a function。

   用法：node tools/check-bridge.js
*/
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

/** 从 preload 里抓某个 bridge 名字下暴露的方法 */
function exposedMethods(preloadSrc, bridgeName) {
  const start = preloadSrc.indexOf(`exposeInMainWorld("${bridgeName}"`);
  if (start < 0) throw new Error(`preload 里找不到 ${bridgeName}`);
  const body = preloadSrc.slice(start);
  const end = body.indexOf("\n});");
  const block = end > 0 ? body.slice(0, end) : body;
  return new Set([...block.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]));
}

/** 从页面里抓 `别名.方法(`（别名可能是 B / desk） */
function calledMethods(src, alias) {
  const re = new RegExp(`\\b${alias}(\\?)?\\.(\\w+)\\s*\\(`, "g");
  return new Set([...src.matchAll(re)].map((m) => m[2]));
}

function report(label, exposed, called) {
  const missing = [...called].filter((m) => !exposed.has(m));
  const unused = [...exposed].filter((m) => !called.has(m));
  console.log(`\n【${label}】`);
  console.log(`  preload 暴露 ${exposed.size} 个：${[...exposed].sort().join(", ")}`);
  console.log(`  页面调用 ${called.size} 个：${[...called].sort().join(", ")}`);
  if (missing.length) {
    console.log(`  ✗ 页面调用了但 preload 没暴露：${missing.join(", ")}`);
  } else {
    console.log("  ✓ 页面调用的方法全部存在");
  }
  if (unused.length) console.log(`  · 暴露但未使用（无害）：${unused.join(", ")}`);
  return missing.length === 0;
}

const preload = read("electron/preload.js");

// 设置页：桥被赋给 B
const settingsSrc = read("prototype/settings.html");
const okSettings = report(
  "settingsBridge ↔ settings.html",
  exposedMethods(preload, "settingsBridge"),
  calledMethods(settingsSrc, "B"),
);

// 宠物窗：桥被赋给 desk
const petSrc = read("prototype/pet.js");
const okPet = report(
  "petDesktop ↔ pet.js",
  exposedMethods(preload, "petDesktop"),
  calledMethods(petSrc, "desk"),
);

// 更新窗：桥被赋给 B（页面里 B 是 updateBridge）
const updateSrc = read("prototype/update.html");
const okUpdate = report(
  "updateBridge ↔ update.html",
  exposedMethods(preload, "updateBridge"),
  calledMethods(updateSrc, "B"),
);

const ok = okSettings && okPet && okUpdate;
console.log(ok ? "\n全部对应上了" : "\n有方法对不上，需要修");
process.exit(ok ? 0 : 1);
