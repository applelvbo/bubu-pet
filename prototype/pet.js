/* ===== 卜卜桌宠 · 行为逻辑 =====
   状态机：idle（呼吸 + 叶子轻晃 + 偶尔动一动） / angry（蓝色卜卜 + 冒火 + 抖动，6.5s 自愈）
   另外带一个轻量提醒器（喝水 / 起身 / 上厕所）。
   对外暴露 window.BUBU，Electron 的托盘和快捷键都走它。
*/

(() => {
  const pet = document.getElementById("pet");
  const doll = document.getElementById("doll");
  const bubble = document.getElementById("bubble");
  const fx = document.getElementById("fx");
  const fxb = document.getElementById("fxb");       // 身体下层：落地烟尘
  const fxc = document.getElementById("fxc");       // 应援专用层：纸飞机 + 音符

  const params = new URLSearchParams(location.search);
  if (params.get("still") === "1") document.body.classList.add("still");
  if (params.get("app") === "1") {
    document.body.classList.remove("wallpaper");
    document.body.classList.add("app");
  }

  // 待机形态三片叶子各自的摇摆支点（tools/build_idle_rig.py 生成）
  const IMETA = window.IDLE_META || {};
  for (const [key, [px, py]] of Object.entries(IMETA.pivots || {})) {
    const el = document.querySelector(`.leaf-${key.replace("leaf", "")}`);
    if (el) el.style.transformOrigin = `${px}% ${py}%`;
  }

  // 生气形态叶子支点（tools/make_assets.py 生成，跟着素材走）
  const META = window.ASSET_META || {};
  for (const stem of ["idle", "angry"]) {
    const m = META[stem];
    if (!m) continue;
    const el = document.querySelector(`.leaves-${stem}`);
    if (el) el.style.transformOrigin = `${m.leafX}% ${m.leafY}%`;
  }

  const desk = window.petDesktop;   // Electron preload 注入；纯浏览器预览时没有
  const inApp = !!desk;

  /* ---------- 尺寸：大 / 中 / 小 ---------- */
  const SIZES = { s: 85, m: 108, l: 133 };   // 画布宽度：大中小
  let sizeKey = "m";
  /* 窗口顶被菜单栏钳住之后，主进程把「多出来的拖动量」发过来，画布在窗口里继续上移，
     最多上移「气泡位 + 头顶透明带」——再往上叶子就贴住菜单栏了。 */
  let shift = 0;

  function setSize(key, notify = true) {
    if (!SIZES[key]) return;
    sizeKey = key;
    document.documentElement.style.setProperty("--pet-w", SIZES[key] + "px");
    requestAnimationFrame(layout);
    if (notify && desk) desk.resize(SIZES[key]);
    document.querySelectorAll("#panel [data-size]").forEach((b) => {
      b.classList.toggle("on", b.dataset.size === key);
    });
  }

  /* ---------- 词库 ---------- */
  const LYRICS = window.BUBU_LYRICS || { idle: ["卜卜！"], angry: ["哼！"] };
  const recent = [];

  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  function nextLine(key) {
    const pool = LYRICS[key] || [];
    if (!pool.length) return "";
    let left = pool.filter((l) => !recent.includes(l));
    if (!left.length) { recent.length = 0; left = pool; }
    const line = pick(left);
    recent.push(line);
    if (recent.length > 8) recent.shift();
    return line;
  }

  /* ---------- 气泡 ---------- */
  let sayTimer = 0;
  let typeTimer = 0;

  /* hold：强制停留毫秒数（天气要挂满 1 分钟，不能按字数算） */
  function say(text, angry = false, instant = false, hold = 0) {
    if (!text) return;
    clearTimeout(sayTimer);
    clearInterval(typeTimer);

    bubble.classList.toggle("angry", angry);
    // 天气是"信息"不是"说话"，两边不挂音符：音符像在唱歌，换成胡萝卜更像卜卜在报天气。
    // instant 目前只有天气走（18:00 播报、点托盘刷新都传 true）。
    const mark = instant ? `<span class="note carrot">🥕</span>` : `<span class="note">♪</span>`;
    bubble.innerHTML = `${mark}<span id="bubbleTxt"></span>${mark}`;
    const txt = bubble.querySelector("#bubbleTxt");
    bubble.classList.add("show");

    // 每次 say 清掉可能残留的固定高度，让气泡高度完全由 CSS 按实际行数撑开
    bubble.style.height = "";

    if (instant) {
      // 天气这种三行信息一次性贴出来，逐字打会一直跳行
      txt.textContent = text;
      // 极端长文案（长城市名 + 长天气描述 + 两条提醒）仍可能撑到四行以上，
      // 而窗口顶部空间是固定的，这时自动缩字号兜住，不让文字被窗口裁掉。
      // 先按屏幕边界收窄/横移，再按最终宽度算高度。
      requestAnimationFrame(() => { clampBubbleX(); fitBubble(); });
    } else {
      let i = 0;
      typeTimer = setInterval(() => {
        txt.textContent = text.slice(0, ++i);
        if (i >= text.length) clearInterval(typeTimer);
      }, 40);
    }

    bxKey = "";
    if (!bxWatching) requestAnimationFrame(watchBubbleX);
    sayTimer = setTimeout(() => bubble.classList.remove("show"), hold || (3400 + text.length * 80));
  }

  /* 气泡顶到窗口上沿时逐级缩字号（最低 10.2px），兜住极端长文案。
     注意不能直接拿 getBoundingClientRect().top 判断：气泡弹出时带着
     scale(.86) → 1 的过渡动画，动画没跑完 rect 是缩过的、顶边看起来还在窗口里，
     于是循环以为「放得下」提前 break，动画一结束照样被裁（实测就是这样漏的）。
     气泡底边被 transform-origin 钉住不动，所以 rect.bottom 就是布局底边，
     减 offsetHeight（布局高度，不吃 transform）才是真正的布局顶边。
     每次先清掉内联字号，让 CSS 的 12.6px 生效，否则会越缩越小。 */
  function fitBubble() {
    bubble.style.fontSize = "";
    let size = 12.6;
    for (let i = 0; i < 6; i++) {
      // 气泡在头顶时往上长、盯上沿；被顶到菜单栏后翻到脚下、往下长，盯下沿
      const below = bubble.classList.contains("below");
      const r = bubble.getBoundingClientRect();
      const fits = below
        ? r.top + bubble.offsetHeight <= window.innerHeight - 2
        : r.bottom - bubble.offsetHeight >= 2;
      if (fits) break;
      size -= 0.4;
      bubble.style.fontSize = size + "px";
    }
  }

  /* 气泡横向贴边：宠物跑到屏幕两侧时，气泡以它为中心就会顶出屏幕（被窗口裁掉一半）。
     这里把气泡在窗口里横移一段，让它整个落在「窗口 ∩ 屏幕」内；尾巴跟着回移，仍然指在
     宠物头顶上。放不下就把气泡收窄（宁可多折两行，也别出界）。 */
  function clampBubbleX() {
    if (!inApp) { bubble.style.removeProperty("--bx"); bubble.style.removeProperty("--tail"); bubble.style.removeProperty("--bw"); return; }
    if (!bubble.offsetWidth) return;

    const pr = pet.getBoundingClientRect();
    const center = pr.left + pr.width / 2;                    // 宠物中心（窗口坐标）
    const winLeft = typeof window.screenX === "number" ? window.screenX : 0;
    const winW = document.documentElement.clientWidth;
    const scr = window.screen || {};
    const dispLeft = typeof scr.availLeft === "number" ? scr.availLeft : 0;
    const dispW = scr.availWidth || winW;
    const pad = 4;
    const lo = Math.max(0, dispLeft - winLeft) + pad;          // 窗口坐标下气泡左边界
    const hi = Math.min(winW, dispLeft + dispW - winLeft) - pad;
    if (hi - lo < 40) return;

    // CSS 里给的默认上限（252 和 2.85×画布宽取小），不够就按剩余宽度收窄
    const petW = parseFloat(getComputedStyle(pet).getPropertyValue("--pet-w")) || 108;
    const defMax = Math.min(252, Math.round(petW * 2.85));
    const allow = Math.floor(hi - lo);
    const target = Math.min(defMax, allow);
    if (target < defMax) bubble.style.setProperty("--bw", target + "px");
    else bubble.style.removeProperty("--bw");

    const W = Math.min(bubble.offsetWidth, allow);
    const half = W / 2;
    let bx = 0;
    if (center - half < lo) bx = lo + half - center;
    else if (center + half > hi) bx = hi - half - center;
    bx = Math.round(bx);
    bubble.style.setProperty("--bx", bx + "px");

    // 尾巴瞄准宠物中心，但不许跑出气泡两头（太窄时夹在圆角内侧）
    const tailPos = Math.min(W - 12, Math.max(12, half - bx));
    bubble.style.setProperty("--tail", Math.round(tailPos - half) + "px");
  }

  /* 宠物被拖着走时窗口一直移动，screenX 变了要重算一次贴边；
     气泡显示期间才跑，平时零开销。 */
  let bxKey = "";
  let bxWatching = false;
  function watchBubbleX() {
    if (!bubble.classList.contains("show")) { bxWatching = false; return; }
    if (!bxWatching) bxWatching = true;
    const key = `${Math.round(window.screenX)}|${bubble.textContent.length}|${sizeKey}`;
    if (key !== bxKey) {
      bxKey = key;
      const before = bubble.style.getPropertyValue("--bw");
      clampBubbleX();
      // 收窄/放宽会改行数、改高度，得重新按窗口顶部空间缩字号，别让第一行被顶出去
      if (before !== bubble.style.getPropertyValue("--bw")) fitBubble();
    }
    requestAnimationFrame(watchBubbleX);
  }

  /* ---------- 粒子 ---------- */
  const PUFFS = ["💢", "💨", "✨"];

  function puff(x, y) {
    const el = document.createElement("span");
    el.className = "puff";
    el.textContent = pick(PUFFS);
    el.style.left = (x ?? pet.offsetWidth * (0.3 + Math.random() * 0.4)) + "px";
    el.style.top = (y ?? pet.offsetHeight * 0.3 + Math.random() * 20) + "px";
    el.style.setProperty("--dx", (Math.random() * 40 - 20).toFixed(1) + "px");
    el.style.setProperty("--rot", (Math.random() * 70 - 35).toFixed(0) + "deg");
    fx.appendChild(el);
    setTimeout(() => el.remove(), 1250);
  }

  /* ---------- 应援：点亮荧光棒 + 摇滚点头 + 纸飞机 + 音符 ---------- */
  const CHEER_MS = 3200;                    // 3.2 秒 = 6 拍（0.5 秒一拍）
  const NOTES = ["♪", "♫", "✦"];
  const ACTIONS = ["fidget", "tilt-l", "tilt-r", "tap", "cheer"];
  let sparkTimer = 0;

  function cheerLayer() {
    if (fxc.classList.contains("cool")) {
      fxc.classList.remove("cool");
      fxc.innerHTML = "";
    }
    return fxc;
  }

  /* 切到生气时整层淡出再清空，免得空中的纸飞机继续跟蓝卜卜糊成一片 */
  function clearCheerFx() {
    clearInterval(sparkTimer);
    sparkTimer = 0;
    if (!fxc.childElementCount) return;
    fxc.classList.add("cool");
    setTimeout(() => {
      if (!fxc.classList.contains("cool")) return;
      fxc.innerHTML = "";
      fxc.classList.remove("cool");
    }, 320);
  }

  function spark() {
    const el = document.createElement("i");
    el.className = "spark";
    el.textContent = pick(NOTES);
    const left = Math.random() < 0.5;
    el.style.left = (left ? 3 + Math.random() * 13 : 84 + Math.random() * 13).toFixed(0) + "%";
    el.style.top = (52 + Math.random() * 18).toFixed(0) + "%";
    el.style.setProperty("--dx", (Math.random() * 26 - 13).toFixed(0) + "px");
    el.style.setProperty("--rot", (Math.random() * 36 - 18).toFixed(0) + "deg");
    cheerLayer().appendChild(el);
    setTimeout(() => el.remove(), 1350);
  }

  const PLANE_SVG =
    '<svg viewBox="0 0 100 100" aria-hidden="true">' +
    '<path d="M89.3 51.9 L89.3 58.4 L89.0 60.8 L88.5 62.1 L87.3 63.1 L84.6 63.6 L79.5 63.0 L77.7 63.1 L61.8 61.2 L60.7 61.2 L59.1 62.2 L58.5 64.4 L59.4 73.7 L60.3 76.7 L62.4 78.3 L68.6 80.6 L69.9 81.6 L70.3 82.6 L70.4 85.3 L69.2 89.6 L68.5 91.0 L67.4 91.6 L56.8 92.2 L52.8 93.4 L47.4 95.8 L45.9 96.0 L44.8 95.5 L43.3 94.1 L41.1 90.4 L40.5 88.8 L40.6 87.2 L41.7 85.6 L46.0 81.8 L47.8 78.9 L47.6 76.4 L45.1 67.5 L44.1 65.5 L42.9 64.9 L40.1 65.7 L19.5 76.3 L17.0 76.8 L15.5 76.7 L13.2 73.0 L11.2 68.3 L10.7 63.6 L11.0 62.6 L11.6 61.6 L18.0 56.4 L33.0 45.3 L37.5 40.9 L37.1 36.1 L33.8 19.5 L32.8 12.5 L32.8 10.2 L33.8 7.5 L34.7 6.5 L36.3 5.4 L39.9 4.6 L45.9 4.0 L48.4 4.7 L50.0 6.2 L51.2 9.7 L55.5 34.6 L56.2 36.5 L57.1 37.6 L86.3 47.3 L88.4 48.6 L89.3 51.9 Z" fill="url(#planeBlue)"/>' +
    '</svg>';

  function planes(n) {
    for (let i = 0; i < n; i++) {
      const el = document.createElement("i");
      el.className = "plane";
      el.style.left = (Math.random() * 88 - 2).toFixed(1) + "%";
      el.style.animationDuration = (2.6 + Math.random() * 1.4).toFixed(2) + "s";
      el.style.animationDelay = (Math.random() * .45).toFixed(2) + "s";
      const dir = Math.random() < .5 ? 1 : -1;
      const amp = 14 + Math.random() * 20;
      el.style.setProperty("--tilt", (Math.random() * 80 - 40).toFixed(0) + "deg");
      el.style.setProperty("--sw", (1.9 + Math.random() * 1.3).toFixed(2) + "s");
      el.style.setProperty("--s0", (-amp * dir).toFixed(0) + "deg");
      el.style.setProperty("--s1", (amp * dir * .82).toFixed(0) + "deg");
      el.innerHTML = '<span class="pw">' + PLANE_SVG + '</span>';
      cheerLayer().appendChild(el);
      setTimeout(() => el.remove(), 4200);
    }
  }

  function showCheer() {
    if (state === "angry") return;
    play("cheer", CHEER_MS);
    clearInterval(sparkTimer);
    planes(5);
    let n = 0;
    spark();
    sparkTimer = setInterval(() => {
      spark();
      if (n % 2 === 0) planes(3);
      if (++n >= 5) clearInterval(sparkTimer);
    }, 520);
  }

  function isCheering() { return pet.classList.contains("cheer"); }

  /* 一次性动作：跑完自动摘 class，避免和下一个动作打架 */
  let actionTimer = 0;
  function play(cls, ms) {
    ACTIONS.forEach((c) => pet.classList.remove(c));
    void pet.offsetWidth;                     // 强制回流，同一动作连跑两次也能重播
    pet.classList.add(cls);
    clearTimeout(actionTimer);
    actionTimer = setTimeout(() => pet.classList.remove(cls), ms);
  }

  const FLAME_PATH = "M8 21c4.4 0 6.6-3 6.6-6.2 0-4.1-3.2-5.4-4.3-9.3-1 3-1.7 4.1-3.1 5.1.5-3-.6-6.2-2.2-8.3.4 4.2-3.3 6.3-3.3 11.4C1.7 18 3.9 21 8 21z";
  let flameTimer = 0;

  function flame() {
    const el = document.createElement("div");
    el.className = "flame";
    const w = 20 + Math.random() * 14;
    el.style.width = w + "px";
    el.style.height = w * 1.35 + "px";
    el.style.left = pet.offsetWidth * (0.1 + Math.random() * 0.8) + "px";
    el.style.top = pet.offsetHeight * (0.56 + Math.random() * 0.26) + "px";
    el.style.setProperty("--dx", (Math.random() * 30 - 15).toFixed(1) + "px");
    el.style.setProperty("--dy", (-95 - Math.random() * 70).toFixed(0) + "px");
    el.style.setProperty("--rot", (Math.random() * 30 - 15).toFixed(0) + "deg");
    el.innerHTML = `<svg viewBox="0 0 16 22" class="flicker"><path d="${FLAME_PATH}" fill="url(#flameWarm)"/></svg>`;
    fx.appendChild(el);
    setTimeout(() => el.remove(), 1150);
  }

  function burstFlames(n = 6) {
    for (let i = 0; i < n; i++) setTimeout(() => flame(), i * 70);
  }

  /* ---------- 状态切换 ---------- */
  let state = "idle";
  let angryTimer = 0;
  let fidgetTimer = 0;
  let emberTimer = 0;

  function setAngry(on) {
    if (on === (state === "angry")) return;
    state = on ? "angry" : "idle";
    doll.classList.toggle("angry", on);
    ACTIONS.forEach((c) => pet.classList.remove(c));
    clearTimeout(angryTimer);
    clearInterval(emberTimer);
    document.documentElement.style.setProperty("--aura", on ? "60, 110, 255" : "255, 92, 40");

    if (on) {
      clearCheerFx();                         // 先收应援：纸飞机/音符/荧光棒让路
      say(nextLine("angry"), true);
      burstFlames(7);
      emberTimer = setInterval(() => {
        flame();
        if (Math.random() < 0.3) puff();
      }, 160);
      angryTimer = setTimeout(() => setAngry(false), 6800);
    } else {
      bubble.classList.remove("show");
      say("呼……消气了");
    }
  }

  /* ---------- 小动作 ---------- */
  const MOVES = ["fidget", "tilt-l", "tilt-r"];

  function doFidget(cls = "fidget") { play(cls, 1300); }

  function scheduleFidget() {
    clearTimeout(fidgetTimer);
    fidgetTimer = setTimeout(() => {
      if (state === "idle" && !isCheering() && Date.now() - lastTapAt > 1200) doFidget(pick(MOVES));
      if (Math.random() < 0.25) puff();
      scheduleFidget();
    }, 6000 + Math.random() * 5000);
  }

  /* 眨眼：三成概率连眨两下，比固定节奏自然 */
  (function blink() {
    setTimeout(() => {
      if (state !== "angry") {
        pet.classList.add("blink");
        setTimeout(() => pet.classList.remove("blink"), 110);
        if (Math.random() < 0.3) {
          setTimeout(() => {
            pet.classList.add("blink");
            setTimeout(() => pet.classList.remove("blink"), 100);
          }, 260);
        }
      }
      blink();
    }, 3200 + Math.random() * 3600);
  })();

  /* ---------- 提醒器 ----------
     只负责"响了之后怎么办"（说话 + 声音 + 动作），什么时候响由主进程的
     beats.js 节拍统一决定，通过 remind:fire:<key> 推过来。
     这里绝对不能再自己 setTimeout 排期 —— 曾经每条提醒在渲染进程里也排了一份，
     于是新装包首启时 setReminders 给三条各挂 6 秒首响，三条同时炸出来；
     同时又和主进程节拍叠成两套调度，时间对不上。 */
  const REMINDERS = {
    water: {
      label: "喝水",
      lines: ["喝水时间到，去接一杯吧 🥤", "咕噜咕噜，先喝口水～", "水杯空了吧？去倒一杯"],
    },
    move: {
      label: "起身",
      lines: ["坐太久啦，站起来伸个懒腰～", "起来走两步，腰会感谢你的"],
    },
    toilet: {
      label: "上厕所",
      lines: ["该去趟洗手间啦，别憋着 🚻", "走一走，顺便去个厕所"],
    },
  };

  const activeReminders = new Set();
  let soundOn = true;      // 提醒声音开关（托盘里可关），默认开

  /* 三条提醒各有自己的提示音（与移动端同一套音频：三段滴滴声 + 一句人声） */
  function playRemindSound(key) {
    if (!soundOn) return;
    try {
      const a = new Audio(`../assets/sounds/remind_${key}.mp3`);
      a.volume = 0.75;
      a.play().catch(() => { /* 没音频设备 / 被系统拦了就算了，气泡还在 */ });
    } catch { /* 忽略 */ }
  }

  function fireReminder(key) {
    const r = REMINDERS[key];
    if (!r) return;
    if (state === "angry") setAngry(false);
    playRemindSound(key);
    const line = pick(r.lines);
    if (bubble.classList.contains("show")) setTimeout(() => say(line), 5200);
    else say(line);
    doFidget("fidget");
    puff();
  }

  /* 只更新"哪几条开着"给面板高亮用，排期在主进程 */
  function setReminders(keys) {
    activeReminders.clear();
    keys.filter((k) => REMINDERS[k]).forEach((k) => activeReminders.add(k));
    document.querySelectorAll("#panel [data-remind]").forEach((b) => {
      b.classList.toggle("on", activeReminders.has(b.dataset.remind));
    });
  }

  /* ---------- 眼神跟随 ----------
     (px, py) 是鼠标在页面里的坐标；离得越远瞳孔偏得越多，靠近就回中。 */
  function lookAt(px, py) {
    const r = pet.getBoundingClientRect();
    if (!r.width) return;
    const cx = r.left + r.width * 0.5;
    const cy = r.top + r.height * 0.72;
    const dx = px - cx;
    const dy = py - cy;
    const d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / 240);
    doll.style.setProperty("--ex", ((dx / d) * k).toFixed(3));
    doll.style.setProperty("--ey", ((dy / d) * k).toFixed(3));
  }

  /* ---------- 拖动 / 点击 ---------- */
  let dragging = false;
  let moved = false;
  let startX = 0, startY = 0, originX = 0, originY = 0;
  let clickTimes = [];
  let lastTapAt = 0;
  let pressTimer = 0, longPressed = false;

  let petScale = { sx: 1, sy: 1 };   // 物理挤压比例，与 translate 合并到同一 transform
  function setPos(x, y) {
    pet.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${petScale.sx.toFixed(4)}, ${petScale.sy.toFixed(4)})`;
  }
  function setPetScale(sx, sy) {
    petScale = { sx, sy };
    layout();   // 重新用 layout 的位置 + 新 scale 重画 transform
  }

  let userMoved = false;
  let recapture = 0;          // 拖动中重新抓指针的次数（防死循环）

  pet.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    recapture = 0;
    longPressed = false;
    startX = e.clientX;
    startY = e.clientY;
    const r = pet.getBoundingClientRect();
    originX = r.left;
    originY = r.top;
    pet.classList.add("dragging");
    pet.setPointerCapture(e.pointerId);
    // 顺手把抓起来那一刻的屏幕坐标带过去：主进程不必再隔一次 IPC 去问光标在哪
    if (inApp) desk.dragStart({ x: e.screenX, y: e.screenY });
    // 长按 0.8 秒 → 打开状态栏那份列表（PC 上不再有单独一页设置界面）
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      if (dragging && !moved) {
        longPressed = true;
        if (inApp) {
          // 先把拖动收尾：设置窗会抢焦点，pointerup 可能收不到，
          // 不收尾的话 dragging 会卡在 true，之后鼠标一动卜卜就跟着跑
          dragging = false;
          pet.classList.remove("dragging");
          desk.dragEnd();
          desk.openMenu();
        }
      }
    }, 800);
  });

  pet.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    /* 兜底：松手那一下偶尔会丢（窗口正跟着光标跑的时候，系统可能把 up 判给了桌面），
       up 一丢 dragging 就永远是 true，之后鼠标一动卜卜就跟着跑 —— 能一路跑到屏幕外面去。
       现代浏览器每次 move 都带 buttons 位掩码，这里看到「没按键了却还在动」就直接收尾。 */
    if (e.buttons === 0) { finishDrag(); return; }
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 4) { moved = true; clearTimeout(pressTimer); }
    if (!moved) return;
    if (inApp) desk.dragMove({ x: e.screenX, y: e.screenY });
    else setPos(originX + dx, originY + dy);
  });

  pet.addEventListener("pointercancel", () => clearTimeout(pressTimer));

  /* 收尾统一走这里：正常松手、拖到窗口外松手、窗口失焦、指针捕获丢失都调它。
     Windows 上窗口跟着光标跑的时候，浏览器可能先把鼠标判成「离开文档」→ 主进程开了
     点击穿透，pointerup 就永远收不到了，宠物会卡在半空中不上不下。 */
  function finishDrag() {
    if (!dragging) return false;
    const wasMoved = moved;
    dragging = false;
    moved = false;
    clearTimeout(pressTimer);
    pet.classList.remove("dragging");
    if (inApp) desk.dragEnd();     // 桌面版窗口位置由主进程管，渲染层不用记 userMoved
    else if (wasMoved) userMoved = true;
    return wasMoved;
  }

  pet.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    const wasMoved = moved;
    const wasLong = longPressed;
    finishDrag();
    if (wasMoved || wasLong) return;
    onClick(e);
  });

  // 兜底三件套：指针在别的元素上松开、捕获丢了、窗口被抢焦点
  document.addEventListener("pointerup", () => { if (dragging) finishDrag(); });
  // 同上：捕获丢了以后 move 可能只到 document，一并兜住（顺便继续喂拖动）
  document.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (e.buttons === 0) { finishDrag(); return; }
    if (moved && inApp) desk.dragMove();
  });
  /* 捕获丢了 ≠ 松手。Windows 上窗口跟着光标移动会触发 WM_CAPTURECHANGED，Chromium
     顺手就把指针捕获放掉，这里以前当「松手」收尾 —— 于是拖到一半卜卜忽然掉下去
     （高度一变低、能抓的范围也跟着往下挪），用户看到的就是「拖着拖着它自己沉下去了」。
     现在捕获丢了就重新抓回来，真松手交给 pointerup / buttons=0 判。 */
  pet.addEventListener("lostpointercapture", (e) => {
    if (!dragging) return;
    if (recapture < 6) {
      recapture++;
      try { pet.setPointerCapture(e.pointerId); return; } catch { /* 抓不回来就靠窗口级监听 */ }
    }
  });
  window.addEventListener("blur", () => { if (dragging) finishDrag(); });

  function onClick(e) {
    const now = Date.now();
    lastTapAt = now;
    clickTimes = clickTimes.filter((t) => now - t < 4000);
    clickTimes.push(now);

    // 4 秒内第 5 下 → 生气
    if (clickTimes.length > 4 && state !== "angry") {
      clickTimes = [];
      if (inApp) desk.track("pet_angry", { source: "combo" });
      setAngry(true);
      return;
    }
    if (inApp) desk.track("pet_click", { combo: clickTimes.length, angry: state === "angry" });

    const r = pet.getBoundingClientRect();
    const ring = document.createElement("i");
    ring.className = "ring";
    ring.style.left = e.clientX - r.left + "px";
    ring.style.top = e.clientY - r.top + "px";
    fx.appendChild(ring);
    setTimeout(() => ring.remove(), 620);

    if (state === "angry") {
      burstFlames(3);
      say(pick(LYRICS.angry) || "哼！", true);
      return;
    }

    // 点一下 = 念歌词 + 点亮荧光棒跟着节拍摇头
    showCheer();
    say(nextLine("idle"));
  }

  pet.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (inApp) return;          // 桌面版右键交给托盘菜单
    setAngry(state !== "angry");
  });

  /* ---------- 布局 ---------- */
  function layout() {
    const w = pet.offsetWidth || 215;
    const h = pet.offsetHeight || 301;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let x, y;
    if (userMoved) {
      const r = pet.getBoundingClientRect();
      x = r.left;
      y = r.top;
    } else if (inApp) {
      x = Math.round((vw - w) / 2);
      /* 平时贴窗口底，上方 124px 留给气泡。被拖到菜单栏时 shift > 0：
         画布在窗口里继续往上顶，顶到「叶子贴住菜单栏」为止（不吸附、不换布局）。 */
      const base = Math.round(vh - h - 6);
      y = base - Math.min(shift, base + Math.round((h * 89) / 420));
    } else {
      // 浏览器预览：窄窗（≈真实窗口 264 宽）按 App 那套居中贴底摆，
      // 否则气泡以宠物为中心却偏到右边，会顶出窗口右缘（截图时看着像被裁）
      const narrow = vw <= 400;
      x = narrow ? Math.round((vw - w) / 2) : Math.max(20, vw - w - 40);
      y = Math.max(20, vh - h - (narrow ? 6 : 24));
    }
    setPos(Math.min(x, vw - w - 4), Math.min(y, vh - h - 4));
    if (bubble.classList.contains("show")) { bxKey = ""; clampBubbleX(); }
  }

  requestAnimationFrame(() => requestAnimationFrame(layout));
  window.addEventListener("resize", layout);

  /* 调试：?dbg=1 时逐帧把「宠物在屏幕上的 y」打到控制台（主进程转出来读），
     用来确认拖动时有没有跳变。平时不加载。 */
  if (params.get("dbg")) {
    (function loop() {
      const r = pet.getBoundingClientRect();
      console.log(`DBG ${Math.round(performance.now())} ${Math.round(window.screenY + r.top)} ${shift}`);
      requestAnimationFrame(loop);
    })();
  }

  /* 主进程算好的窗口内位移；顺带决定气泡在头顶还是脚下。
     阈值带滞回：往上顶到 44px 翻到脚下，收回到 12px 以内翻回头顶，免得在边界上抖。 */
  function setShift(px) {
    const h = pet.offsetHeight || 301;
    const vh = document.documentElement.clientHeight;
    const cap = Math.round(vh - h - 6) + Math.round((h * 89) / 420);
    const v = Math.max(0, Math.min(Math.round(px), Math.max(0, cap)));
    if (v === shift) return;
    shift = v;
    const below = bubble.classList.contains("below") ? v > 12 : v > 44;
    bubble.classList.toggle("below", below);
    layout();
  }

  /* ---------- 桌面版桥接 ---------- */
  if (inApp) {
    let over = null;
    window.addEventListener("mousemove", (e) => {
      // 拖动中一律不开穿透：窗口跟着光标跑的时候会有一两帧「光标在窗外」，
      // 这时开穿透等于把 pointerup 扔掉，宠物就卡在半空了
      if (dragging) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const isOver = !!el && !!el.closest("#pet");
      if (isOver === over) return;
      over = isOver;
      desk.setIgnore(!isOver);
    });
    document.addEventListener("mouseleave", () => {
      if (dragging) return;
      over = false;
      desk.setIgnore(true);
    });
    desk.setIgnore(true);

    desk.onCommand((cmd) => {
      if (cmd === "say") say(nextLine(state === "angry" ? "angry" : "idle"), state === "angry");
      if (cmd === "fidget" && state === "idle") doFidget(pick(MOVES));
      if (cmd === "cheer") showCheer();
      if (cmd === "angry") setAngry(state !== "angry");
      if (cmd.startsWith("size:")) setSize(cmd.slice(5), false);
      if (cmd.startsWith("shift:")) setShift(Number(cmd.slice(6)) || 0);
      // 天气：主进程拼好三行文本发过来，一次性贴出来（不打字机），挂 1 分钟
      if (cmd.startsWith("weather:")) say(cmd.slice(8), false, true, 60000);
      // 物理回调：落地（撒烟尘/眨眼/砸得狠颤一下）+ 贴边（眼神往中间瞟）
      if (cmd.startsWith("land:")) land(parseFloat(cmd.slice(5)) || 0);
      if (cmd.startsWith("stick:")) stick(parseInt(cmd.slice(6), 10) || 0);
      if (cmd === "remind:test") {
        const first = [...activeReminders][0];
        if (first) fireReminder(first);
        else say("先去托盘里勾一个提醒，我再叫你～");
      } else if (cmd.startsWith("remind:fire:")) {
        fireReminder(cmd.slice("remind:fire:".length));
      } else if (cmd.startsWith("remind:")) {
        const keys = cmd.slice(7).split(",").filter(Boolean);
        setReminders(keys);
      }
    });
    desk.onState?.((s) => {
      soundOn = s.soundOn !== false;
    });
    desk.onPhysics?.((p) => {
      // 空中拉长 / 落地压扁：主进程算的 squash&stretch 比例并进 #pet 的 transform
      setPetScale(p.sx, p.sy);
    });
    desk.onCursor?.((c) => {
      lookAt(c.x - c.wx, c.y - c.wy);
      // 吸边眼神：窗口贴屏幕左右边缘时，眼神往屋里瞟
      if (Math.abs(c.wx) < 8) { pet.classList.add("hug-l"); pet.classList.remove("hug-r"); }
      else if (c.wx + c.width > c.screenW - 8) { pet.classList.add("hug-r"); pet.classList.remove("hug-l"); }
      else { pet.classList.remove("hug-l", "hug-r"); }
    });
  } else {
    window.addEventListener("mousemove", (e) => lookAt(e.clientX, e.clientY));
    document.querySelectorAll("#panel [data-size]").forEach((b) => {
      b.addEventListener("click", () => setSize(b.dataset.size, false));
    });
    document.getElementById("btn-say")?.addEventListener("click", () => say(nextLine("idle")));
    document.getElementById("btn-cheer")?.addEventListener("click", showCheer);
  }

  /* ---------- 启动 ---------- */
  setSize(params.get("size") || "m", false);
  // 预览用：?shift=150 直接摆成「被顶到菜单栏」的样子（气泡在脚下）
  if (params.get("shift")) setShift(Number(params.get("shift")) || 0);
  if (params.get("angry") === "1") setTimeout(() => setAngry(true), 300);
  if (params.get("say") === "1") setTimeout(() => say(nextLine("idle")), 400);
  // 预览用：?weather=1 直接贴一段天气气泡（没主进程时也能看排版）
  // 想看极端情况用 ?wx=... 传自定义文本（长城市名 + 多条提醒）
  if (params.get("weather") === "1") {
    const demo = params.get("wx")
      || "郑州 小毛毛雨 13℃\n6~15℃ · 体感 11℃\n带伞 · 穿毛衣+外套";
    setTimeout(() => say(demo, false, true, 60000), 400);
  } else if (params.get("angry") !== "1" && params.get("say") !== "1") {
    setTimeout(() => { if (state === "idle") say("我是卜卜，点我一下嘛～"); }, 900);
  }

  // 预览用：?cheer=1 直接放一段应援（两根荧光棒 + 纸飞机）
  if (params.get("cheer") === "1") setTimeout(showCheer, 600);

  scheduleFidget();

  function dust() {
    const el = document.createElement("i");
    el.className = "dust";
    fxb.appendChild(el);
    setTimeout(() => el.remove(), 900);
  }

  /* 落地表演：撒烟尘、眨眼，砸得狠再整个颤一下（主进程算好力度传进来） */
  function land(power) {
    const p = Number(power) || 0;
    dust();
    if (p > .5) setTimeout(dust, 80);
    pet.classList.remove("blink"); void pet.offsetWidth; pet.classList.add("blink");
    setTimeout(() => pet.classList.remove("blink"), p > .5 ? 150 : 110);
    if (p > .55) play("tap", 420);
  }

  /* 贴边：眼神往屏幕中间瞟 */
  function stick(side) {
    pet.classList.toggle("hug-l", side < 0);
    pet.classList.toggle("hug-r", side > 0);
  }

  window.BUBU = {
    say: (t) => say(t),
    cheer: showCheer,
    setAngry,
    toggleAngry: () => setAngry(state !== "angry"),
    setSize: (k) => setSize(k, true),
    setReminders,
    land,
    stick,
    get state() { return state; },
    get size() { return sizeKey; },
  };
})();
