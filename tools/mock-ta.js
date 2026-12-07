/* 本地假 TA 接收端：收 gzip 的 /sync_json，落一份到 --out 指定的文件。
   只用于联调，跑在 127.0.0.1 上。用法：node tools/mock-ta.js --port 8787 --out /tmp/ta-got.jsonl */
const http = require("node:http");
const zlib = require("node:zlib");
const fs = require("node:fs");

const argv = process.argv.slice(2);
const getArg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const port = Number(getArg("--port", 8787));
const out = getArg("--out", "/tmp/ta-got.jsonl");
let mode = "ok";

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.url.startsWith("/mode/")) {              // /mode/fail 切失败，/mode/ok 切回
      mode = req.url.slice(6);
      res.writeHead(200).end(mode);
      return;
    }
    if (req.url !== "/sync_json") { res.writeHead(404).end(); return; }
    let body = null;
    try { body = JSON.parse(zlib.gunzipSync(Buffer.concat(chunks)).toString("utf8")); } catch { /* 明文也试一下 */ }
    if (!body) { try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { res.writeHead(400).end(); return; } }
    if (mode === "fail") { res.writeHead(500).end("boom"); return; }
    const bad = [];
    if (!body.appid) bad.push("appid 缺失");
    for (const e of body.data || []) {
      if (!e["#event_name"]) bad.push("#event_name 缺失");
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(e["#time"])) bad.push("#time 格式错");
    }
    if (bad.length) { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code: -1, msg: bad.join("; ") })); return; }
    fs.appendFileSync(out, body.data.map((e) => JSON.stringify(e)).join("\n") + "\n");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code: 0 }));
  });
});

server.listen(port, "127.0.0.1", () => console.log("MOCK_TA listening", port, "->", out));
