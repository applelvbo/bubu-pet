/* ===== 卜卜桌宠 · 天气（主进程侧）=====
   与移动端 WeatherFetcher 同源同规则，保证同一个城市两边说法一致：
   1) 定位：ip-api.com（免 key）一次拿城市名 + 经纬度
   2) 天气：wttr.in 按经纬度查 j1，自己把 weatherCode 翻成中文
      （不用 wttr.in 自带的 lang_zh —— 它中文表述不稳定，城市名也对不上）
   3) 组装成三行气泡文本 + 明日一行 + 明日那句人话

   全程免 key、免注册，纯公开接口。失败就返回 { ok:false }，调用方静默跳过。
*/

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const CACHE_MS = 60 * 60 * 1000;   // 1 小时缓存，跟移动端一致

let cache = null;                  // { at, data }

/* ---------- 网络 ---------- */
async function getJson(url, ms = 9000) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Encoding": "gzip" },
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw new Error("http " + res.status);
  return res.json();
}

/* ---------- 主入口 ---------- */
/**
 * @param {{force?: boolean}} opt force=true 忽略缓存（手动刷新用）
 * @returns {Promise<object>} 成功 { ok:true, ...字段 }，失败 { ok:false, error }
 */
async function fetchWeather(opt = {}) {
  if (!opt.force && cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  try {
    const loc = await getJson("http://ip-api.com/json/?lang=zh-CN&fields=status,city,lat,lon");
    if (loc.status !== "success") throw new Error(loc.message || "定位失败");
    const city = (loc.city || "").replace(/市$/, "") || "本地";
    const raw = await getJson(`https://wttr.in/${loc.lat},${loc.lon}?format=j1&lang=zh`);
    const data = parse(city, raw);
    cache = { at: Date.now(), data };
    return data;
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

function cached() {
  return cache && Date.now() - cache.at < CACHE_MS ? cache.data : null;
}

/* ---------- 解析 ---------- */
function parse(city, raw) {
  const cur = (raw.current_condition || [])[0];
  if (!cur) throw new Error("wttr.in 没有 current_condition");
  const days = raw.weather || [];
  const d0 = days[0] || {};
  const astro = (d0.astronomy || [])[0] || {};
  const h0 = (d0.hourly || [])[Math.min(4, Math.max(0, (d0.hourly || []).length - 1))] || {};

  const w = {
    ok: true,
    city,
    desc: codeToChinese(num(cur.weatherCode), enDesc(cur)) || "多云",
    temp: Math.round(num(cur.temp_C)),
    feels: Math.round(num(cur.FeelsLikeC)),
    min: Math.round(num(d0.mintempC)),
    max: Math.round(num(d0.maxtempC)),
    humidity: Math.round(num(cur.humidity)),
    uv: Math.round(num(h0.uvIndex || cur.uvIndex)),
    rain: maxRainChance(d0),
    wind: windCn((cur.winddir16Point || "").trim(), num(cur.windspeedKmph)),
    sunrise: to24h(astro.sunrise),
    sunset: to24h(astro.sunset),
    updated: new Date().toTimeString().slice(0, 5),
  };
  w.clothesShort = clothesShort(w.max);
  w.clothes = clothesFor(w.max, w.min);
  w.tips = buildTips(w);
  w.notice = buildNotice(w);

  // 气泡三行：现在怎么样 / 今天多少度 / 该注意啥 + 穿什么
  // 第二行不再写「今天」——上一行就是此刻的天气，这行的区间自然是今天，
  // 去掉两个字能换回一行不折行（窗口只有 264 宽，每行大约 17 个字符）。
  w.text = `${w.city} ${w.desc} ${w.temp}℃\n${w.min}~${w.max}℃ · 体感 ${w.feels}℃\n`
    + (w.notice ? `${w.notice} · ` : "") + `穿${w.clothesShort}`;

  parseTomorrow(w, days);
  return w;
}

/** 明日：几度到几度 + 什么天 + 一句注意（描述取中午 12 点那格） */
function parseTomorrow(w, days) {
  const d1 = days[1];
  if (!d1) return;
  w.tMax = Math.round(num(d1.maxtempC));
  w.tMin = Math.round(num(d1.mintempC));
  w.tRain = maxRainChance(d1);
  const hs = d1.hourly || [];
  const noon = hs[Math.min(4, Math.max(0, hs.length - 1))] || {};
  w.tDesc = codeToChinese(num(noon.weatherCode), "") || "多云";

  // 借同一套规则算明日短提示（降雨/雾霾/温度都用明日的）
  const t = { ...w, desc: w.tDesc, max: w.tMax, min: w.tMin, rain: w.tRain };
  w.tNotice = buildNotice(t);

  let line = `明天 ${w.tDesc} ${w.tMin}~${w.tMax}℃`;
  if (w.tNotice) line += ` · ${w.tNotice}`;
  if (w.tMin <= 0) line += " · 注意防冻";
  w.tLine = line;
  w.tTip = tomorrowTip(w);
  w.tomorrowText = `${w.tLine}\n${w.tTip}`;
}

/** 明天那句「人话」：安全 > 保暖 > 舒适，命中就返回 */
function tomorrowTip(w) {
  const d = w.tDesc || "";
  const snow = d.includes("雪") || d.includes("冰") || d.includes("冻");
  const rain = d.includes("雨") || d.includes("雷") || w.tRain >= 50;
  if (snow) return "明天有雪，路上打滑，慢点走";
  if (rain) return "明天有雨，出门带把伞，路上慢点";
  if (d.includes("霾") || d.includes("雾")) return "明天有霾，出门戴个口罩";
  if (w.tMin <= 0) return "明天零下，路面可能结冰，慢点走";
  const drop = w.max - w.tMax;
  if (drop >= 5) return `明天比今天冷 ${drop} 度，多穿一件`;
  if (w.tMax >= 33) return "明天很热，注意防暑补水";
  if (w.tMax - w.tMin >= 12) return "明天早晚温差大，带件外套";
  return "明天天气平稳，正常安排就好";
}

/* ---------- 小工具 ---------- */
function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function enDesc(cur) {
  const a = cur.weatherDesc;
  return a && a[0] ? String(a[0].value || "") : "";
}

function maxRainChance(day) {
  let max = 0;
  for (const h of day.hourly || []) {
    max = Math.max(max, num(h.chanceofrain), num(h.chanceofsnow));
  }
  return Math.round(max);
}

/** "07:17 AM" → "07:17" */
function to24h(t) {
  if (!t) return "";
  const m = String(t).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return String(t).trim();
  let h = parseInt(m[1], 10) % 12;
  if (/PM/i.test(m[3])) h += 12;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** 16 方位 → 中文 + 蒲福风级 */
function windCn(dir16, kmph) {
  const p = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const cn = ["北", "北偏东", "东北", "东偏北", "东", "东偏南", "东南", "南偏东",
    "南", "南偏西", "西南", "西偏南", "西", "西偏北", "西北", "北偏西"];
  const i = p.findIndex((x) => x.toLowerCase() === String(dir16).toLowerCase());
  const level = beaufort(Math.round(kmph));
  return i < 0 ? `${level}级风` : `${cn[i]}风 ${level}级`;
}

function beaufort(kmph) {
  const top = [1, 5, 11, 19, 28, 38, 49, 61, 74, 88, 102, 117];
  for (let i = 0; i < top.length; i++) {
    if (kmph < top[i]) return i;
  }
  return 12;
}

/** 穿什么：按今日最高温定基调，温差大再补一句 */
function clothesFor(max, min) {
  let s;
  if (max >= 33) s = "短袖短裤，穿轻薄透气的，注意防晒";
  else if (max >= 28) s = "短袖 + 薄长裤，午后有点热";
  else if (max >= 23) s = "长袖衬衫或薄 T 恤，最舒服的温度";
  else if (max >= 18) s = "长袖 + 薄外套，脱穿都方便";
  else if (max >= 13) s = "卫衣或毛衣 + 外套";
  else if (max >= 8) s = "厚外套 / 薄羽绒，里面加件毛衣";
  else if (max >= 3) s = "棉衣或羽绒服，围巾手套备上";
  else if (max >= 0) s = "羽绒服 + 厚裤子，帽子围巾都戴上";
  else s = "厚羽绒 + 帽子围巾手套，能不出门就别出门";
  if (max - min >= 10 && min <= 15) s += "；早晚温差大，加件外套";
  return s;
}

/** 气泡用的短款式 */
function clothesShort(max) {
  if (max >= 33) return "短袖短裤";
  if (max >= 28) return "短袖";
  if (max >= 23) return "薄长袖";
  if (max >= 18) return "长袖+薄外套";
  if (max >= 13) return "毛衣+外套";
  if (max >= 8) return "厚外套";
  if (max >= 3) return "棉衣/羽绒";
  if (max >= 0) return "羽绒服+厚裤";
  return "厚羽绒";
}

/** 注意什么：最多三条，先安全后舒适 */
function buildTips(w) {
  const tips = [];
  const d = w.desc || "";
  if (d.includes("雨") || d.includes("雷")) tips.push("有雨，伞别忘带");
  if (d.includes("雪") || d.includes("冰")) tips.push("路面可能湿滑结冰，注意脚下");
  if (w.rain >= 50 && !d.includes("雨")) tips.push(`今天降水概率 ${w.rain}%，带把伞稳妥`);
  if (d.includes("霾") || d.includes("雾")) tips.push("能见度差、空气不好，戴个口罩");
  if (w.uv >= 6) tips.push("紫外线强，涂点防晒、戴个帽子");
  if (w.max >= 33) tips.push("高温天，多喝水别中暑");
  if (w.min <= 0) tips.push("零下，注意防冻，水管电器也留意");
  if (w.humidity > 0 && w.humidity <= 30) tips.push("空气干燥，多喝水、涂润唇膏");
  if (w.humidity >= 85) tips.push("湿气重，衣服不容易干");
  if (isWindy(w.wind)) tips.push("风有点大，骑车注意稳当");
  if (!tips.length) tips.push("天气平稳，正常安排就好");
  return tips.slice(0, 3);
}

/** 气泡第二行短提示：最多两条，用「·」隔开 */
function buildNotice(w) {
  const n = [];
  const d = w.desc || "";
  if (d.includes("雨") || d.includes("雷")) n.push("带伞");
  if (d.includes("雪") || d.includes("冰")) n.push("路滑慢行");
  if (d.includes("霾") || d.includes("雾")) n.push("戴口罩");
  if (!n.length && w.rain >= 50) n.push("带伞");
  if (w.uv >= 6) n.push("防晒");
  if (w.max >= 33) n.push("防中暑");
  if (w.min <= 0) n.push("注意防冻");
  if (w.max - w.min >= 10 && w.min <= 15) n.push("早晚加衣");
  if (w.humidity > 0 && w.humidity <= 30) n.push("多喝水");
  if (isWindy(w.wind)) n.push("风大");
  return n.slice(0, 2).join(" · ");
}

function isWindy(wind) {
  return typeof wind === "string" && /[5-8]级$/.test(wind);
}

/** weatherCode（WorldWeatherOnline 数值码）→ 中文，认不出就按英文兜底 */
function codeToChinese(code, en) {
  const t = {
    113: "晴", 116: "多云", 119: "阴", 122: "阴", 143: "薄雾", 149: "霾",
    176: "局部阵雨", 179: "局部阵雪", 182: "局部雨夹雪", 185: "局部冻毛毛雨",
    200: "附近雷暴", 227: "风吹雪", 230: "暴风雪", 248: "雾", 260: "冻雾",
    263: "局部小毛毛雨", 266: "小毛毛雨", 281: "冻毛毛雨", 284: "强冻毛毛雨",
    293: "局部小雨", 296: "小雨", 299: "间歇中雨", 302: "中雨",
    305: "间歇大雨", 308: "大雨", 311: "小冻雨", 314: "中到强冻雨",
    317: "小雨夹雪", 320: "中到强雨夹雪", 323: "局部小雪", 326: "小雪",
    329: "局部中雪", 332: "中雪", 335: "局部大雪", 338: "大雪",
    350: "冰粒", 353: "小阵雨", 356: "中到强阵雨", 359: "暴雨",
    362: "小雨夹雪阵", 365: "中到强雨夹雪阵", 368: "小阵雪", 371: "中到强阵雪",
    374: "小冰粒阵", 377: "中到强冰粒阵", 386: "局部雷阵雨", 389: "雷阵雨",
    392: "局部雷阵雪", 395: "雷阵雪",
  };
  if (t[code]) return t[code];
  const d = (en || "").toLowerCase();
  if (d.includes("thunder")) return "雷阵雨";
  if (d.includes("snow")) return "雪";
  if (d.includes("sleet") || d.includes("ice")) return "雨夹雪";
  if (d.includes("drizzle")) return "毛毛雨";
  if (d.includes("rain")) return "雨";
  if (d.includes("haze")) return "霾";
  if (d.includes("fog") || d.includes("mist")) return "雾";
  if (d.includes("clear") || d.includes("sunny")) return "晴";
  if (d.includes("cloudy") || d.includes("overcast")) return "阴";
  return null;
}

module.exports = { fetchWeather, cached, CACHE_MS };
