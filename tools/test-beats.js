/* 节拍单测：node tools/test-beats.js */
const { nextBeat, inWindow } = require("../electron/beats");

const fmt = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const at = (dayOffset, h, m) => {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 10, 0);
  return d.getTime();
};

let fail = 0;
const eq = (label, got, want) => {
  const ok = got === want;
  if (!ok) { fail++; console.log(`  ✗ ${label}  得到 ${got}，期望 ${want}`); }
  else console.log(`  ✓ ${label} = ${got}`);
};

const keys = ["water", "move", "toilet"];
const cases = [
  { t: [0, 7, 0], want: ["08:45", "09:00", "09:30"] },
  { t: [0, 8, 10], want: ["08:45", "09:00", "09:30"] },
  { t: [0, 11, 50], want: ["14:00", "14:00", "14:00"] },
  { t: [0, 13, 0], want: ["14:00", "14:00", "14:00"] },
  { t: [0, 19, 50], want: ["08:45", "09:00", "09:30"] },
  { t: [0, 20, 45], want: ["08:45", "09:00", "09:30"] },
];

console.log("【各时刻的下一个节拍】");
for (const c of cases) {
  const now = at(...c.t);
  const got = keys.map((k) => fmt(nextBeat(k, now)).split(" ")[1]);
  const line = `${fmt(now)} → ${got.join(" / ")}`;
  const ok = got.every((g, i) => g === c.want[i]);
  if (!ok) fail++;
  console.log(`  ${ok ? "✓" : "✗"} ${line}${ok ? "" : `（期望 ${c.want.join(" / ")}）`}`);
}

console.log("\n【连排一整天（喝水 45 分钟）】");
let t = at(0, 8, 0);
const seq = [];
for (let i = 0; i < 15; i++) {
  t = nextBeat("water", t);
  seq.push(fmt(t));
}
console.log("  " + seq.join("  "));
const wantSeq = ["08:45", "09:30", "10:15", "11:00", "11:45", "14:00", "14:45",
  "15:30", "16:15", "17:00", "17:45", "18:30", "19:15", "08:45", "09:30"];
const gotSeq = seq.map((s) => s.split(" ")[1]);
const seqOk = gotSeq.every((g, i) => g === wantSeq[i]);
if (!seqOk) fail++;
console.log(`  ${seqOk ? "✓ 节拍与午休跳过都对" : "✗ 序列不对，期望 " + wantSeq.join(" ")}`);

console.log("\n【时间窗】");
for (const [h, want] of [[7, false], [8, true], [11, true], [12, false], [13, false], [14, true], [19, true], [20, false], [23, false]]) {
  const got = inWindow(at(0, h, 30));
  if (got !== want) fail++;
  console.log(`  ${got === want ? "✓" : "✗"} ${h}:30 → ${got ? "可打扰" : "静默"}`);
}

console.log(fail === 0 ? "\n全部通过" : `\n${fail} 项失败`);
process.exit(fail === 0 ? 0 : 1);
