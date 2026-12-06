#!/usr/bin/env electron
/* 线上链路自测：真的去 Gitee 拉 pc-mac-update.json，把分段下载下来拼好、校验 sha256。
   只在发版后跑一次，确认「清单地址 / 重定向 / 分片能拼回原包」都是通的。
   用法：
     env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       --no-sandbox tools/test-update-live.js
*/
const { app } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const update = require("../electron/update");

const URL_MANIFEST = process.env.PET_UPDATE_URL
  || "https://gitee.com/boblv/bubu-pet/raw/master/pc-mac-update.json";

app.whenReady().then(async () => {
  const m = await update.fetchManifest(URL_MANIFEST);
  if (!m.ok) { console.error("✗ 清单拉不到：", m.reason); return app.exit(1); }
  const d = m.data;
  console.log(`清单：${d.version}  ${d.size}  ${d.parts.length} 段  sha256=${d.sha256.slice(0, 12)}…`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubu-live-"));
  const files = [];
  const t0 = Date.now();
  for (let i = 0; i < d.parts.length; i++) {
    const f = path.join(dir, `part${i + 1}`);
    let last = -1;
    await update.download(d.parts[i], f, (got, total) => {
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct >= last + 25) { last = pct; console.log(`  part${i + 1} ${pct}%`); }
    });
    files.push(f);
    console.log(`  part${i + 1} 完成 ${(fs.statSync(f).size / 1048576).toFixed(1)} MB`);
  }

  const joined = path.join(dir, "joined.dmg");
  await update.joinParts(files, joined);
  const sizeMb = (fs.statSync(joined).size / 1048576).toFixed(1);
  const sha = await update.sha256File(joined);
  const match = !d.sha256 || sha === d.sha256.toLowerCase();
  console.log(`${match ? "✓" : "✗"} 拼接 ${sizeMb} MB，sha256 ${match ? "一致" : "不一致：" + sha}`);
  console.log(`  耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // 拼回来的到底是不是一个能挂载的 dmg？顺手验一下
  const { execFileSync } = require("node:child_process");
  try {
    const out = execFileSync("/usr/bin/hdiutil", ["imageinfo", joined], { encoding: "utf8" });
    const fmt = (out.match(/Format:\s*(.+)/) || [])[1] || "";
    console.log(`${/UDZO|ULFO|UDBZ/.test(fmt) ? "✓" : "✗"} hdiutil 认得这个镜像：${fmt.trim()}`);
  } catch (e) {
    console.error("✗ hdiutil 不认，包可能坏了", e.message);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(match ? 0 : 1);
}).catch((e) => { console.error("FAIL", e && e.message); app.exit(1); });
