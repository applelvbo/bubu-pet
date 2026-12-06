/* ===== 卜卜桌宠 · 更新检查与下载 =====
   和移动端同一套思路：Gitee 仓库根目录放一份 pc-mac-update.json 当"更新清单"，
   App 定期拉它，比自己新就提示。区别在于 macOS 端不做静默替换 ——
   我们这套包是 ad-hoc 签名的，Squirrel 那套自动更新用不了，
   所以流程是「下载 → 校验 → 解开 dmg → 让用户拖进应用程序」。

   Gitee 单个附件上限 100MB，而 dmg 有 126MB，所以清单里用 parts 数组：
   发布时把 dmg 切成两半分别上传，这里下完再拼回去。为什么不分更小：
   两段刚好卡在限制内，下载次数也少。
*/

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { net } = require("electron");

/** "0.3.10" → [0,3,10]；容忍 "v" 前缀和后缀（-beta 之类直接忽略） */
function parseVersion(v) {
  const m = String(v || "").trim().match(/^v?(\d+(?:\.\d+)*)/i);
  if (!m) return null;
  return m[1].split(".").map((n) => Number(n) || 0);
}

/** a>b 返回 1，相等 0，a<b 返回 -1；解析不出来按 0 处理（当成一样大，不乱提示） */
function cmpVersion(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 请求一个 URL 拿到 Buffer（跟重定向、带超时）；失败抛错 */
function request(url, timeoutMs = 12_000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = net.request({ url, redirect: "follow" });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { req.abort(); } catch { /* 已经结束 */ }
      reject(new Error("请求超时"));
    }, timeoutMs);
    req.on("response", (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
      });
      res.on("error", (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } });
    });
    req.on("error", (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } });
    req.end();
  });
}

/** 拉更新清单；网络/格式任何一环不对都返回 {ok:false, reason} */
async function fetchManifest(url, timeoutMs) {
  try {
    const res = await request(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, timeoutMs);
    if (res.status !== 200) return { ok: false, reason: `HTTP ${res.status}` };
    const data = JSON.parse(res.body.toString("utf8"));
    if (!parseVersion(data.version)) return { ok: false, reason: "清单里没有版本号" };
    if (!Array.isArray(data.parts) || !data.parts.length) return { ok: false, reason: "清单里没有下载地址" };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, reason: e && e.message ? e.message : "网络不通" };
  }
}

/** 有新版才返回详细信息，否则 null */
function pickNewer(currentVersion, manifest) {
  if (!manifest) return null;
  if (cmpVersion(manifest.version, currentVersion) <= 0) return null;
  return {
    version: manifest.version,
    notes: Array.isArray(manifest.notes) ? manifest.notes.slice(0, 8) : [],
    parts: manifest.parts,
    sha256: typeof manifest.sha256 === "string" ? manifest.sha256.toLowerCase() : "",
    page: typeof manifest.page === "string" ? manifest.page : "",
    size: typeof manifest.size === "string" ? manifest.size : "",
  };
}

/** 下载一个 URL 到文件（边下边落盘），onProgress(已收字节, 总字节) */
function download(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(dest);
    const req = net.request({ url, redirect: "follow" });
    let got = 0;
    let expected = 0;
    let done = false;
    const fail = (e) => {
      if (done) return;
      done = true;
      out.destroy();
      reject(e instanceof Error ? e : new Error(String(e)));
    };
    req.on("response", (res) => {
      if (res.statusCode !== 200) return fail(new Error(`下载失败 HTTP ${res.statusCode}`));
      expected = Number(res.headers["content-length"] || 0);
      res.on("data", (c) => {
        got += c.length;
        if (onProgress) onProgress(got, expected);
      });
      res.pipe(out);
      res.on("error", fail);
      out.on("error", fail);
      out.on("finish", () => {
        if (done) return;
        done = true;
        resolve({ bytes: got });
      });
    });
    req.on("error", fail);
    req.end();
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(file);
    s.on("data", (c) => h.update(c));
    s.on("end", () => resolve(h.digest("hex")));
    s.on("error", reject);
  });
}

/** 把切开的几段按顺序拼回一个文件（流式，不会把 126MB 读进内存） */
function joinParts(files, dest) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    let total = 0;
    out.on("error", reject);
    out.on("finish", () => resolve({ bytes: total }));   // 只能 resolve 一次，且必须带 bytes
    let i = 0;
    const next = () => {
      if (i >= files.length) return out.end();
      const s = fs.createReadStream(files[i++]);
      s.on("error", reject);
      s.on("data", (c) => { total += c.length; });
      s.on("end", next);
      s.pipe(out, { end: false });
    };
    next();
  });
}

module.exports = { parseVersion, cmpVersion, request, fetchManifest, pickNewer, download, sha256File, joinParts };
