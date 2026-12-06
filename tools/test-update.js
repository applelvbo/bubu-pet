#!/usr/bin/env electron
/* 更新模块自测：起一个本地 http 服务喂假清单和假分段，跑完 查清单 → 比版本 →
   下载 → 拼接 → sha256 校验 的整条链路，顺便验一下版本号比较的边角。
   用法：
     env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       --no-sandbox tools/test-update.js
*/
const { app } = require("electron");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const update = require("../electron/update");

let failed = 0;
const ok = (cond, name, extra = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name}${extra ? "  " + extra : ""}`);
  if (!cond) failed += 1;
};

/* ---------- 版本号比较 ---------- */
ok(update.cmpVersion("0.3.4", "0.3.3") === 1, "0.3.4 > 0.3.3");
ok(update.cmpVersion("0.3.3", "0.3.4") === -1, "0.3.3 < 0.3.4");
ok(update.cmpVersion("0.3.3", "0.3.3") === 0, "同版本相等");
ok(update.cmpVersion("v0.4", "0.3.9") === 1, "带 v 前缀 + 位数不同：0.4 > 0.3.9");
ok(update.cmpVersion("0.3.10", "0.3.9") === 1, "0.3.10 > 0.3.9（不能按字符串比）");
ok(update.cmpVersion("乱写", "0.3.9") === 0, "解析不出来就当一样，不乱提示");

/* ---------- 挑新版 ---------- */
const cur = "0.3.3";
ok(update.pickNewer(cur, { version: "0.3.3", parts: ["x"] }) === null, "同版本不提示");
ok(update.pickNewer(cur, { version: "0.3.2", parts: ["x"] }) === null, "旧版本不提示");
const newer = update.pickNewer(cur, {
  version: "0.3.4", parts: ["a", "b"], notes: ["一", "二"], sha256: "AB", page: "p", size: "126 MB",
});
ok(newer && newer.version === "0.3.4" && newer.parts.length === 2, "新版能被挑出来");
ok(newer && newer.sha256 === "ab", "sha256 统一转小写");

/* ---------- 下载 / 拼接 / 校验 ---------- */
const big = crypto.randomBytes(3 * 1024 * 1024 + 1234);   // 3MB 多点，切成两段还得对得上
const half = Math.floor(big.length / 2);
const p1 = big.subarray(0, half);
const p2 = big.subarray(half);
const expect = crypto.createHash("sha256").update(big).digest("hex");

const server = http.createServer((req, res) => {
  if (req.url.startsWith("/pc-mac-update.json")) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      version: "9.9.9", size: "3 MB", sha256: expect, notes: ["假清单"], page: "p",
      parts: [`http://127.0.0.1:${port}/part1`, `http://127.0.0.1:${port}/part2`],
    }));
    return;
  }
  if (req.url.startsWith("/part1")) { res.setHeader("content-length", p1.length); res.end(p1); return; }
  if (req.url.startsWith("/part2")) { res.setHeader("content-length", p2.length); res.end(p2); return; }
  res.statusCode = 404; res.end("nope");
});
let port = 0;

app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const m = await update.fetchManifest(`${base}/pc-mac-update.json`);
  ok(m.ok && m.data.version === "9.9.9", "清单能拉能解析", m.ok ? "" : m.reason);

  const found = update.pickNewer("0.3.3", m.data);
  ok(!!found, "9.9.9 比 0.3.3 新");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubu-upd-"));
  const files = [];
  let progressCalls = 0;
  for (let i = 0; i < found.parts.length; i++) {
    const f = path.join(dir, `part${i + 1}`);
    await update.download(found.parts[i], f, () => { progressCalls += 1; });
    files.push(f);
  }
  ok(progressCalls > 0, "下载过程有进度回调", `${progressCalls} 次`);

  const joined = path.join(dir, "out.dmg");
  await update.joinParts(files, joined);
  ok(fs.statSync(joined).size === big.length, "拼出来的大小对得上", `${fs.statSync(joined).size} vs ${big.length}`);

  const got = await update.sha256File(joined);
  ok(got === found.sha256, "sha256 校验通过");

  // 少一段应该被 sha256 抓出来（模拟下漏了一次）
  const broken = path.join(dir, "broken.dmg");
  await update.joinParts([files[0]], broken);
  const bad = await update.sha256File(broken);
  ok(bad !== found.sha256, "少拼一段会被 sha256 拦住");

  fs.rmSync(dir, { recursive: true, force: true });
  server.close();
  console.log(failed ? `\n${failed} 项没过` : "\n全部通过");
  app.exit(failed ? 1 : 0);
}).catch((e) => { console.error("FAIL", e && e.message); app.exit(1); });
