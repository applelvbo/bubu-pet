/* ===== 卜卜桌宠 · 缓存清理 =====
   桌宠是常驻进程，开机就起、一天挂到晚，Chromium 会在 userData 下慢慢堆东西：
     · HTTP 缓存 / V8 字节码缓存 / Service Worker（session API 能清）
     · GPU 着色器缓存（GPUCache / Dawn / Graphite / Shader，session API 清不掉，只能删目录）
   实测一台跑了几天的机器：userData 7.6MB，其中 GraphiteDawnCache 5.7MB 是最大头，
   HTTP/Code Cache 反而只有几十 KB —— 这玩意儿不会吃满硬盘，但体积堆上去
   启动和切尺寸的首帧会变慢，所以给一条手动出口 + 一条自动巡检。

   只碰缓存目录，绝不碰 pet-state.json（位置、提醒开关、天气开关都在里面）。
*/

const fs = require("node:fs");
const path = require("node:path");

/* 网络 / 字节码 / 站点缓存：session.clearCache 等 API 负责清 */
const WEB_DIRS = ["Cache", "Code Cache", "Service Worker", "blob_storage"];

/* GPU 侧的磁盘缓存：没有 API 可清，只能删目录，Chromium 会自己重建。
   macOS 上 unlink 对已打开的句柄安全（inode 留到句柄关闭），删了不会崩；
   Windows 上偶尔会因文件占用失败，所以一律 try/catch 跳过。 */
const GPU_DIRS = [
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GraphiteDawnCache",
  "GrShaderCache",
  "ShaderCache",
];

const CACHE_DIRS = [...WEB_DIRS, ...GPU_DIRS];

/** 递归求目录大小（字节）。读不到就跳过，不抛错 —— 清缓存这种杂事不能把主流程带崩。 */
function dirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p);
    else {
      try { total += fs.statSync(p).size; } catch { /* 正被写/已删，跳过 */ }
    }
  }
  return total;
}

/** 各缓存目录占用：[{ name, bytes, kind }]，按大小降序 */
function parts(userData) {
  return CACHE_DIRS
    .map((name) => ({
      name,
      bytes: dirBytes(path.join(userData, name)),
      kind: GPU_DIRS.includes(name) ? "gpu" : "web",
    }))
    .filter((x) => x.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
}

/** 缓存总占用（字节） */
function total(userData) {
  return parts(userData).reduce((s, x) => s + x.bytes, 0);
}

/** 删掉指定的缓存子目录，返回真的清掉多少字节（删不动的跳过并计入 remaining） */
function removeDirs(userData, names) {
  let freed = 0;
  let failed = 0;
  for (const name of names) {
    const dir = path.join(userData, name);
    const bytes = dirBytes(dir);
    if (!bytes) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
      freed += bytes;
    } catch {
      failed += 1;               // 被占用（多见于 Windows），留着下次再说
    }
  }
  return { freed, failed };
}

/** 人话：12.4 MB / 820 KB / 0 B */
function fmt(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

module.exports = { WEB_DIRS, GPU_DIRS, CACHE_DIRS, dirBytes, parts, total, removeDirs, fmt };
