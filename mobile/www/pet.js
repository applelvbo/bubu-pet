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

  // 手机上没有左下角那条调试控制条
  if (window.matchMedia("(pointer: coarse)").matches) {
    document.getElementById("panel").style.display = "none";
  }

  const desk = window.petDesktop;   // Electron preload 注入；纯浏览器预览时没有
  const inApp = !!desk;

  /* ---------- 尺寸：大 / 中 / 小 ---------- */
  const SIZES = { s: 85, m: 108, l: 133 };   // 画布宽度：大中小
  let sizeKey = "m";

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

  function say(text, angry = false) {
    if (!text) return;
    clearTimeout(sayTimer);
    clearInterval(typeTimer);

    bubble.classList.toggle("angry", angry);
    bubble.innerHTML = `<span class="note">♪</span><span id="bubbleTxt"></span><span class="note">♪</span>`;
    const txt = bubble.querySelector("#bubbleTxt");
    bubble.classList.add("show");

    let i = 0;
    typeTimer = setInterval(() => {
      txt.textContent = text.slice(0, ++i);
      if (i >= text.length) clearInterval(typeTimer);
    }, 40);

    sayTimer = setTimeout(() => bubble.classList.remove("show"), 3400 + text.length * 80);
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
    clearTimeout(angryTimer);
    clearInterval(emberTimer);
    document.documentElement.style.setProperty("--aura", on ? "60, 110, 255" : "255, 92, 40");

    if (on) {
      say(nextLine("angry"), true);
      doFidget();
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

  function doFidget(cls = "fidget") {
    pet.classList.remove("fidget", "tilt-l", "tilt-r");
    void pet.offsetWidth;
    pet.classList.add(cls);
    setTimeout(() => pet.classList.remove(cls), 1400);
  }

  function scheduleFidget() {
    clearTimeout(fidgetTimer);
    fidgetTimer = setTimeout(() => {
      if (state === "idle") doFidget(pick(MOVES));
      if (Math.random() < 0.25) puff();
      scheduleFidget();
    }, 5500 + Math.random() * 6000);
  }

  /* ---------- 提醒器 ---------- */
  const REMINDERS = {
    water: {
      label: "喝水",
      every: 45 * 60 * 1000,
      lines: ["喝水时间到，去接一杯吧 🥤", "咕噜咕噜，先喝口水～", "水杯空了吧？去倒一杯"],
    },
    move: {
      label: "起身",
      every: 60 * 60 * 1000,
      lines: ["坐太久啦，站起来伸个懒腰～", "起来走两步，腰会感谢你的"],
    },
    toilet: {
      label: "上厕所",
      every: 90 * 60 * 1000,
      lines: ["该去趟洗手间啦，别憋着 🚻", "走一走，顺便去个厕所"],
    },
  };

  const activeReminders = new Set();
  const remindTimers = {};

  function armReminder(key, firstDelay) {
    const r = REMINDERS[key];
    if (!r) return;
    clearTimeout(remindTimers[key]);
    remindTimers[key] = setTimeout(() => {
      fireReminder(key);
      armReminder(key, r.every);
    }, firstDelay ?? r.every);
  }

  function fireReminder(key) {
    const r = REMINDERS[key];
    if (!r) return;
    if (state === "angry") setAngry(false);
    const line = pick(r.lines);
    if (bubble.classList.contains("show")) setTimeout(() => say(line), 5200);
    else say(line);
    doFidget("fidget");
    puff();
  }

  function setReminders(keys) {
    const next = new Set(keys.filter((k) => REMINDERS[k]));
    for (const k of activeReminders) {
      if (!next.has(k)) {
        clearTimeout(remindTimers[k]);
        delete remindTimers[k];
      }
    }
    for (const k of next) {
      if (!activeReminders.has(k)) armReminder(k, 6000);   // 先 6 秒来一次，让人看到设置生效
    }
    activeReminders.clear();
    next.forEach((k) => activeReminders.add(k));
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

  function setPos(x, y) {
    pet.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  let userMoved = false;

  pet.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const r = pet.getBoundingClientRect();
    originX = r.left;
    originY = r.top;
    pet.classList.add("dragging");
    pet.setPointerCapture(e.pointerId);
    if (inApp) desk.dragStart();
  });

  pet.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 4) moved = true;
    if (!moved) return;
    if (inApp) desk.dragMove();
    else setPos(originX + dx, originY + dy);
  });

  pet.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    pet.classList.remove("dragging");
    if (moved) {
      userMoved = true;
      if (inApp) desk.dragEnd();
      return;
    }
    onClick(e);
  });

  function onClick(e) {
    const now = Date.now();
    clickTimes = clickTimes.filter((t) => now - t < 3000);
    clickTimes.push(now);

    // 点了超过 5 下 → 生气
    if (clickTimes.length > 5) {
      clickTimes = [];
      setAngry(true);
      return;
    }
    if (state === "angry") {
      burstFlames(3);
      say(pick(LYRICS.angry) || "哼！", true);
      return;
    }

    const r = pet.getBoundingClientRect();
    const ring = document.createElement("i");
    ring.className = "ring";
    ring.style.left = e.clientX - r.left + "px";
    ring.style.top = e.clientY - r.top + "px";
    fx.appendChild(ring);
    setTimeout(() => ring.remove(), 620);

    say(nextLine("idle"));
    if (Math.random() < 0.45) doFidget(pick(MOVES));
  }

  pet.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (inApp) return;          // 桌面版右键交给托盘菜单
    setAngry(state !== "angry");
  });

  const isPhone = window.matchMedia("(max-width: 640px)").matches;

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
      y = Math.round(vh - h - 6);
    } else {
      x = Math.max(20, vw - w - 40);
      y = Math.max(20, vh - h - 24);
    }
    setPos(Math.min(x, vw - w - 4), Math.min(y, vh - h - 4));
  }

  requestAnimationFrame(() => requestAnimationFrame(layout));
  window.addEventListener("resize", layout);

  /* ---------- 桌面版桥接 ---------- */
  if (inApp) {
    let over = null;
    window.addEventListener("mousemove", (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const isOver = !!el && !!el.closest("#pet");
      if (isOver === over) return;
      over = isOver;
      desk.setIgnore(!isOver);
    });
    document.addEventListener("mouseleave", () => { over = false; desk.setIgnore(true); });
    desk.setIgnore(true);

    desk.onCommand((cmd) => {
      if (cmd === "say") say(nextLine(state === "angry" ? "angry" : "idle"), state === "angry");
      if (cmd === "fidget" && state === "idle") doFidget(pick(MOVES));
      if (cmd === "angry") setAngry(state !== "angry");
      if (cmd.startsWith("size:")) setSize(cmd.slice(5), false);
      if (cmd === "remind:test") {
        const first = [...activeReminders][0];
        if (first) fireReminder(first);
        else say("先去托盘里勾一个提醒，我再叫你～");
      }
      if (cmd.startsWith("remind:")) {
        const keys = cmd.slice(7).split(",").filter(Boolean);
        setReminders(keys);
      }
    });
    desk.onCursor?.((c) => lookAt(c.x - c.wx, c.y - c.wy));
  } else {
    // 手机上没有鼠标：手指点到哪儿眼睛看哪儿，松手 1.2 秒后回中
    let recenter = 0;
    window.addEventListener("pointermove", (e) => {
      lookAt(e.clientX, e.clientY);
      clearTimeout(recenter);
    }, { passive: true });
    window.addEventListener("pointerup", () => {
      clearTimeout(recenter);
      recenter = setTimeout(() => {
        doll.style.setProperty("--ex", "0");
        doll.style.setProperty("--ey", "0");
      }, 1200);
    }, { passive: true });
    document.querySelectorAll("#panel [data-size]").forEach((b) => {
      b.addEventListener("click", () => setSize(b.dataset.size, false));
    });
    document.getElementById("btn-angry").addEventListener("click", () => setAngry(state !== "angry"));
    document.querySelectorAll("#panel [data-remind]").forEach((b) => {
      b.addEventListener("click", () => {
        const k = b.dataset.remind;
        if (activeReminders.has(k)) activeReminders.delete(k);
        else activeReminders.add(k);
        setReminders([...activeReminders]);
      });
    });
  }

  /* ---------- 启动 ---------- */
  setSize(params.get("size") || "m", false);
  if (isPhone) {
    const pw = Math.round(Math.min(window.innerWidth, window.innerHeight) * 0.40);
    document.documentElement.style.setProperty("--pet-w", pw + "px");
    requestAnimationFrame(layout);
  }
  if (params.get("angry") === "1") setTimeout(() => setAngry(true), 300);
  if (params.get("say") === "1") setTimeout(() => say(nextLine("idle")), 400);
  else if (params.get("angry") !== "1") setTimeout(() => { if (state === "idle") say("我是卜卜，点我一下嘛～"); }, 900);

  scheduleFidget();

  window.BUBU = {
    say: (t) => say(t),
    setAngry,
    toggleAngry: () => setAngry(state !== "angry"),
    setSize: (k) => setSize(k, true),
    setReminders,
    get state() { return state; },
    get size() { return sizeKey; },
  };
})();
