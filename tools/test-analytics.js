/* 统计模块自测：起一个假的 TA 接收端，跑一遍「正常发 / 断网入队 / 恢复后补发」。
   用法：node tools/test-analytics.js
   国内接收端是 https，这里用本地 http 模拟，协议字段完全一致（appid + data[] + gzip）。 */

const http = require("node:http");
const zlib = require("node:zlib");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const got = [];
let mode = "ok";          // ok | fail

const server = http.createServer((req, res) => {
  if (req.url !== "/sync_json") { res.writeHead(404).end(); return; }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    let body;
    try {
      body = JSON.parse(zlib.gunzipSync(raw).toString("utf8"));
    } catch (e) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code: -1, msg: "gunzip failed: " + e.message }));
      return;
    }
    if (mode === "fail") { res.writeHead(500).end("boom"); return; }
    // 真实服务端会校验 appid / 事件名 / 属性类型，这里照抄关键几条
    const bad = [];
    if (!body.appid) bad.push("appid 缺失");
    for (const e of body.data || []) {
      if (!e["#event_name"]) bad.push("#event_name 缺失");
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(e["#time"])) bad.push("#time 格式不对: " + e["#time"]);
      if (!e["#distinct_id"]) bad.push("#distinct_id 缺失");
      for (const [k, v] of Object.entries(e.properties || {})) {
        if (!/^[A-Za-z#]/.test(k)) bad.push("属性名不合法: " + k);
        if (v !== null && typeof v === "object") bad.push("属性值不是基本类型: " + k);
      }
    }
    if (bad.length) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code: -1, msg: bad.join("; ") }));
      return;
    }
    got.push({ headers: req.headers, body });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code: 0 }));
  });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  process.env.TA_APP_ID = "test-appid";
  process.env.TA_SERVER = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ta-test-"));

  const ta = require("../electron/analytics.js");
  ta.init({ dir, version: "0.3.22", platform: "darwin", arch: "arm64", locale: "zh-CN", screenW: 2560, screenH: 1415 });

  ta.track("pet_click", { combo: 3 });
  ta.track("tray_action", { action: "say" });
  ta.track("weird", { ok: 1, nope: undefined, obj: { a: 1 }, s: "x".repeat(2000), b: true });
  await sleep(6000);
  console.log("第一批送达条数:", got.length ? got[0].body.data.length : 0);

  // 断网：接收端返回 500，队列应留在盘上
  mode = "fail";
  ta.track("offline_event", { a: 1 });
  await sleep(6000);
  const qf = path.join(dir, "ta-queue.jsonl");
  console.log("断网后落盘条数:", fs.existsSync(qf) ? fs.readFileSync(qf, "utf8").trim().split("\n").length : 0);

  // 恢复：等退避（15s）自动补发
  mode = "ok";
  console.log("等待退避重试…");
  await sleep(17000);
  const flat = got.flatMap((g) => g.body.data);
  console.log("恢复后累计送达:", flat.length, "含 offline_event:", flat.some((e) => e["#event_name"] === "offline_event"));

  // 退出 flush：app_quit 应该带上
  await ta.close(2000);
  const all = got.flatMap((g) => g.body.data).map((e) => e["#event_name"]);
  console.log("事件清单:", [...new Set(all)].join(","));
  console.log("含 app_quit:", all.includes("app_quit"));
  console.log("排队残留:", ta.stats.failed, "次失败 /", ta.stats.sent, "条成功");

  // 预览一条完整事件
  const sample = got[0] && got[0].body.data.filter((e) => e["#event_name"] === "weird")[0];
  console.log("样本事件:", JSON.stringify(sample, null, 2).slice(0, 900));
  console.log("headers:", JSON.stringify({ compress: got[0].headers.compress, appid: got[0].headers.appid, client: got[0].headers.client, ce: got[0].headers["content-encoding"] }));

  // 关掉开关后不该再发
  const before = got.flatMap((g) => g.body.data).length;
  ta.setEnabled(false);
  ta.track("should_not_send", {});
  await ta.close(800);
  const after = got.flatMap((g) => g.body.data).length;
  console.log("关开关后新增条数（应为 0）:", after - before);

  server.close();
  process.exit(0);
})();
