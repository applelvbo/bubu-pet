/**
 * 卜卜 · 安装统计 Worker（Cloudflare Workers + D1）
 * ---------------------------------------------------------------------------
 * 只有一个目的：release 包首次启动时报一条，之后每次启动更新 last_seen。
 * 不做用户画像、不存原始 IP、不接第三方 SDK。
 *
 * 接口
 *   POST /v1/install        客户端上报（body 见 README）
 *   GET  /api/stats?key=XX  汇总数据 JSON
 *   GET  /api/list?key=XX   最近 100 条明细 JSON
 *   GET  /?key=XX           一个简陋但够用的看板
 *   GET  /healthz           探活
 *
 * 环境变量
 *   ADMIN_KEY   secret，看数据要带 ?key=
 *   DB          D1 绑定（wrangler.toml 里配）
 */

const MAX_BODY = 2048;            // 上报包上限 2KB，正常客户端 ~300B
const CN_OFFSET = 8 * 3600_000;   // 统计按北京时间切天
const DAY = 86_400_000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors() });
    }

    try {
      if (path === "/v1/install" && request.method === "POST") return await onReport(request, env);
      if (path === "/api/stats") return await onStats(url, env);
      if (path === "/api/list") return await onList(url, env);
      if (path === "/" || path === "/dashboard") return await onDashboard(url, env);
      if (path === "/healthz") return new Response("ok", { headers: { "content-type": "text/plain;charset=utf-8" } });
      return new Response("not found", { status: 404 });
    } catch (err) {
      return json({ ok: false, error: String((err && err.message) || err) }, 500);
    }
  },
};

/* ============================ 上报 ============================ */

async function onReport(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ ok: false, error: "too large" }, 413);

  let d;
  try {
    d = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }
  if (!d || typeof d !== "object") return json({ ok: false, error: "bad json" }, 400);

  // 双保险：debug 包即使被改坏了也别进库
  if (String(d.ch) !== "release") return json({ ok: true, skipped: "not release" }, 202);

  const id = String(d.id || "").toLowerCase();
  if (!/^[0-9a-f]{16,64}$/.test(id)) return json({ ok: false, error: "bad id" }, 400);

  const cf = request.cf || {};
  const now = Date.now();
  const ip = request.headers.get("cf-connecting-ip") || "";

  const row = {
    version: str(d.v, 24),
    version_code: int(d.vc, 0),
    channel: str(d.ch, 16),
    brand: str(d.br, 40),
    model: str(d.m, 60),
    os: str(d.os, 40),
    sdk: int(d.sdk, 0),
    width: int(d.w, 0),
    height: int(d.h, 0),
    lang: str(d.lang, 16),
    tz: str(d.tz, 40),
    country: str(cf.country || request.headers.get("cf-ipcountry"), 8),
    region: str(cf.region, 64),
    city: str(cf.city, 64),
    colo: str(cf.colo, 8),
    ip_hash: await sha12(ip),
  };

  await env.DB.prepare(
    `INSERT INTO installs
       (id, first_seen, last_seen, opens, version, version_code, channel,
        brand, model, os, sdk, width, height, lang, tz,
        country, region, city, colo, ip_hash)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       last_seen    = excluded.last_seen,
       opens        = opens + 1,
       version      = excluded.version,
       version_code = excluded.version_code,
       os           = excluded.os,
       sdk          = excluded.sdk,
       width        = excluded.width,
       height       = excluded.height,
       country      = excluded.country,
       region       = excluded.region,
       city         = excluded.city`
  )
    .bind(
      id, now, now,
      row.version, row.version_code, row.channel,
      row.brand, row.model, row.os, row.sdk, row.width, row.height, row.lang, row.tz,
      row.country, row.region, row.city, row.colo, row.ip_hash
    )
    .run();

  return json({ ok: true }, 200);
}

/* ============================ 统计 ============================ */

async function onStats(url, env) {
  if (!authed(url, env)) return json({ ok: false, error: "unauthorized" }, 401);
  return json(await collect(env), 200);
}

async function onList(url, env) {
  if (!authed(url, env)) return json({ ok: false, error: "unauthorized" }, 401);
  const r = await env.DB.prepare(
    `SELECT id, first_seen, last_seen, opens, version, brand, model, os, sdk,
            country, region, city, channel
       FROM installs ORDER BY last_seen DESC LIMIT 100`
  ).all();
  return json({ ok: true, rows: r.results }, 200);
}

async function collect(env) {
  const now = Date.now();
  const day0 = startOfDay(now);
  const day7 = day0 - 6 * DAY;      // 含今天共 7 天
  const day30 = day0 - 29 * DAY;
  const act = now - DAY;            // 近 24h 启动过

  const res = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) n FROM installs"),
    env.DB.prepare("SELECT COUNT(*) n FROM installs WHERE first_seen >= ?").bind(day0),
    env.DB.prepare("SELECT COUNT(*) n FROM installs WHERE first_seen >= ?").bind(day7),
    env.DB.prepare("SELECT COUNT(*) n FROM installs WHERE first_seen >= ?").bind(day30),
    env.DB.prepare("SELECT COUNT(*) n FROM installs WHERE last_seen >= ?").bind(act),
    env.DB.prepare("SELECT country name, COUNT(*) n FROM installs GROUP BY country ORDER BY n DESC LIMIT 15"),
    env.DB.prepare("SELECT region name, city, COUNT(*) n FROM installs GROUP BY region, city ORDER BY n DESC LIMIT 15"),
    env.DB.prepare("SELECT brand || ' ' || model name, COUNT(*) n FROM installs GROUP BY brand, model ORDER BY n DESC LIMIT 15"),
    env.DB.prepare("SELECT version name, COUNT(*) n FROM installs GROUP BY version ORDER BY n DESC LIMIT 10"),
    env.DB.prepare("SELECT channel name, COUNT(*) n FROM installs GROUP BY channel ORDER BY n DESC LIMIT 10"),
    env.DB.prepare(
      `SELECT (first_seen + ${CN_OFFSET}) / ${DAY} AS d, COUNT(*) n
         FROM installs WHERE first_seen >= ? GROUP BY d ORDER BY d`
    ).bind(day7),
  ]);

  const num = (i) => (res[i].results[0] && res[i].results[0].n) || 0;

  const days = res[10].results.map((r) => ({
    // r.d 是"北京日序号"，乘回一天得到该日 UTC 零点，取日期正好是北京那天的日期
    d: new Date(Number(r.d) * DAY).toISOString().slice(5, 10),
    n: r.n,
  }));

  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    total: num(0),
    today: num(1),
    week: num(2),
    month: num(3),
    active24h: num(4),
    countries: res[5].results,
    regions: res[6].results.map((r) => {
      const reg = (r.name || "").trim();
      const city = (r.city || "").trim();
      let name = reg || city || "未知";
      // CF 对部分城市 region 和 city 是同一个词，别拼成 "Tokyo Tokyo"
      if (city && reg && city !== reg && !reg.includes(city)) name = `${reg} ${city}`;
      return { name, n: r.n };
    }),
    models: res[7].results,
    versions: res[8].results,
    channels: res[9].results,
    days,
  };
}

/* ============================ 看板 ============================ */

async function onDashboard(url, env) {
  if (!authed(url, env)) {
    return html(
      `<!doctype html><meta charset="utf-8"><title>卜卜统计</title>
       <body style="font:15px/1.6 -apple-system,'PingFang SC',sans-serif;padding:60px;color:#3a2a22;background:#fff7ef">
       <h2>需要 key</h2><p>地址后面加 <code>?key=你的 ADMIN_KEY</code>。</p></body>`,
      401
    );
  }

  const s = await collect(env);
  const key = encodeURIComponent(url.searchParams.get("key") || "");
  const maxDay = Math.max(1, ...s.days.map((d) => d.n));

  const bars = s.days.length
    ? s.days
        .map(
          (d) => `<div class="col" title="${d.d} · ${d.n}">
            <div class="bar" style="height:${Math.max(4, Math.round((d.n / maxDay) * 96))}px"></div>
            <div class="lab">${d.d}</div>
          </div>`
        )
        .join("")
    : `<p class="empty">最近 7 天没有新增</p>`;

  const list = (rows) =>
    rows.length
      ? rows
          .map(
            (r) => `<li><span>${esc(String(r.name || "未知"))}</span><b>${r.n}</b></li>`
          )
          .join("")
      : `<li class="empty">还没有数据</li>`;

  return html(`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>卜卜 · 安装统计</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:26px 18px 60px;background:linear-gradient(170deg,#fff7ef,#f6f1ea 40%,#eceff7);
       color:#3a2a22;font:14px/1.5 -apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif}
  .wrap{max-width:760px;margin:0 auto}
  h1{font-size:19px;margin:0 0 4px;font-weight:600}
  .sub{color:#9a8a80;font-size:12.5px;margin:0 0 20px}
  .cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px}
  .card{background:#fff;border:1px solid rgba(120,90,70,.1);border-radius:14px;padding:13px 14px}
  .card .n{font-size:23px;font-weight:700;letter-spacing:-.5px}
  .card .t{font-size:11.5px;color:#9a8a80;margin-top:2px}
  .card.hot .n{color:#f1651f}
  .panel{background:#fff;border:1px solid rgba(120,90,70,.1);border-radius:16px;padding:15px 16px;margin-bottom:14px}
  .panel h2{font-size:13px;margin:0 0 12px;font-weight:600;color:#6d5a4e}
  .chart{display:flex;align-items:flex-end;gap:8px;height:126px;padding-top:6px}
  .col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:5px}
  .bar{width:100%;max-width:46px;border-radius:6px 6px 3px 3px;background:linear-gradient(180deg,#ffb27a,#ff8a4b);min-height:4px}
  .lab{font-size:10.5px;color:#a89a90}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
  ul{list-style:none;margin:0;padding:0}
  li{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed rgba(120,90,70,.12);font-size:12.5px}
  li:last-child{border-bottom:0}
  li b{color:#f1651f;font-weight:600}
  li.empty{color:#b3a69c;justify-content:flex-start}
  @media(max-width:560px){.cards{grid-template-columns:1fr 1fr}.grid{grid-template-columns:1fr}}
</style></head>
<body><div class="wrap">
  <h1>卜卜 · 安装统计</h1>
  <p class="sub">只收 release 包 · 不存原始 IP · 数据在 Cloudflare D1</p>

  <div class="cards">
    <div class="card"><div class="n">${s.total}</div><div class="t">累计安装</div></div>
    <div class="card hot"><div class="n">${s.today}</div><div class="t">今日新增</div></div>
    <div class="card"><div class="n">${s.week}</div><div class="t">近 7 天</div></div>
    <div class="card"><div class="n">${s.active24h}</div><div class="t">24 小时活跃</div></div>
  </div>

  <div class="panel"><h2>最近 7 天新增</h2><div class="chart">${bars}</div></div>

  <div class="grid">
    <div class="panel"><h2>地区</h2><ul>${list(s.regions)}</ul></div>
    <div class="panel"><h2>机型</h2><ul>${list(s.models)}</ul></div>
    <div class="panel"><h2>版本</h2><ul>${list(s.versions)}</ul></div>
    <div class="panel"><h2>国家 / 地区</h2><ul>${list(s.countries)}</ul></div>
  </div>

  <p class="sub" style="text-align:center;margin-top:18px">
    生成于 ${esc(s.generatedAt.replace("T", " ").slice(0, 19))} UTC ·
    <a href="/api/stats?key=${key}" style="color:#f1651f">JSON</a> ·
    <a href="/api/list?key=${key}" style="color:#f1651f">明细</a>
  </p>
</div></body></html>`);
}

/* ============================ 小工具 ============================ */

function authed(url, env) {
  const want = env.ADMIN_KEY || "";
  const got = url.searchParams.get("key") || "";
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

function startOfDay(ms) {
  return Math.floor((ms + CN_OFFSET) / DAY) * DAY - CN_OFFSET;
}

async function sha12(s) {
  if (!s) return "";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf).slice(0, 6))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const str = (v, max) => (v == null ? "" : String(v).slice(0, max));
const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : d;
};

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function cors() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json;charset=utf-8", "cache-control": "no-store", ...cors() },
  });
}

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" },
  });
}
