#!/usr/bin/env electron
/* 缓存清理自测：在临时 userData 里造几 MB 假缓存，跑一遍真实的清理流程，
   验证 session API + 目录删除都能生效，且不碰 pet-state.json。
   用法（不需要图形会话）：
     env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       --no-sandbox --user-data-dir=/tmp/bubu-cache-test tools/test-cache.js
*/
const { app, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const cache = require("../electron/cache");

const mb = (n) => Buffer.alloc(n * 1024 * 1024);

app.whenReady().then(async () => {
  const u = app.getPath("userData");
  console.log("userData:", u);

  // 造缓存：GPU 侧（删目录）+ Web 侧（session API）
  for (const [dir, size] of [["GPUCache", 2], ["GraphiteDawnCache", 3], ["Code Cache", 1]]) {
    fs.mkdirSync(path.join(u, dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(u, dir, "sub", "blob"), mb(size));
  }
  // 设置文件必须活下来
  fs.writeFileSync(path.join(u, "pet-state.json"), JSON.stringify({ size: "m" }));

  const before = cache.total(u);
  console.log("清理前:", cache.fmt(before), cache.parts(u).map((p) => `${p.name}=${cache.fmt(p.bytes)}`).join(" "));
  if (before < 5 * 1024 * 1024) { console.error("✗ 造数据失败"); app.exit(1); }

  await session.defaultSession.clearCache();
  await session.defaultSession.clearCodeCaches({});
  await session.defaultSession.clearStorageData({ storages: ["serviceworkers", "cachestorage"] });
  const r = cache.removeDirs(u, cache.GPU_DIRS);

  const after = cache.total(u);
  const stateOk = fs.existsSync(path.join(u, "pet-state.json"));
  console.log("清理后:", cache.fmt(after), "| removeDirs 释放", cache.fmt(r.freed), "失败", r.failed);
  console.log("设置文件保留:", stateOk ? "✓" : "✗");
  app.exit(after < before && stateOk ? 0 : 1);
}).catch((e) => { console.error("FAIL", e && e.message); app.exit(1); });
