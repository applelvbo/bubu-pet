/* ===== 卜卜桌宠 · 提醒节拍 =====
   规则与移动端 ReminderScheduler 完全一致：
     · 每天 8:00 当零点，之后按 45 / 60 / 90 分钟整点走
       （喝水 8:45、9:30、10:15…；动一动 9:00、10:00…；上厕所 9:30、11:00…）
     · 允许打扰的时段是 8:00–12:00 和 14:00–20:00
     · 12:00–14:00 午休、20:00 之后到次日 8:00 都不叫
     · 落在窗外的节拍跳过，取下一个仍在窗内的节拍；
       因为 45 / 60 / 90 都能整除 1440 分钟，跨天相位天然一致（明天第一个还是 8:45）

   抽成独立模块的好处：不依赖 Electron，可以直接 `node` 跑单测。
*/

const EVERY = { water: 45 * 60_000, move: 60 * 60_000, toilet: 90 * 60_000 };
const HOUR_FROM = 8, NOON_FROM = 12, NOON_TO = 14, HOUR_TO = 20;
const DAY_MS = 24 * 60 * 60_000;

/** 这一刻能不能打扰（8:00–12:00、14:00–20:00） */
function inWindow(t) {
  const h = new Date(t).getHours();
  return (h >= HOUR_FROM && h < NOON_FROM) || (h >= NOON_TO && h < HOUR_TO);
}

/** 当天 8:00 整（清早时还在未来，firstBeatAfter 会从它往后取） */
function dayEight(t) {
  const d = new Date(t);
  d.setHours(HOUR_FROM, 0, 0, 0);
  return d.getTime();
}

/** 从 t 往后最近的可打扰时刻：清早→今天8:00，午休→今天14:00，入夜→明天8:00 */
function nextAllowed(t) {
  if (inWindow(t)) return t;
  const h = new Date(t).getHours();
  const d = new Date(t);
  d.setMinutes(0, 0, 0);
  if (h < HOUR_FROM) d.setHours(HOUR_FROM);
  else if (h < NOON_TO) d.setHours(NOON_TO);
  else {
    d.setDate(d.getDate() + 1);
    d.setHours(HOUR_FROM);
  }
  return d.getTime();
}

/** anchor 之后（严格晚于 from）的第一个节拍点 */
function firstBeatAfter(anchor, step, from) {
  const k = from <= anchor ? 1 : Math.floor((from - anchor) / step) + 1;
  return anchor + k * step;
}

/** 下一个该响的节拍；落在午休 / 入夜的节拍跳过 */
function nextBeat(key, now = Date.now()) {
  const step = EVERY[key];
  if (!step) return now;
  let anchor = dayEight(now);
  let t = firstBeatAfter(anchor, step, now);
  for (let guard = 0; guard < 16 && !inWindow(t); guard++) {
    const w = nextAllowed(t);
    while (w - anchor >= DAY_MS) anchor += DAY_MS;
    t = firstBeatAfter(anchor, step, w - 1);
  }
  return t;
}

module.exports = { EVERY, inWindow, nextAllowed, dayEight, firstBeatAfter, nextBeat };
