/* ===== 使用统计（ThinkingData / 数数科技）=====

   为什么不用官方 thinkingdata-node：
   1. 打包配置 files 里只有 electron/prototype/assets，没有 node_modules。引一个依赖
      就得把 node_modules 打进去，包体积和 asar 都会变脏。
   2. 官方 Node SDK 的批量消费者 flush 时先清空 buffer 再发请求，请求失败那批数据
      直接丢，也没有落盘。桌宠是常驻进程，合盖断网是常态，丢的会比收的多。
   这里自己发：队列 + 落盘 + 失败退避重试 + 退出前同步 flush。协议就是官方
   RESTful 的 /sync_json（appid + data[]，header compress: gzip），跟 SDK 等价。

   隐私：默认匿名（distinct_id 是本地随机 UUID，不含任何硬件/账号信息），
   托盘菜单里有开关，关掉即清空队列、不再上报。TA_APP_ID 为空时整个模块静默。
*/

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const zlib = require("node:zlib");
const https = require("node:https");
const http = require("node:http");
const crypto = require("node:crypto");

const LIB = "Node";
const LIB_VERSION = "1.0.0";
const BATCH = 20;            // 每批最多 20 条（与官方 SDK 默认一致）
const FLUSH_MS = 5000;       // 攒 5 秒就发，桌宠事件稀疏，不做实时
const MAX_QUEUE = 500;       // 最多留 500 条，超了丢最老的
const RETRY_MIN = 15_000;
const RETRY_MAX = 5 * 60_000;
const TIMEOUT = 8000;

/* ---------- 配置 ---------- */
const cfgPath = path.join(__dirname, "ta-config.json");
let cfg = { appId: "", serverUrl: "https://receiver.ta.thinkingdata.cn", enabled: true };
try {
  Object.assign(cfg, JSON.parse(fs.readFileSync(cfgPath, "utf8")));
} catch { /* 没有配置文件就走默认：appId 空 = 不上报 */ }
if (process.env.TA_APP_ID) cfg.appId = process.env.TA_APP_ID;
if (process.env.TA_SERVER) cfg.serverUrl = process.env.TA_SERVER;
if (process.env.PET_NO_ANALYTICS) cfg.enabled = false;

/* ---------- 运行态 ---------- */
let dir = "";
let distinctId = "";
let superProps = {};
let queue = [];
let enabled = false;
let started = false;
let sending = false;
let timer = null;
let retryAt = 0;
let fails = 0;
let sessionStart = 0;
let errorsLogged = 0;
const stats = { sent: 0, failed: 0, dropped: 0, lastError: "" };

const stateFile = () => path.join(dir, "ta-device.json");
const queueFile = () => path.join(dir, "ta-queue.jsonl");

/* ---------- 小工具 ---------- */
const pad = (n, w = 2) => String(n).padStart(w, "0");

/** TA 只认 yyyy-MM-dd HH:mm:ss(.SSS)，按本地时区写，配 #zone_offset 一起传 */
function fmtTime(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** 属性值只允许 string / number / boolean / Date，别的（undefined、对象、函数）直接丢掉，
    否则整批会被服务端判非法。字符串截 800 字，别把异常堆栈整段塞进去。 */
function cleanProps(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string") { if (v) out[k] = v.slice(0, 800); continue; }
    if (typeof v === "number") { if (Number.isFinite(v)) out[k] = v; continue; }
    if (typeof v === "boolean") { out[k] = v; continue; }
    if (v instanceof Date) { out[k] = fmtTime(v); continue; }
  }
  return out;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch { /* 写不进去不影响运行 */ }
}

/* ---------- 队列落盘：网断了、进程被强杀，下次启动接着发 ---------- */
function persistQueue() {
  try {
    if (!queue.length) { fs.rmSync(queueFile(), { force: true }); return; }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(queueFile(), queue.map((e) => JSON.stringify(e)).join("\n") + "\n");
  } catch { /* 尽力 */ }
}

function loadQueue() {
  try {
    const raw = fs.readFileSync(queueFile(), "utf8");
    const list = raw.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } });
    queue = list.filter((e) => e && e["#event_name"]).slice(-MAX_QUEUE);
  } catch { queue = []; }
}

/* ---------- 发送 ---------- */
function post(batch) {
  return new Promise((resolve, reject) => {
    const payload = { appid: cfg.appId, data: batch };
    if (process.env.TA_DEBUG) payload.debug = "1";     // 调试模式会回具体错因，正式包别开
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));

    const base = String(cfg.serverUrl || "").replace(/\/+$/, "");
    const u = new URL(base + "/sync_json");
    const lib = u.protocol === "http:" ? http : https;

    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === "http:" ? 80 : 443),
      path: u.pathname + (u.search || ""),
      method: "POST",
      timeout: TIMEOUT,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip",
        compress: "gzip",          // TA 私有 header：告诉服务端这段 body 是 gzip
        client: "1",               // 用上报端 IP 补 #ip，后台才有省市分布
        appid: cfg.appId,
        "Content-Length": gz.length,
      },
    }, (res) => {
      let raw = "";
      res.on("data", (c) => { raw += c; });
      res.on("end", () => {
        let j = null;
        try { j = JSON.parse(raw); } catch { /* 非 JSON 就是错 */ }
        if (res.statusCode === 200 && j && j.code === 0) resolve(j);
        else reject(new Error(`HTTP ${res.statusCode} ${String(raw).slice(0, 200)}`));
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(gz);
  });
}

function schedule(delay) {
  clearTimeout(timer);
  timer = null;
  if (!enabled || !queue.length) return;
  const wait = Math.max(0, delay ?? (retryAt > Date.now() ? retryAt - Date.now() : FLUSH_MS));
  timer = setTimeout(() => { timer = null; flush(); }, wait);
}

async function flush() {
  if (!enabled || sending || !queue.length) return;
  sending = true;
  try {
    while (queue.length) {
      const batch = queue.slice(0, BATCH);
      try {
        await post(batch);
        queue.splice(0, batch.length);        // 成功才出队，失败那批原样留着
        stats.sent += batch.length;
        fails = 0;
        retryAt = 0;
        persistQueue();
      } catch (e) {
        stats.failed++;
        stats.lastError = e.message;
        fails++;
        retryAt = Date.now() + Math.min(RETRY_MAX, RETRY_MIN * 2 ** Math.min(fails - 1, 4));
        persistQueue();
        if (process.env.PET_TRACE) console.log("TA flush 失败:", e.message);
        break;
      }
    }
  } finally {
    sending = false;
    schedule();
  }
}

/* ---------- 对外 ---------- */

/** opts: { dir, version, platform, arch, locale, screenW, screenH, analyticsOn } */
function init(opts = {}) {
  if (started) return api;
  started = true;
  dir = opts.dir || os.tmpdir();
  enabled = cfg.enabled && !!cfg.appId && opts.analyticsOn !== false;
  sessionStart = Date.now();

  let st = readJson(stateFile(), {});
  if (!st.deviceId) {
    st = { deviceId: crypto.randomUUID(), installTime: Date.now(), launches: 0 };
  }
  const prevVersion = st.version || "";
  st.launches = (Number(st.launches) || 0) + 1;
  st.version = opts.version || st.version || "";
  st.lastLaunchAt = Date.now();
  writeJson(stateFile(), st);
  distinctId = st.deviceId;

  superProps = cleanProps({
    "#lib": LIB,
    "#lib_version": LIB_VERSION,
    "#os": opts.platform === "darwin" ? "macOS" : opts.platform === "win32" ? "Windows" : "Linux",
    "#os_version": os.release(),
    "#app_version": opts.version || "",
    "#screen_width": opts.screenW || 0,
    "#screen_height": opts.screenH || 0,
    "#system_language": opts.locale || "",
    "#zone_offset": -new Date().getTimezoneOffset() / 60,
    app: "bubu-pet",
    channel: opts.platform || "",
    arch: opts.arch || "",
    install_id: st.deviceId.slice(0, 8),     // 方便在后台对同一个人的事件串起来看
    launch_count: st.launches,
  });

  loadQueue();
  if (enabled) {
    track("app_launch", {
      first_launch: st.launches === 1,
      launch_count: st.launches,
      prev_version: prevVersion,
      version_changed: !!prevVersion && prevVersion !== st.version,
      is_upgrade: !!prevVersion && prevVersion !== st.version,
    });
    schedule(1200);                          // 启动 1.2 秒后再发，别抢启动时的网络
  } else {
    queue = [];
    persistQueue();
  }
  if (process.env.PET_TRACE) {
    console.log(`TA init: enabled=${enabled} appId=${cfg.appId ? cfg.appId.slice(0, 4) + "…" : "(空)"} server=${cfg.serverUrl} queued=${queue.length}`);
  }
  return api;
}

function track(event, props = {}) {
  if (!started || !enabled || !event) return;
  queue.push({
    "#type": "track",
    "#event_name": String(event).slice(0, 50),
    "#time": fmtTime(new Date()),
    "#distinct_id": distinctId,
    "#uuid": crypto.randomUUID(),            // 重复发送时 TA 端按 uuid 去重
    properties: { ...superProps, ...cleanProps(props) },
  });
  if (queue.length > MAX_QUEUE) {
    stats.dropped += queue.length - MAX_QUEUE;
    queue.splice(0, queue.length - MAX_QUEUE);
  }
  schedule();
}

/** 用户级属性（比如「累计点了多少下」），走 user_set */
function userSet(props = {}) {
  if (!started || !enabled) return;
  queue.push({
    "#type": "user_set",
    "#time": fmtTime(new Date()),
    "#distinct_id": distinctId,
    "#uuid": crypto.randomUUID(),
    properties: cleanProps(props),
  });
  schedule();
}

function setEnabled(on) {
  const next = !!on && cfg.enabled && !!cfg.appId;
  if (next === enabled) return;
  enabled = next;
  if (!enabled) {
    clearTimeout(timer);
    timer = null;
    queue = [];
    persistQueue();
  } else {
    sessionStart = Date.now();
    track("analytics_on", {});
  }
}

/** 退出前调：停止定时器、补一条 app_quit、尽力发完（超时就留盘下次再发） */
function close(timeout = 1200) {
  clearTimeout(timer);
  timer = null;
  if (enabled && started) {
    const sec = Math.round((Date.now() - sessionStart) / 1000);
    track("app_quit", { duration_s: sec, duration_min: Math.round(sec / 6) / 10 });
  }
  const done = flush();
  return Promise.race([done, new Promise((r) => setTimeout(r, timeout))])
    .finally(() => { persistQueue(); });
}

const api = { init, track, userSet, setEnabled, flush, close, stats, get enabled() { return enabled; } };

module.exports = api;
