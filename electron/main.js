/* ===== 卜卜桌宠 · Electron 主进程 =====
   窗口：无边框 / 全透明 / 置顶 / 不占任务栏 / 拖拽即移动窗口 / 空白处点击穿透
   托盘：说句话、动一动、惹它生气、尺寸（小中大）、定时提醒、开机自启、退出
*/

const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, session, shell,
  globalShortcut, nativeImage, Notification, powerMonitor,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const weather = require("./weather");
const beats = require("./beats");
const cache = require("./cache");
const update = require("./update");
const install = require("./install");
const installWin = require("./install-win");
const ta = require("./analytics");

const appVersion = () => { try { return app.getVersion(); } catch { return "0.0.0"; } };

const SIZES = { s: 85, m: 108, l: 133 };   // 画布宽度，与 prototype/pet.js 的 SIZES 保持一致
const REMINDERS = {
  water: "喝水 · 8:00 起每 45 分钟",
  move: "起身动动 · 8:00 起每 60 分钟",
  toilet: "上厕所 · 8:00 起每 90 分钟",
};
/* 提醒节拍：每天 8:00 当零点，之后按 45 / 60 / 90 分钟整点走。
   与移动端 ReminderScheduler 同一套规则 —— 不管什么时候开开关、重开几次应用，
   响的时刻都固定在同一批时间点上，不会越拖越偏。 */
const EVERY = { water: 45 * 60_000, move: 60 * 60_000, toilet: 90 * 60_000 };

const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const SMOKE = !!process.env.PET_SMOKE;

let win = null;
let settingsWin = null;
let tray = null;
let lastWeather = null;   // 最近一次拿到的天气，设置页直接复用，不重复请求
let dragOffset = null;        // 抓取点相对窗口左上角的偏移（拖动开始时算一次）
let cursorTimer = null;
let remindTimer = null;
let ignoring = null;
let quitting = false;
let errorsLogged = 0;   // 统计里 error_log 每个会话最多 20 条，别让同一个异常刷满

/* ---------- 出错日志 ----------
   主进程里任何一个未捕获异常，Electron 都会弹「A JavaScript error occurred in the
   main process」那个灰框，还会打断使用。坐标类异常（NaN/undefined）最常见，
   所以这里统一拦在入口，写一份日志到用户目录，不再弹框。 */
function logError(msg) {
  try {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    fs.appendFileSync(path.join(app.getPath("userData"), "error.log"), line);
  } catch { /* 日志写不进去不影响运行 */ }
  if (errorsLogged < 20) {
    errorsLogged++;
    ta.track("error_log", { message: String(msg).split("\n")[0].slice(0, 300) });
  }
  if (process.env.PET_TRACE) console.log("ERR " + msg);
}

/* ---------- 更新日志 ----------
   打包后的 Windows 版没有控制台，自动更新在用户机器上翻车时我们什么都看不到
   （0.3.24 → 0.3.25 就是「提示装好了、人没回来、还是老版本」，全靠猜）。
   下载、校验、起安装器、下次启动核版本，每一步都写进 userData/update.log，
   出问题让用户把这个文件发过来就有据可查。攒过 64KB 就重开一份，不让它无限长。 */
function logUpdate(line) {
  try {
    const p = path.join(app.getPath("userData"), "update.log");
    try { if (fs.statSync(p).size > 64 * 1024) fs.unlinkSync(p); } catch { /* 没这个文件 */ }
    fs.appendFileSync(p, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* 写不进去不影响更新本身 */ }
}

/* 上次点了「下载并安装」后主进程是直接退出的，新版到底装上没有，只有这次启动才知道。
   这里核一次版本号写进日志 —— 以后不用再靠肉眼判断「桌面是不是上个版本」。 */
function checkPendingUpdate() {
  const want = readState().pendingUpdate;
  if (!want) return;
  const now = appVersion();
  logUpdate(want === now
    ? `更新成功：${want}（${process.execPath}）`
    : `更新没生效：期望 ${want}，实际 ${now}（${process.execPath}）`);
  writeState({ pendingUpdate: "" });
}

/* ---------- 位置诊断 ----------
   拖动/落地这类几何问题只有在真机上才复现得出来，靠猜改不出正确答案。
   这里把「窗口在哪、屏幕可用区多大、缩放多少、内部位移多少」连同 drag.log 一起
   写到桌面 bubu-diag.txt 顺手用记事本打开 —— 截图就能发过来，不用一层层找目录。 */
function showDiag() {
  try {
    const d = screen.getPrimaryDisplay();
    const [w, h] = win && !win.isDestroyed() ? win.getSize() : [0, 0];
    const [wx, wy] = win && !win.isDestroyed() ? win.getPosition() : [0, 0];
    const st = readState();
    const lines = [
      `我的卜卜 ${appVersion()}   ${process.platform} ${process.arch}`,
      `electron ${process.versions.electron}   chrome ${process.versions.chrome}`,
      "",
      `显示器     ${d.size.width}x${d.size.height}   scale=${d.scaleFactor}`,
      `workArea   ${d.workArea.x},${d.workArea.y}  ${d.workArea.width}x${d.workArea.height}`,
      `窗口       ${wx},${wy}   ${w}x${h}`,
      `尺寸档     ${sizeKeyNow}（画布宽 ${SIZES[sizeKeyNow]}）  BUBBLE_ROOM=${BUBBLE_ROOM}`,
      `内部位移   shift=${viewShift}  maxShift=${maxShift()}  FLOOR_MARGIN=${PHYS.FLOOR_MARGIN}`,
      `落地位     y 应为 ${d.workArea.y + d.workArea.height - h - PHYS.FLOOR_MARGIN}`,
      `存档位置   ${st.x},${st.y}   size=${st.size}`,
      "",
      "---- drag.log（最近 40 行）----",
    ];
    try {
      const p = path.join(app.getPath("userData"), "drag.log");
      const tail = fs.readFileSync(p, "utf8").trim().split("\n").slice(-40);
      lines.push(...tail);
    } catch { lines.push("(还没有 drag.log)"); }
    const out = path.join(app.getPath("desktop"), "bubu-diag.txt");
    fs.writeFileSync(out, "\uFEFF" + lines.join("\r\n"), "utf8");
    shell.openPath(out);
  } catch (e) {
    console.warn("[diag] 写不出来", e && e.message);
  }
}

/* 拖动诊断：每次抓起/松手各记一行（窗口位置、窗口尺寸、workArea、shift、缩放比）。
   Windows 上「越拖越矮 / 掉到屏幕下面」这类问题光看代码猜不出来，有这几行就能对账：
   窗口尺寸有没有变、workArea 是多少、松手时到底停在哪。只在真拖的时候写。 */
function logDrag(tag) {
  if (!win || win.isDestroyed()) return;
  try {
    const p = path.join(app.getPath("userData"), "drag.log");
    try { if (fs.statSync(p).size > 32 * 1024) fs.unlinkSync(p); } catch { /* 还没这个文件 */ }
    const d = screen.getPrimaryDisplay();
    const [w, h] = win.getSize();
    const [wx, wy] = win.getPosition();
    fs.appendFileSync(p,
      `[${new Date().toISOString()}] ${tag} win=${wx},${wy} size=${w}x${h} `
      + `wa=${d.workArea.x},${d.workArea.y},${d.workArea.width}x${d.workArea.height} `
      + `scale=${d.scaleFactor} shift=${viewShift} size=${sizeKeyNow}\n`);
  } catch { /* 日志写不进去不影响拖动 */ }
}

/* 兜底：还有没拦住的主进程异常时只记日志，不弹那个灰框打断使用 */
process.on("uncaughtException", (err) => {
  logError("uncaughtException: " + ((err && err.stack) || err));
});
process.on("unhandledRejection", (err) => {
  logError("unhandledRejection: " + ((err && err.stack) || err));
});

/* 窗口定位统一入口：Math.round(NaN)/Math.round(undefined) 会得到 NaN，
   直接塞给 setPosition 就是「conversion failure from」，主进程当场抛异常。
   这里挡一道，非法值只记日志不调用。 */
function safePos(x, y, animate = false) {
  if (!win || win.isDestroyed()) return;
  const nx = Math.round(x), ny = Math.round(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
    logError(`setPosition 非法坐标 x=${x} y=${y} | shift=${viewShift} | ${new Error().stack.split("\n")[2] || ""}`);
    return;
  }
  win.setPosition(nx, ny, animate);
}

/* ---------- 物理引擎状态（对应移动端 PetService.DragHost）----------
   窗口位置由主进程驱动：拖动时采样速度，松手后逐帧积分重力/反弹/贴边。
   坐标用浮点 px/py 累积，lp.x/lp.y 是窗口左上角绝对像素。 */
const PHYS = {
  G: 9400,             // 重力加速度 px/s²
  MAX_V: 9000,         // 速度上限
  REST: 0.34,          // 地面弹性
  WALL_REST: 0.42,     // 撞左右墙弹性
  CEIL_REST: 0.26,     // 撞顶弹性（闷）
  STOP_VX: 60,         // 静止判据
  AIR: 0.55,           // 横向空气阻力系数
  FRICTION: 7,         // 地面摩擦系数
  SNAP: 26,            // 贴边吸附像素
  /* 底部偏移：负值=落地时窗口底探到 Dock 上沿下方，让身体更贴近 Dock（约半个缨子高度）。
     mac 的 Dock 是半透明的，脚探进去一点更好看；Windows 的任务栏是不透明的，
     workArea 报的底边和任务栏实际顶边还会差几像素（实测 125% 缩放下差了 28 个
     物理像素），照搬 -15 的结果就是「脚被任务栏吃掉、看着掉到屏幕下面去了」。
     所以 win 上反过来往上抬 10px，脚稳稳露在任务栏上面。*/
  FLOOR_MARGIN: isWin ? 10 : -15,
};
let phys = null;         // 运行中的物理体
let physTimer = null;    // 逐帧循环句柄
let lastDragPoint = null; // 拖动采样：{x,y,t}
let dragVel = null;       // 拖动采样速度：{vx,vy}
let viewShift = 0;        // 宠物在窗口里被顶上去多少 px（顶到菜单栏时 > 0）
/* 当前尺寸档（s/m/l）。bounds() 每帧都要用它算左右留白，以前是每帧 readState() 读一次
   pet-state.json —— 物理循环 60fps、拖动时每个 pointermove 都要走一次同步读盘，
   Windows 上还叠了 Defender 扫描，拖动一卡一卡的「跳动」有一半是这么来的。 */
let sizeKeyNow = "m";

/* ---------- 窗口尺寸换算：宠物画布 300×420 ----------
   高度 = 画布高 + BUBBLE_ROOM（一块气泡空间，平时在上方；贴到天花板时翻到下方）。

   顶部空间是气泡的硬上限，量出来的数（m 档，12.6px / 行高 19.53）：
     气泡底边固定，每多一行就往上顶 19.5px；
     3 行 = 76.5px，正好把这 72px 用完（实测 top = -1.3，已被窗口裁到顶）。
   所以旧的 72 只够 3 行，第 4 行必定被裁——这也是「超过三四行就显示不全」的根因，
   靠缩字号只是把 3 行的余量挤出来，字越小越难看且总有到头的时候。
   现在留 124 = 5 行（76.5 + 19.5×2 + 尾巴 6 + 余量），常规 3 行气泡上方还有一整行呼吸空间，
   极端长文案（长城市名 + 长天气描述 + 两条提醒）折到 5 行也不再被裁。
   窗口往上多出来的部分是透明的，鼠标不在宠物身上时本来就穿透（见 pet:ignore），不影响点桌面。 */
const BUBBLE_ROOM = 124;
function windowSize(petW) {
  return { width: 264, height: Math.round((petW * 420) / 300) + BUBBLE_ROOM };
}

/* ---------- 物理边界：以主屏 workArea 为准（已扣除菜单栏/Dock）----------
   macOS 上 workArea 底部就是 Dock 上沿，顶部是菜单栏下沿(y=30)。
   窗口已改小到≈宠物本体大小，所以窗口四边基本就是宠物本体四边，
   只需再补偿「宠物画布内部」的透明留白（素材 bbox 从画布 ~10% 处开始）。 */
/* Windows 的屏幕顶边 10px 是「贴靠热区」：窗口顶一碰到 y=0，DWM 就把窗口
   垂直拉满整屏（实测 264x243 被改成 268x816），宠物画布布局全乱 ——
   这就是「往上拖七八次就没高度了」的真凶。窗口顶永远不进那条热区。 */
const TOP_GUARD = isWin ? 10 : 0;

function bounds(useSize) {
  /* 用「窗口所在那块屏」的工作区，而不是主屏。
     多显示器时主屏和当前屏分辨率/任务栏位置常常不一样，按主屏算出来的
     maxY 会把窗口夹到另一块屏的坐标上 —— 用户看到的就是「掉到屏幕外面」。 */
  const [gx, gy] = win && !win.isDestroyed() ? win.getPosition() : [0, 0];
  const [gw, gh] = win && !win.isDestroyed() ? win.getSize() : [264, 300];
  const disp = win && !win.isDestroyed()
    ? screen.getDisplayNearestPoint({ x: gx + Math.round(gw / 2), y: gy + Math.round(gh / 2) })
    : screen.getPrimaryDisplay();
  const wa = disp.workArea;
  // 尺寸可以覆盖：换尺寸的那一刻窗口还是旧尺寸，直接读 getSize() 会算错边界
  const w = useSize ? useSize.width : gw;
  const h = useSize ? useSize.height : gh;
  const petW = SIZES[sizeKeyNow] || SIZES.m;        // 当前宠物画布宽
  const sidePad = Math.round((w - petW) / 2) + Math.round(petW * 0.107);  // 窗口左右留白 + 画布内透明边(32/300)
  /* 天花板 = 菜单栏下沿。窗口顶不能再往上探了：macOS 会把窗口钳在 workArea.y，
     y 设成负数只会被系统默默推回来。
     顶部就是硬边界，不做吸附、也不换布局：拖到哪停哪。 */
  return {
    x: wa.x - sidePad,                             // 左墙：窗口可越界，让宠物本体左缘贴屏幕左
    y: wa.y + TOP_GUARD,                           // 天花板：Windows 上再留 10px 躲开贴靠热区
    maxX: wa.x + wa.width - w + sidePad,           // 右墙：宠物本体右缘贴屏幕右
    maxY: wa.y + wa.height - h,                    // 地面 = Dock 上沿（再留 FLOOR_MARGIN）
    snap: PHYS.SNAP,
  };
}

/* 顶部不做吸附：之前这里是「窗口贴到菜单栏就换布局（画布上移 89px + 气泡翻下）」，
   拖到顶会被磁吸过去，最后几像素还会整只往上一跳，手感像被吸住。
   现在一并拆掉 —— 窗口顶只是硬钳制在菜单栏下沿，松手在哪就停在哪。 */

/* ---------- 几何自检：窗口尺寸/位置被谁改了都要拉回来 ----------
   「拖着拖着卜卜自己变矮、能点的范围越来越小、最后掉到屏幕外面」这类现象只有一种可能：
   窗口的尺寸或位置被外部改掉了（Windows 的 DWM 重建、跨屏 DPI 切换、任务栏 auto-hide
   让 workArea 变化、别的 shell 扩展强行 SetWindowPos……）。我们的代码自己不会在拖动里
   改尺寸，所以与其猜是谁改的，不如每 400ms 对一次账，并监听窗口自己的 resize：
     · 尺寸不是当前档位该有的 → 恢复（以底边为基准，宠物不会跳）
     · 位置跑出 [左墙, 右墙] × [天花板, 地面] → 夹回来
   拉回时写一行 drag.log，下回再有怪现象能直接看出是谁在动。 */
let geoTimer = null;
let geoTick = 0;
let geoHold = 0;            // applySize/createWindow 正在摆位置时别插手（它们自己会夹）
let sizeFixAt = 0;          // 上次纠正尺寸的时间（节流用）
let sizeMiss = 0;           // 纠了几次还是不对

/* 尺寸基准：不是我们算出来的 want，而是「系统实际接受下来的那个尺寸」。
   两个理由，都是被 125% / 150% 缩放逼出来的：
     a) 243 DIP 在 1.25 缩放下会被系统取整成 244。如果死咬 want=243，
        就变成 setBounds → resize → 再 setBounds 的每帧循环（0.3.30 自己埋的雷）。
     b) 反过来，如果给 4px 容差，那「每次拖动被外部吃掉 1~3px」就全被当成取整误差放过去，
        拖七八次累计掉十几像素 —— 用户说的「越拖越矮、可碰范围越来越小、最后没高度」。
   所以：读回来的值和上一次一样、且连续两次都没变，才把它立成基准；之后按 **0 容差**比对。
   既不会抖（基准本来就是系统给的数），也不会漏（差 1px 也纠）。
   基准只在换尺寸档时才重新确立，别的情况下永不改判 —— 改判等于跟着漂移走。 */
let sizeBase = null;
let sizeSeen = null;        // 上一次读到的尺寸（确认稳定用）

function resetSizeBase() { sizeBase = null; sizeSeen = null; sizeMiss = 0; }

function enforceGeometry(reason) {
  if (!win || win.isDestroyed() || geoHold > Date.now()) return;
  const g = win.getBounds();
  const want = windowSize(SIZES[sizeKeyNow] || SIZES.m);
  const b = bounds();

  /* 第一步只夹位置，用 setPosition —— 绝不带上宽高。
     setBounds 会触发窗口自己的 resize 事件，而 resize 又会把这里叫起来；
     位置不合法就挪回去，这一步不会改尺寸，也就不会引发那条回路。 */
  const x = Math.max(b.x, Math.min(g.x, b.maxX));
  const y = Math.max(b.y, Math.min(g.y, b.maxY - PHYS.FLOOR_MARGIN));
  if (x !== g.x || y !== g.y) {
    win.setPosition(x, y, false);
    logGeo(reason, `位置 ${g.x},${g.y} → ${x},${y}`);
  }

  /* 贴靠复原：窗口顶一碰到屏幕最上沿，Windows 的 DWM 就把窗口垂直拉满整屏
     （VM 实测 264x243 → 268x816）。处于贴靠状态时 setBounds 根本拉不回来，
     必须先 restore。这是「往上拖七八次就没高度」的真正元凶。 */
  if (Math.abs(g.height - want.height) > 40 || Math.abs(g.width - want.width) > 40) {
    try { win.restore(); } catch { /* 非最大化窗口上也允许调，别抛 */ }
    logGeo(reason, `贴靠复原 ${g.width}x${g.height} → ${want.width}x${want.height}`);
    return;
  }

  /* 第二步是尺寸。飞行中不纠（窗口每帧都在动，setBounds 会和 setPosition 抢）；
     拖动中要纠 —— 0.3.31 之前「拖动中不管」正是累积的温床：
     每拖一次被外部吃掉一两像素没人管，七八次下来就成了「越拖越矮」。 */
  if (phys) return;

  if (!sizeBase) {
    if (!sizeSeen || sizeSeen.width !== g.width || sizeSeen.height !== g.height) {
      sizeSeen = { width: g.width, height: g.height };
      return;                                  // 再读一次确认稳定
    }
    sizeBase = { width: g.width, height: g.height };
    sizeMiss = 0;
    logGeo(reason, `基准尺寸 ${g.width}x${g.height}（计算值 ${want.width}x${want.height}）`);
    return;
  }

  if (g.width === sizeBase.width && g.height === sizeBase.height) { sizeMiss = 0; return; }
  /* 节流：400ms 最多纠一次。系统若真的不听劝，宁可放着也别打成一帧一帧的抖动 */
  if (Date.now() - sizeFixAt < 400) return;
  sizeFixAt = Date.now();
  sizeMiss++;
  /* 以「底边」为基准补回来：高度被吃掉的应该从顶上补，宠物脚底不动，
     看起来是「长回原来的样子」，而不是整只往上跳一下。 */
  const y2 = Math.max(b.y, Math.min((g.y + g.height) - sizeBase.height, b.maxY - PHYS.FLOOR_MARGIN));
  win.setBounds({ x, y: y2, width: sizeBase.width, height: sizeBase.height });
  logGeo(reason, `尺寸 ${g.width}x${g.height} → ${sizeBase.width}x${sizeBase.height}（第 ${sizeMiss} 次）`);
}

/* 拖动中的尺寸守护。
   0.3.31 之前只在「不拖的时候」对账，而掉高度恰恰发生在拖动那几秒里 ——
   每拖一次被吃掉一两像素，没人管，七八次就成「越拖越没高度」。
   这里门槛 2px：差 1px 是 DPI 取整，放过（不然会和系统抢成一帧一帧的抖）；
   攒到 2px 就当场补回来，于是整场拖动最多偏 1px，永远回不到「没高度」。 */
let dragSizeAt = 0;
function checkSizeWhileDrag() {
  if (!win || win.isDestroyed() || !sizeBase) return;
  if (Date.now() - dragSizeAt < 120) return;
  dragSizeAt = Date.now();
  const g = win.getBounds();
  const want = windowSize(SIZES[sizeKeyNow] || SIZES.m);
  if (Math.abs(g.height - want.height) > 40 || Math.abs(g.width - want.width) > 40) {
    try { win.restore(); } catch { /* 非最大化窗口上也允许调 */ }
    logGeo("drag", `拖动中贴靠复原 ${g.width}x${g.height}`);
    return;
  }
  if (Math.abs(g.width - sizeBase.width) < 2 && Math.abs(g.height - sizeBase.height) < 2) return;
  win.setBounds({
    x: g.x,
    y: (g.y + g.height) - sizeBase.height,
    width: sizeBase.width,
    height: sizeBase.height,
  });
  logGeo("drag", `拖动中尺寸 ${g.width}x${g.height} → ${sizeBase.width}x${sizeBase.height}`);
}

function logGeo(reason, msg) {
  try {
    const p = path.join(app.getPath("userData"), "drag.log");
    fs.appendFileSync(p, `[${new Date().toISOString()}] 几何自检(${reason}) ${msg}\n`);
  } catch { /* 日志写不进去不影响 */ }
}


/* ---------- 物理体：松手后由主进程逐帧积分 ---------- */
function launchPhysics(vx, vy) {
  const b = bounds();
  const [x] = win.getPosition();
  // 速度来源是拖动采样的瞬时值，极端情况下（切屏、鼠标事件乱序）可能不是数，
  // 一旦 NaN 灌进物理体，之后每帧 setPosition 都会抛异常，整只宠物卡死。
  vx = Number.isFinite(vx) ? vx : 0;
  vy = Number.isFinite(vy) ? vy : 0;
  const y = virtualY();
  const body = {
    // 浮点位置：窗口位置理论上是整数，但真拿到非法值时夹回边界，别让宠物飞到场外
    px: Math.max(b.x, Math.min(Number.isFinite(x) ? x : b.x, b.maxX)),
    py: Number.isFinite(y) ? y : b.y,
    vx, vy,
    state: 0,                      // 0=空中 1=地面滑行
    bounces: 0,
    stuck: 0,                      // -1 左 / 1 右 / 0 无
    lastT: Date.now(),
    // 挤压回弹（squash & stretch）
    sx: 1, sy: 1, sxv: 0, syv: 0,
  };
  // 极小速度直接忽略，避免一直蠕动
  if (Math.abs(body.vx) < 40) body.vx = 0;
  if (Math.abs(body.vy) < 120) body.vy = 0;
  body.vx = Math.max(-PHYS.MAX_V, Math.min(PHYS.MAX_V, body.vx));
  body.vy = Math.max(-PHYS.MAX_V, Math.min(PHYS.MAX_V, body.vy));

  phys = body;
  startPhysLoop();
  return body;
}

function startPhysLoop() {
  if (physTimer) return;
  physTimer = setInterval(() => {
    if (!phys || !win || win.isDestroyed()) { stopPhysLoop(); return; }
    stepPhysics(phys);
  }, 1000 / 60);
}

function stopPhysLoop() {
  clearInterval(physTimer);
  physTimer = null;
  // 无论从哪条路径停循环，都把渲染层 scale 复位，避免压扁态残留
  if (win && !win.isDestroyed()) {
    win.webContents.send("pet:physics", { sx: 1, sy: 1 });
  }
  phys = null;
  /* 落定了才量得准：这时候对一次账，把「被外部改矮的窗口」拉回基准尺寸。
     拖动中/飞行中量出来的尺寸不算数，所以只能等这一下。 */
  setTimeout(() => { if (!phys && !dragOffset) enforceGeometry("settle"); }, 220);
}

function stepPhysics(body) {
  // 兜底：坐标一旦非法就地复位，别让 setPosition 抛异常把整个主进程打断
  if (!Number.isFinite(body.px) || !Number.isFinite(body.py)
      || !Number.isFinite(body.vx) || !Number.isFinite(body.vy)) {
    logError(`物理体坐标非法 px=${body.px} py=${body.py} vx=${body.vx} vy=${body.vy}，已复位`);
    const b = bounds();
    const [wx, wy] = win.getPosition();
    body.px = Math.max(b.x, Math.min(Number.isFinite(wx) ? wx : 0, b.maxX));
    body.py = Math.max(b.y, Math.min(Number.isFinite(wy) ? wy : b.y, b.maxY));
    body.vx = 0; body.vy = 0; body.state = 1; body.bounces = 1;
    body.sx = 1; body.sy = 1; body.sxv = 0; body.syv = 0;
    body.lastT = Date.now();
    savePos();
    stopPhysLoop();
    return;
  }
  const now = Date.now();
  let dt = (now - body.lastT) / 1000;
  body.lastT = now;
  if (dt <= 0) dt = 1 / 60;
  if (dt > 0.034) dt = 0.034;     // 掉帧别穿墙

  const b = bounds();

  if (body.state === 0) {
    body.vy += PHYS.G * dt;
    if (body.vy > PHYS.MAX_V) body.vy = PHYS.MAX_V;
    body.vx *= (1 - PHYS.AIR * dt);
    body.px += body.vx * dt;
    body.py += body.vy * dt;
  } else {
    body.px += body.vx * dt;
    body.vx *= (1 - PHYS.FRICTION * dt);
    if (Math.abs(body.vx) < PHYS.STOP_VX) {
      body.vx = 0;
      // 落地压扁后要等 squash&stretch 弹簧回弹到 (1,1) 再停，
      // 否则 scale 会卡在压扁态，永远不复原。
      if (!springBusy(body)) {
        savePos();
        stopPhysLoop();
      }
    }
  }

  // 左右墙
  if (body.px <= b.x) {
    body.px = b.x;
    if (Math.abs(body.vx) > 700) {
      body.vx = -body.vx * PHYS.WALL_REST;
      kick(body, Math.min(0.7, Math.abs(body.vx) / 3200));
    } else body.vx = 0;
  } else if (body.px >= b.maxX) {
    body.px = b.maxX;
    if (Math.abs(body.vx) > 700) {
      body.vx = -body.vx * PHYS.WALL_REST;
      kick(body, Math.min(0.7, Math.abs(body.vx) / 3200));
    } else body.vx = 0;
  }

  // 天花板：宠物叶子能真的顶到菜单栏，所以物理上界是「窗口顶再往上一个 maxShift」。
  // 纯碰撞，撞完自然往下掉：轻碰只清掉上冲速度，砸得狠一点给个小回弹和挤压。
  const ceilY = b.y - maxShift();
  if (body.py <= ceilY) {
    body.py = ceilY;
    const hit = -body.vy;
    if (hit > 700) {
      body.vy = -hit * 0.25;
      body.vx *= 0.9;
      kick(body, Math.min(0.5, hit / 6000));
    } else {
      body.vy = 0;
      body.vx *= 0.9;
    }
  }

  // 地面（Dock 上沿）
  const floor = b.maxY - PHYS.FLOOR_MARGIN;
  if (body.py >= floor) {
    body.py = floor;
    if (body.state === 0) {
      const impact = body.vy;
      if (impact > 700) {
        body.vy = -impact * PHYS.REST;
        body.vx *= 0.66;
        body.bounces++;
        kick(body, Math.min(1.15, impact / 3800));
        win.webContents.send("pet:command", `land:${Math.min(1, impact / 3800)}`);
      } else {
        body.vy = 0;
        body.state = 1;
        kick(body, 0.22);
        if (body.bounces === 0) win.webContents.send("pet:command", `land:${Math.min(1, impact / 3800)}`);
      }
    }
  }

  // 贴边眼神：靠近左右墙时让渲染层眼神往中间瞟
  const stuckNow = body.px <= b.x + 2 ? -1 : (body.px >= b.maxX - 2 ? 1 : 0);
  if (stuckNow !== body.stuck) {
    body.stuck = stuckNow;
    win.webContents.send("pet:command", `stick:${stuckNow}`);
  }

  const wy = Math.max(b.y, Math.round(body.py));
  safePos(Math.round(body.px), wy, false);
  setShift(wy - Math.round(body.py));

  // 挤压回弹弹簧
  springStep(body, dt);
}

function kick(body, power) {
  body.syv -= 8.5 * power;
  body.sxv += 5.5 * power;
  if (!physTimer) startPhysLoop();
}

function springBusy(body) {
  return Math.abs(body.sx - 1) > 0.002 || Math.abs(body.sy - 1) > 0.002
    || Math.abs(body.sxv) > 0.02 || Math.abs(body.syv) > 0.02;
}

function springStep(body, dt) {
  let ty = 1, tx = 1;
  if (body.state === 0) {
    const s = Math.min(0.075, Math.abs(body.vy) / 95000);
    ty = 1 + s;
    tx = 1 - s * 0.75;
  }
  body.syv += (ty - body.sy) * 250 * dt - body.syv * 15 * dt;
  body.sy += body.syv * dt;
  body.sxv += (tx - body.sx) * 250 * dt - body.sxv * 15 * dt;
  body.sx += body.sxv * dt;
  body.sy = Math.max(0.6, Math.min(1.2, body.sy));
  body.sx = Math.max(0.6, Math.min(1.2, body.sx));
  // 把挤压比例发给渲染层做 squash & stretch 表演
  win.webContents.send("pet:physics", { sx: body.sx, sy: body.sy });
}

function savePos() {
  if (!win) return;
  const [wx, wy] = win.getPosition();
  // shift 一起存：贴着墙挂在菜单栏那一带时，宠物在窗口里是被顶上去了的，重启要画回原位
  writeState({ x: wx, y: wy, shift: viewShift });
}

/* ---------- 状态存取 ---------- */
const statePath = () => path.join(app.getPath("userData"), "pet-state.json");

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({ ...readState(), ...patch }, null, 2));
  } catch {
    /* 写不进去不影响使用 */
  }
}

/* ---------- 窗口 ---------- */
function createWindow() {
  const st = readState();
  const querySize = process.env.PET_SMOKE_QUERY
    ? new URLSearchParams(process.env.PET_SMOKE_QUERY).get("size")
    : null;
  const petW = SIZES[querySize] || SIZES[st.size] || SIZES.m;
  sizeKeyNow = SIZES[querySize] ? querySize : (SIZES[st.size] ? st.size : "m");
  const { width, height } = windowSize(petW);
  const { workArea } = screen.getPrimaryDisplay();
  const sidePad = Math.round((width - petW) / 2) + Math.round(petW * 0.107);
  const rawX = Number.isFinite(st.x) ? st.x : workArea.x + workArea.width - width - 12;
  // 左右也不许越过「宠物本体贴边」那条线：老 state 里的坐标可能是窗口越界存的
  const x = Math.max(workArea.x - sidePad, Math.min(rawX, workArea.x + workArea.width - width + sidePad));
  // 底部对齐 workArea 上沿（Mac 上就是 Dock 上沿）；存过位置的沿用存的，
  // 但要按「新窗口高度」再夹一次：BUBBLE_ROOM 加高后窗口上边长高 52px，
  // 老 state 里的 y 直接沿用会让窗口底边掉到 Dock 下面，宠物跟着沉下去半截。
  // 上下都要夹：既不能高于天花板，也不能沉到屏幕下面（0.3.26 之前只夹了上界，
  // 存坏一次的坐标会被一直沿用，重启也回不来）。
  const bottomY = workArea.y + workArea.height - height - PHYS.FLOOR_MARGIN;
  const y = Math.max(workArea.y + TOP_GUARD, Math.min(Number.isFinite(st.y) ? st.y : bottomY, bottomY));

  win = new BrowserWindow({
    width,
    height,
    x,
    y,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, "screen-saver");
  /* 硬保险：把窗口尺寸上下限钉死。就算哪天又撞进 Windows 的贴靠热区，
     DWM 也没法把它拉成 268x816 —— 尺寸上限卡在 520x420（最大档 264x310 还留了余量）。
     TOP_GUARD 负责不撞进去，这里负责撞进去了也拉不动。 */
  if (isWin) {
    win.setMinimumSize(200, 200);
    win.setMaximumSize(520, 420);
  }
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const query = { app: "1" };
  if (process.env.PET_SMOKE_QUERY) {
    new URLSearchParams(process.env.PET_SMOKE_QUERY).forEach((v, k) => { query[k] = v; });
  }
  win.loadFile(path.join(__dirname, "..", "prototype", "index.html"), { query });

  win.webContents.on("did-finish-load", () => {
    // 启动参数里已经指定尺寸时以参数为准（调试/截图用）
    if (!("size" in query)) win.webContents.send("pet:command", `size:${st.size || "m"}`);
    const on = Array.isArray(st.reminders) ? st.reminders.join(",") : "";
    if (on) win.webContents.send("pet:command", `remind:${on}`);
    broadcastState();
    // 上次是贴着墙挂在菜单栏那一带的，把窗口内的位移还原（等页面脚本就绪再发，不然收不到）
    setShift(readState().shift || 0);
    // 开场白说完再把今天的天气挂上去（每天只挂一次）
    setTimeout(autoWeatherOnce, 4200);
  });

  // ?dbg=1 时页面逐帧吐 DBG 行，这里转到终端方便核对拖动有没有跳变
  win.webContents.on("console-message", (e, lvl, msg) => {
    if (String(msg).startsWith("DBG")) console.log(String(msg));
  });

  win.once("ready-to-show", () => {
    win.showInactive();
    if (process.env.PET_STRESS) setTimeout(dragStress, 1800);   // 临时：本地压测用
    // 全局鼠标位置：瞳孔要跟着鼠标转，但窗口只有一小块，得由主进程喂坐标
    clearInterval(cursorTimer);
    cursorTimer = setInterval(() => {
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      const c = screen.getCursorScreenPoint();
      const [wx, wy] = win.getPosition();
      const b = win.getBounds();
      const display = screen.getDisplayNearestPoint({ x: wx, y: wy });
      win.webContents.send("pet:cursor", {
        x: c.x, y: c.y, wx, wy,
        width: b.width, screenW: display.workArea.x + display.workArea.width,
      });
    }, 60);
    if (SMOKE) {
      setTimeout(async () => {
        if (process.env.PET_SMOKE_JS) {
          try {
            const r = await win.webContents.executeJavaScript(process.env.PET_SMOKE_JS);
            console.log("SMOKE_JS_RESULT", JSON.stringify(r));
          } catch (e) {
            console.error("SMOKE_JS_ERROR", e.message);
          }
        }
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.PET_SMOKE, img.toPNG());
        quitting = true;
        app.quit();
      }, Number(process.env.PET_SMOKE_DELAY || 2600));
    }
  });

  win.on("closed", () => {
    clearInterval(cursorTimer);
    cursorTimer = null;
    clearInterval(geoTimer);
    geoTimer = null;
    stopDragPoll();
    dragOffset = null;
    win = null;
  });

  win.on("moved", () => {
    if (!win || dragOffset || phys) return;   // 拖动中/物理飞行中不写盘，落定后再存
    const [wx, wy] = win.getPosition();
    writeState({ x: wx, y: wy });
  });

  /* 窗口尺寸被外部改动时立刻恢复（拖动中也不放过） */
  win.on("resize", () => enforceGeometry("resize"));
  // 位置每 400ms 对一次账：跑出屏幕就拉回来
  clearInterval(geoTimer);
  geoTimer = setInterval(() => {
    geoTick++;
    enforceGeometry("tick");
  }, 400);
}

/* ---------- 状态广播：把当前状态推给宠物窗和设置窗 ---------- */
function statePayload() {
  const st = readState();
  return {
    size: st.size || "m",
    autostart: app.getLoginItemSettings().openAtLogin,
    reminders: Array.isArray(st.reminders) ? st.reminders : [],
    remindWindow: st.remindWindow !== false,   // 默认开
    soundOn: st.soundOn !== false,             // 提醒声音，默认开
    weatherOn: st.weatherOn !== false,         // 显示天气，默认开
    analyticsOn: st.analyticsOn !== false,     // 匿名统计，默认开（托盘里有开关）
    version: appVersion(),
  };
}

function broadcastState() {
  const payload = statePayload();
  win?.webContents.send("pet:state", payload);
  settingsWin?.webContents.send("settings:state", payload);
}

/* ---------- 提醒调度：8:00 起算的整节拍 + 午休静默 ----------
   节拍规则全在 beats.js 里（和移动端同一套），这里只管「到点就叫他」。 */
const beatAt = {};      // key -> 下次触发时间戳

function scheduleReminders() {
  clearInterval(remindTimer);
  const keys = (readState().reminders || []).filter((k) => EVERY[k]);
  for (const k of Object.keys(beatAt)) if (!keys.includes(k)) delete beatAt[k];
  if (!keys.length || !win) return;
  const now = Date.now();
  for (const k of keys) if (!beatAt[k] || beatAt[k] <= now) beatAt[k] = beats.nextBeat(k, now);

  // 20 秒巡一次：比 1 分钟细，节拍点不会因为巡检间隔错过
  remindTimer = setInterval(() => {
    const t = Date.now();
    for (const k of keys) {
      if (t < beatAt[k]) continue;
      const late = t - beatAt[k];
      beatAt[k] = beats.nextBeat(k, t + 1000);       // 先算下一次，避免重复触发
      // 睡了一觉 / 合盖几个小时醒来，别把错过的节拍一条条补出来
      // （原来三条会在 20 秒间隔里连着炸三次，看着就像"同时弹了三个"）
      if (late > 2 * 60_000) continue;
      console.log(`[remind] 响一次 ${k}（${new Date(t).toLocaleTimeString("zh-CN")}）`);
      win?.webContents.send("pet:command", `remind:fire:${k}`);
      writeState({ remindFired: { ...(readState().remindFired || {}), [k]: t } });
      break;                                   // 一次只叫一个，别三件事挤一起
    }
  }, 20 * 1000);
}

/* 开关只改状态，不主动响一次。
   以前开一条提醒会 1.5 秒后补发一次 remind:fire 当「确认」，实测点一下就弹提醒，
   像误触 —— 用户要的是「到点才叫」，不是「刚勾上就叫」。
   生效反馈改由菜单里的「下次 11:45」给：勾上后主进程会推新状态，时间立刻刷新。 */


/* ---------- 天气 ----------
   头顶挂三行气泡（与移动端同一套文案），托盘随时可再叫一次；
   另外每天 18:00 弹一条系统通知讲明天，跟手机上的节奏一致。 */
let tomorrowTimer = null;

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

async function showWeather(force = true, silent = false) {
  const d = await weather.fetchWeather({ force });
  if (!d.ok) {
    ta.track("weather_show", { ok: false, error: String(d.error || "").slice(0, 80) });
    /* 唤醒那一下 Wi-Fi 常常还没连上，这种自动触发失败就别说，免得一天叫好几次 */
    if (!silent) win?.webContents.send("pet:command", `weather:没拿到天气（${d.error}），过会儿再试试～`);
    return null;
  }
  lastWeather = d;
  ta.track("weather_show", { ok: true, city: d.city, temp: d.temp, desc: d.desc });
  win?.webContents.send("pet:command", `weather:${d.text}`);
  settingsWin?.webContents.send("settings:weather", d);
  return d;
}

/** 设置页要的天气：有内存缓存就直接给，点城市时才强制重拉 */
async function weatherForSettings(force = false) {
  const d = lastWeather && !force ? lastWeather : await weather.fetchWeather({ force });
  if (d && d.ok) {
    lastWeather = d;
    settingsWin?.webContents.send("settings:weather", d);
  }
  return d;
}

/** 每天第一次亮屏挂一次，之后靠托盘手动叫。
    卜卜是常驻进程，可能从昨天一直挂到现在（只是屏幕黑了），
    所以不能只在启动时判断，要盯着屏幕唤醒/解锁这些时刻。 */
let autoWeatherBusy = false;

async function autoWeatherOnce() {
  if (autoWeatherBusy) return;                   // 唤醒 + 解锁可能同一秒都来，别拉两次
  const st = readState();
  if (st.weatherOn === false) return;            // 关掉显示天气就一声不吭
  if (st.weatherDay === todayKey()) return;
  autoWeatherBusy = true;
  try {
    const d = await showWeather(false, true);    // 失败不冒泡：刚醒过来网络还没好是常事
    if (d) writeState({ weatherDay: todayKey() });
  } finally {
    autoWeatherBusy = false;
  }
}

/** 盯着「屏幕亮起来」这件事：开机、合盖唤醒、解锁都算每天第一次亮屏 */
function watchDailyWeather() {
  const fire = () => setTimeout(autoWeatherOnce, 1200);   // 缓一下，等系统把网卡叫醒
  powerMonitor.on("resume", fire);                       // 睡眠 / 合盖后恢复
  powerMonitor.on("wake-up", fire);                      // 显示器唤醒（macOS / Windows）
  powerMonitor.on("unlock-screen", fire);                // 解锁
}

/** 每天 18:00 播报明天（通知），错过就等明天 */
function scheduleTomorrowReport() {
  clearTimeout(tomorrowTimer);
  const now = new Date();
  const next = new Date(now);
  next.setHours(18, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  tomorrowTimer = setTimeout(async () => {
    if (readState().weatherOn !== false) {
      const d = await weather.fetchWeather({ force: false });
      if (d.ok && d.tomorrowText && Notification.isSupported()) {
        lastWeather = d;
        settingsWin?.webContents.send("settings:weather", d);
        new Notification({
          title: "明天出门前先看一眼",
          body: d.tomorrowText,
        }).show();
      }
    }
    scheduleTomorrowReport();
  }, next.getTime() - now.getTime());
}

/** 托盘里手动预览一次 18:00 的那条通知（不用真等到晚上） */
async function previewTomorrow() {
  const d = await weather.fetchWeather({ force: false });
  if (!d.ok) {
    win?.webContents.send("pet:command", `weather:没拿到天气（${d.error}），过会儿再试试～`);
    return;
  }
  if (Notification.isSupported()) {
    new Notification({ title: "明天出门前先看一眼", body: d.tomorrowText }).show();
  }
}

/* ---------- 设置窗口 ----------
   宠物窗是 screen-saver 层级的置顶窗，会盖住设置页；打开设置时先把它降下来，
   关掉设置再抬回去，否则按钮点不到（手机上也是同一类问题）。

   两种模式：
   - 完整设置（长按卜卜 / ⌘,）：大小、开机自启、跟卜卜玩、天气、提醒
   - 天气设置（托盘里那一项）：只显示天气那块。托盘菜单里已经有大小、提醒、
     应援这些开关了，再摆一遍是重复，而且用户从状态栏点进来多半只想看天气。
   高度按内容量：完整模式 800（四张卡），天气模式量过实高约 337（标题 45 + 卡片 229
   + 版本行），给 380 就行；之前顶 560 会剩一大片空白，像没加载完。 */
const SETTINGS_H = { full: 800, weather: 380 };

function settingsPage(w, only) {
  w.loadFile(path.join(__dirname, "..", "prototype", "settings.html"),
    only ? { query: { only } } : {});
}

function openSettings(opts = {}) {
  const only = opts.only === "weather" ? "weather" : "";
  ta.track("settings_open", { only: only || "full" });
  if (settingsWin && !settingsWin.isDestroyed()) {
    // 已经开着：同一模式就只抬到前面；换了模式要重载页面并调整高度
    if (settingsWin.__only !== only) {
      settingsWin.__only = only;
      settingsWin.setSize(420, SETTINGS_H[only || "full"]);
      settingsPage(settingsWin, only);
    }
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(false);

  settingsWin = new BrowserWindow({
    width: 420,
    height: SETTINGS_H[only || "full"],
    minWidth: 360,
    minHeight: 360,
    title: only === "weather" ? "我的卜卜 · 天气" : "我的卜卜 · 设置",
    backgroundColor: "#fdf9f2",
    show: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 13, y: 15 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  settingsWin.__only = only;
  settingsPage(settingsWin, only);
  settingsWin.once("ready-to-show", () => {
    settingsWin.show();
    settingsWin.focus();
  });
  settingsWin.webContents.on("did-finish-load", () => {
    broadcastState();
    weatherForSettings(false);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver");
  });
}

/* ---------- 尺寸切换 ---------- */
function applySize(key) {
  if (!SIZES[key] || !win) return;
  ta.track("size_change", { size: key });
  stopPhysLoop();
  sizeKeyNow = key;                 // bounds() 靠它算左右留白，先换再算
  geoHold = Date.now() + 400;       // 自己在摆位置，自检这一会儿别插手
  resetSizeBase();                  // 换了档位，基准尺寸要重新确立
  const { width, height } = windowSize(SIZES[key]);
  const b = win.getBounds();
  const cx = b.x + b.width / 2;
  const bb = { x: 0, maxY: screen.getPrimaryDisplay().workArea.y + screen.getPrimaryDisplay().workArea.height };
  const bnd = bounds();
  win.setBounds({
    x: Math.round(cx - width / 2),
    // 换尺寸时底部对齐；但别让新窗口顶越过天花板
    y: Math.max(bnd.y, Math.min(b.y + b.height - height, bb.maxY - height - PHYS.FLOOR_MARGIN)),
    width,
    height,
  });
  writeState({ size: key });
  win.webContents.send("pet:command", `size:${key}`);
  broadcastState();
  refreshTrayMenus();
}

/* ---------- 缓存清理：常驻进程的自我保养 ----------
   桌宠开机就起、一天挂到晚，Chromium 会慢慢在 userData 下堆 HTTP 缓存、JS 字节码缓存、
   GPU 着色器缓存（各目录的枚举在 cache.js 里）。这些不影响功能，但体积上去以后
   启动变慢、切尺寸时首帧会顿。所以给一条手动入口 + 一条自动巡检：
     · 托盘「清理缓存（12.4 MB）」点一下清，清完弹通知说释放了多少
     · 每 6 小时量一次，超过阈值才清（清一次会有轻微首帧抖动，没必要天天空清）
   两条腿：session API 清网络/字节码/站点数据，GPU 那几个目录只能删（Chromium 会重建）。
   也绝不碰 pet-state.json：位置、提醒开关、天气开关都在里面。 */
const CLEAN_EVERY = 6 * 60 * 60_000;        // 6 小时
const CLEAN_OVER = 80 * 1024 * 1024;        // 超过 80MB 才自动清
const MEM_EVERY = 30 * 60_000;              // 内存采样间隔
const MEM_OVER = 500 * 1024 * 1024;         // 整个 app 常驻内存超过 500MB 才动手（正常 ~170MB）
let cacheBytesNow = -1;                      // -1 = 还没量过
let cleanTimer = null;
let memTimer = null;
let memHits = 0;                             // 连续几次采样超标，单次超标多半是动画/天气峰值

const userDataDir = () => app.getPath("userData");

function refreshCacheSize() {
  try {
    cacheBytesNow = cache.total(userDataDir());
  } catch {
    cacheBytesNow = -1;
  }
  return cacheBytesNow;
}

function cacheLabel() {
  // 还没量过、或者本来就是空的，就别在菜单里写「0 B」，看着像坏了
  return cacheBytesNow > 0 ? `清理缓存（${cache.fmt(cacheBytesNow)}）` : "清理缓存";
}

/** 清一次，返回释放的字节数（清不出来就返回 0） */
async function clearCaches(reason = "manual") {
  const before = refreshCacheSize();
  try {
    const ses = session.defaultSession;
    await ses.clearCache();                 // HTTP 缓存
    await ses.clearCodeCaches({});          // V8 字节码缓存（Code Cache）
    ses.clearHostResolverCache?.();         // DNS 解析缓存
    // 站点数据只清 Service Worker / Cache Storage，不动 cookies 和 localstorage：
    // 设置本来就存在 userData 根的 pet-state.json 里，清这些不丢东西，
    // 但留着 cookies 是为了以后真要接登录不被踹下线。
    await ses.clearStorageData({ storages: ["serviceworkers", "cachestorage"] });
  } catch (e) {
    console.warn("[cache] session 清理失败", reason, e && e.message);
  }
  // GPU 侧那堆目录 API 清不到，只能删；删不动就跳过，不影响这次清理的结果
  const gpu = cache.removeDirs(userDataDir(), cache.GPU_DIRS);
  if (gpu.failed) console.warn(`[cache] ${gpu.failed} 个 GPU 缓存目录被占用，下轮再试`);

  const after = refreshCacheSize();
  const freed = before > 0 && after >= 0 ? Math.max(0, before - after) : gpu.freed;
  console.log(`[cache] ${reason} 清理完成，释放 ${cache.fmt(freed)}（剩 ${cache.fmt(Math.max(0, after))}）`);
  refreshTrayMenus();
  return freed;
}

function notifyCleaned(freed, how = "手动") {
  if (!Notification.isSupported()) return;
  const body = freed > 0
    ? `释放了 ${cache.fmt(freed)} 缓存，卜卜继续轻快跑着`
    : "本来就没攒下多少缓存，不用清";
  new Notification({ title: `${how}清理完了`, body }).show();
}

/* 内存守护：常驻进程最怕的不是缓存而是内存慢慢涨。
   正常整机占用约 170MB（主进程 52 + GPU 46 + 渲染 56 + 网络/音频 8），
   连两次采样都过 500MB 就说明渲染进程憋住了 —— 清缓存 + 重载渲染进程，
   相当于给宠物窗口「重启」一次，比一路涨到系统开始换页强。 */
function appMemoryBytes() {
  try {
    return app.getAppMetrics().reduce((s, p) => s + (p.memory?.workingSetSize || 0) * 1024, 0);
  } catch {
    return 0;
  }
}

function startCacheGuard() {
  clearInterval(cleanTimer);
  clearInterval(memTimer);

  // 开机后 1 分钟先量一次（别跟启动抢 IO），攒太多了顺手清掉
  setTimeout(() => {
    refreshCacheSize();
    refreshTrayMenus();
    if (cacheBytesNow > CLEAN_OVER) clearCaches("boot");
  }, 60_000);

  cleanTimer = setInterval(async () => {
    const bytes = refreshCacheSize();
    refreshTrayMenus();
    if (bytes <= CLEAN_OVER) return;
    const freed = await clearCaches("auto");
    notifyCleaned(freed, "自动");
  }, CLEAN_EVERY);

  memTimer = setInterval(async () => {
    const mem = appMemoryBytes();
    if (mem <= MEM_OVER) { memHits = 0; return; }
    memHits += 1;
    console.warn(`[mem] 占用 ${cache.fmt(mem)}，第 ${memHits} 次超标`);
    if (memHits < 2) return;
    memHits = 0;
    await clearCaches("mem");
    if (win && !win.isDestroyed()) win.webContents.reload();
    console.log("[mem] 已重载渲染进程");
  }, MEM_EVERY);
}

/* ---------- 更新检查 ----------
   清单放在 Gitee 仓库根目录（pc-mac-update.json），和移动端 update-release.json 同一套路：
   发布脚本打包上传后顺手写这份清单，App 拉下来比版本号。

   交互上不再靠系统通知打头：托盘「检查更新」直接开一个小窗口，窗口里把
   "检查中 / 有新版本 / 下载进度 / 正在安装 / 已是最新 / 失败" 六种状态画清楚。
   自动检查（启动后 45 秒、之后每天）仍然静默，发现了才弹一条通知，点通知开同一个窗口。

   装的部分交给 install.js：挂载 dmg → ditto 到 /Applications → 覆盖 → 重启。 */
// PET_UPDATE_URL 只是给自测用（指向本地 http 服务喂假清单），平时不用管
// 两个平台各一份清单：包格式完全不同（dmg / nsis exe），混在一起会互相抢版本号
const UPDATE_URL = process.env.PET_UPDATE_URL ||
  `https://gitee.com/boblv/bubu-pet/raw/master/${isWin ? "pc-win-update.json" : "pc-mac-update.json"}`;
const UPDATE_EVERY = 24 * 60 * 60_000;      // 每天看一次
const UPDATE_FIRST_DELAY = 45_000;          // 启动后 45 秒再看，让首帧和天气先跑
const UPDATE_H = 430;                       // 更新窗口初始高度，页面量完内容会自己调
let updateInfo = null;                       // 发现的新版本（null = 没有 / 没查到）
let updateTimer = null;
let updateBusy = false;                      // 正在下载，别点两下
let updateWin = null;

/* 窗口只认这一份状态，页面按 phase 换文案：
   idle / checking / latest / available / downloading / verifying / installing / done / error */
let updateState = {
  phase: "idle",
  current: appVersion(),
  latest: "",
  notes: [],
  size: "",
  error: "",
  checkedAt: 0,
  pct: 0,
  received: 0,
  totalBytes: 0,
  part: 0,
  parts: 0,
};

function pushUpdate(patch = {}) {
  Object.assign(updateState, patch);
  if (updateWin && !updateWin.isDestroyed()) updateWin.webContents.send("update:state", updateState);
}

/** "126.6 MB" → 126.6（清单里只有这种字符串，拿来做进度分母够用） */
function sizeMB(s) {
  const m = String(s || "").match(/([\d.]+)\s*MB/i);
  return m ? Number(m[1]) : 0;
}

function openUpdateWin({ check = false } = {}) {
  if (updateWin && !updateWin.isDestroyed()) {
    updateWin.show();
    updateWin.focus();
    if (check) checkUpdate({ manual: true, ui: true });
    return;
  }
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(false);

  updateWin = new BrowserWindow({
    width: 420,
    height: UPDATE_H,
    minWidth: 380,
    minHeight: 300,
    title: "我的卜卜 · 更新",
    backgroundColor: "#fdf9f2",
    show: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 13, y: 15 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // PET_UPDATE_TEST 是自测开关：窗口里额外打开 dump（把状态打到控制台）和
  // auto（发现新版本直接点下载），打包后没人设这个变量
  const query = { ...(check ? { check: "1" } : {}) };
  if (process.env.PET_UPDATE_TEST === "1") Object.assign(query, { check: "1", dump: "1", auto: "1" });
  updateWin.loadFile(path.join(__dirname, "..", "prototype", "update.html"), { query });
  updateWin.once("ready-to-show", () => {
    updateWin.show();
    updateWin.focus();
  });
  updateWin.webContents.on("did-finish-load", () => {
    pushUpdate();          // 页面一好就把当前状态灌进去，别让它停在"检查中"
  });
  if (process.env.PET_UPDATE_TEST === "1") {
    updateWin.webContents.on("console-message", (_e, _lvl, msg) => {
      if (String(msg).includes("UPDATE_STATE")) console.log("[ui]", msg);
    });
  }
  updateWin.on("closed", () => {
    updateWin = null;
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver");
  });
}

/** 查一次；ui=true 表示人正盯着更新窗口（失败原因要写在窗口里，别弹通知） */
async function checkUpdate({ manual = false, ui = false } = {}) {
  if (updateBusy) return updateInfo;
  if (manual) {
    tray?.setToolTip("我的卜卜 · 正在检查更新…");
    pushUpdate({ phase: "checking", error: "" });
  }

  const m = await update.fetchManifest(UPDATE_URL);
  tray?.setToolTip("我的卜卜");

  if (!m.ok) {
    console.warn("[update] 查更新失败：", m.reason);
    ta.track("update_check", { manual, ok: false, reason: String(m.reason || "").slice(0, 80) });
    pushUpdate({ phase: "error", error: `连不上更新清单（${m.reason}）` });
    if (manual && !ui) new Notification({ title: "没查到更新", body: `连不上更新清单（${m.reason}），过会儿再试` }).show();
    refreshTrayMenus();
    return null;
  }

  const found = update.pickNewer(appVersion(), m.data);
  updateInfo = found;
  ta.track("update_check", {
    manual,
    ok: true,
    has_update: !!found,
    version: found ? found.version : "",
  });

  if (!found) {
    pushUpdate({ phase: "latest", latest: "", notes: [], size: "", error: "", checkedAt: Date.now() });
    if (manual && !ui) new Notification({ title: `已经是最新的 ${appVersion()}`, body: "卜卜没有新版本" }).show();
    refreshTrayMenus();
    return null;
  }

  pushUpdate({
    phase: "available",
    latest: found.version,
    notes: found.notes,
    size: found.size,
    error: "",
    checkedAt: Date.now(),
  });
  refreshTrayMenus();

  // 同一个版本只弹一次通知，免得每天开机都吵
  if (readState().updateSeen !== found.version) {
    writeState({ updateSeen: found.version });
    const n = new Notification({
      title: `我的卜卜有新版本 ${found.version}`,
      body: found.notes.length ? found.notes[0] : "点这里看看新版本",
    });
    n.on("click", () => openUpdateWin());
    n.show();
  }
  return found;
}

/** 删掉这次下载的安装包（只删这一个文件，返回删没删掉）。
    包还在挂载状态时 unlink 会失败，那种情况就让它留着，不重试。 */
function removeInstaller(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch (e) {
    console.warn("[update] 删安装包失败", e && e.message);
    return false;
  }
}

/** 装完重启到新版本。两种来源分开处理：
    - 本来就跑在 /Applications/<app> 里：app.relaunch() 原地重开，最干净
    - 从 dmg 或别处启动的：得先退出再 open 新的那份。直接 open 会撞单实例锁
      （旧进程还占着 lock，新进程启动就自己退了），所以让一个脱离的子进程
      sleep 两秒再 open，保证旧进程已经走干净。 */
function restartInto(target) {
  quitting = true;
  const exe = app.getPath("exe");
  if (exe.startsWith(target)) {
    app.relaunch();
    app.quit();
    return;
  }
  try {
    spawn("/bin/sh", ["-c", `sleep 2; open ${JSON.stringify(target)}`],
      { detached: true, stdio: "ignore" }).unref();
  } catch { /* 起不来就只能让用户自己点图标 */ }
  app.quit();
}

/** 下载 → 拼段 → 校验 → 装进 /Applications → 重启 */
async function downloadUpdate() {
  if (updateBusy || !updateInfo) return;
  updateBusy = true;
  const v = updateInfo.version;
  const dir = path.join(app.getPath("temp"), `bubu-update-${v}`);
  const parts = [];
  const totalMB = sizeMB(updateInfo.size);
  let lastTick = 0;
  logUpdate(`开始下载 ${v}：${updateInfo.parts.length} 段 ${updateInfo.size || ""}，当前 ${appVersion()}`);

  try {
    const total = updateInfo.parts.length;
    let joinedMB = 0;
    pushUpdate({ phase: "downloading", pct: 0, received: 0, totalBytes: totalMB, part: 1, parts: total });

    for (let i = 0; i < total; i++) {
      const file = path.join(dir, `part${i + 1}`);
      await update.download(updateInfo.parts[i], file, (got, len) => {
        // 分段大小不一样（95MB + 31MB），进度按「第几段 + 本段完成度」算；
        // 拿总字节凑会让第二段一开始数字往回跳
        const inPart = len ? Math.min(1, got / len) : 0;
        const pct = Math.min(99, Math.round(((i + inPart) / total) * 100));
        const now = Date.now();
        if (now - lastTick < 150) return;         // 别把 IPC 喂爆，肉眼也看不出差别
        lastTick = now;
        const doneMB = Math.round((joinedMB + got / 1024 / 1024) * 10) / 10;
        pushUpdate({ pct, received: doneMB, totalBytes: totalMB || doneMB, part: i + 1 });
        tray?.setToolTip(`我的卜卜 · 正在下载更新 ${pct}%`);
      });
      joinedMB += fs.statSync(file).size / 1024 / 1024;
      parts.push(file);
    }

    const pkgName = isWin ? `BubuPet-${v}-win-x64-setup.exe` : `我的卜卜-${v}-Mac-arm64.dmg`;
    const pkg = path.join(app.getPath("downloads"), pkgName);
    pushUpdate({ phase: "verifying", pct: 99 });
    const joined = await update.joinParts(parts, pkg);
    if (updateInfo.sha256) {
      const got = await update.sha256File(pkg);
      if (got !== updateInfo.sha256) throw new Error("校验没通过，包可能没下全");
    }
    tray?.setToolTip("我的卜卜");

    ta.track("update_download", { version: v, ok: true });
    logUpdate(`下载完成 ${pkg} ${cache.fmt(joined.bytes)}${updateInfo.sha256 ? "（sha256 对上）" : ""}`);
    pushUpdate({ phase: "installing" });
    // PET_INSTALL_DRY=1 只走一遍流程不真装（自测用）
    const dry = process.env.PET_INSTALL_DRY === "1";
    const r = isWin
      ? await installWin.installSilently(pkg, { dry, log: logUpdate })
      : await install.installFromDmg(pkg, { dry });
    console.log(`[update] 安装结果：${r.method} ${r.ok ? "成功" : r.error}`);
    logUpdate(`安装结果 method=${r.method} ok=${r.ok} ${r.error || ""}`);
    ta.track("update_install", { version: v, ok: !!r.ok, method: String(r.method || ""), error: String(r.error || "").slice(0, 120) });

    if (r.ok && r.method === "dry") {
      pushUpdate({ phase: "done" });          // 自测：走到这一步就算跑通
    } else if (r.ok && r.method === "auto") {
      // pendingUpdate 是下次启动的「对账单」：新版起来第一件事就是核版本号写日志
      writeState({ updateSeen: v, pendingUpdate: v });
      if (isWin) {
        // Windows：安装器已经静默跑起来了，它会自己把新版本拉起来（installer.nsi）
        pushUpdate({ phase: "done" });
        console.log(`[update] 已交给安装器：${pkg}`);
        setTimeout(() => { quitting = true; app.quit(); }, 1200);
        return;
      }
      // 装完了就把安装包删掉：126MB 躺在「下载」里纯属占地方，攒几版就是几百兆。
      // 删的是我们自己刚下载的那个文件，用户原有的东西一个都不碰。
      const cleaned = removeInstaller(pkg);
      pushUpdate({ phase: "done", cleaned });
      console.log(`[update] 安装包${cleaned ? "已删除" : "删不掉，留在原处"}：${pkg}`);
      const target = r.target || "/Applications/我的卜卜.app";
      setTimeout(() => restartInto(target), 1100);
    } else {
      // 装不进去就退回手动：把包装好打开，让用户自己装，别把人卡死在失败页。
      // 这条路径必须留着包，用户自己清理。
      // 便携版最常见：更新器不能静默替换正在跑的自己。这里把「你跑的是哪一份」
      // 直接写出来，不然装完之后桌面还是老的那只，人根本不知道发生了什么事。
      pushUpdate({
        phase: "error",
        error: isWin
          ? (installWin.isPortable()
            ? `现在跑的是便携版（${installWin.installDir()}），不能自己覆盖自己。安装包已经打开，装好后从桌面/开始菜单的「我的卜卜」启动，旧的文件夹可以删掉了`
            : `${r.error || "装不进去"}。安装包已经打开，双击按提示下一步就行`)
          : `${r.error || "装不进去"}。安装包已经帮你打开，把「卜卜」拖进「应用程序」也一样`,
      });
      await shell.openPath(pkg);
      shell.showItemInFolder(pkg);
    }
    console.log(`[update] 下载完成 ${pkg} ${cache.fmt(joined.bytes)}`);
  } catch (e) {
    tray?.setToolTip("我的卜卜");
    console.warn("[update] 下载失败", e && e.message);
    logUpdate(`下载/校验失败：${(e && e.message) || e}`);
    ta.track("update_download", { version: v, ok: false, error: String((e && e.message) || "").slice(0, 120) });
    pushUpdate({ phase: "error", error: (e && e.message) || "网络出错，过会儿再试" });
  } finally {
    for (const f of parts) { try { fs.unlinkSync(f); } catch { /* 清不掉就算了 */ } }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 同上 */ }
    updateBusy = false;
    refreshTrayMenus();
  }
}

function startUpdateCheck() {
  clearInterval(updateTimer);
  setTimeout(() => checkUpdate(), UPDATE_FIRST_DELAY);
  updateTimer = setInterval(() => checkUpdate(), UPDATE_EVERY);
}

/* ---------- 托盘 ---------- */
/* 有新版时在图标右上角点一颗红点。菜单栏图标本身是彩色的胡萝卜，
   红点直接糊上去会跟橙色混在一起，所以先描一圈白边再画红点，小尺寸也认得出来。
   位图按 2x 生成（scaleFactor 2），Retina 上不糊。 */
function withBadge(img, logical) {
  const k = 2;
  const size = logical * k;
  const bmp = img.toBitmap();
  if (bmp.length !== size * size * 4) return null;

  const disc = (cx, cy, r, [b, g, rr]) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d > r + 0.5) continue;
        const a = Math.min(1, Math.max(0, r + 0.5 - d));   // 边缘一像素羽化
        const i = (y * size + x) * 4;
        bmp[i] = Math.round(bmp[i] * (1 - a) + b * a);
        bmp[i + 1] = Math.round(bmp[i + 1] * (1 - a) + g * a);
        bmp[i + 2] = Math.round(bmp[i + 2] * (1 - a) + rr * a);
        bmp[i + 3] = Math.max(bmp[i + 3], Math.round(255 * a));
      }
    }
  };
  const cx = size - size * 0.23, cy = size * 0.23, r = size * 0.155;
  disc(cx, cy, r + 2.2, [0xff, 0xff, 0xff]);        // 白边，跟橙色拉开距离
  disc(cx, cy, r, [0x3c, 0x3c, 0xe8]);              // 红点（buffer 是 BGRA）

  return nativeImage.createFromBitmap(bmp, { width: size, height: size, scaleFactor: k });
}

function trayIcon(badge) {
  const p = path.join(__dirname, "..", "assets", "tray-32.png");
  const base = nativeImage.createFromPath(p);
  const logical = isMac ? 18 : 16;
  if (!badge) return base.resize({ width: logical, height: logical });
  const hi = base.resize({ width: logical * 2, height: logical * 2 });
  const out = withBadge(hi, logical) || base.resize({ width: logical, height: logical });
  return out;
}

function trayMenu() {
  const st = readState();
  const size = st.size || "m";
  const active = Array.isArray(st.reminders) ? st.reminders : [];

  return Menu.buildFromTemplate([
    { label: "看看天气 🌤", click: () => showWeather(true) },
    { label: "说句话（念句歌词）", click: () => win?.webContents.send("pet:command", "say") },
    { label: "应援一下 ✦", click: () => win?.webContents.send("pet:command", "cheer") },
    { label: "让它动一动", click: () => win?.webContents.send("pet:command", "fidget") },
    { label: "惹它生气 👿", click: () => win?.webContents.send("pet:command", "angry") },
    { type: "separator" },
    {
      label: "大小",
      submenu: [
        { label: "小", type: "radio", checked: size === "s", click: () => applySize("s") },
        { label: "中", type: "radio", checked: size === "m", click: () => applySize("m") },
        { label: "大", type: "radio", checked: size === "l", click: () => applySize("l") },
      ],
    },
    {
      label: "定时提醒",
      submenu: [
        ...Object.entries(REMINDERS).map(([key, label]) => ({
          label,
          type: "checkbox",
          checked: active.includes(key),
          click: (item) => {
            const now = new Set(Array.isArray(readState().reminders) ? readState().reminders : []);
            item.checked ? now.add(key) : now.delete(key);
            writeState({ reminders: [...now] });
            win?.webContents.send("pet:command", `remind:${[...now].join(",")}`);
            broadcastState();
            scheduleReminders();
            refreshTrayMenus();
          },
        })),
        { type: "separator" },
        {
          label: "提醒声音",
          type: "checkbox",
          checked: readState().soundOn !== false,
          click: (item) => {
            writeState({ soundOn: item.checked });
            broadcastState();
            refreshTrayMenus();
          },
        },
        { label: "现在就试一下", click: () => win?.webContents.send("pet:command", "remind:test") },
        { label: "试一下 18:00 播报", click: () => previewTomorrow() },
      ],
    },
    // 天气设置跟「大小」「定时提醒」是一类东西——都是调卜卜自己的样子和作息，
    // 所以并进同一组，中间不再拿分隔线切开
    { label: "天气设置…", click: () => openSettings({ only: "weather" }) },
    { type: "separator" },
    { label: "显示 / 隐藏（⌘/Ctrl+Alt+B）", click: () => toggleVisible() },
    {
      label: "开机自启",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    // 常驻进程的自我保养：给他一个手动出口，标签上直接显示现在占了多少，
    // 不然用户不知道「清理缓存」到底清的是什么、值不值得点。
    // 紧跟在开机自启下面：都是"让他长期待着别出事"的事
    {
      label: cacheLabel(),
      click: async () => {
        const freed = await clearCaches("tray");
        notifyCleaned(freed);
      },
    },
    // 检查更新压到最下边：偶尔才点一次，别占着上面顺手的位置
    updateInfo
      ? { label: `有新版本 ${updateInfo.version} · 看看`, click: () => openUpdateWin() }
      : { label: "检查更新…", click: () => openUpdateWin({ check: true }) },
    { type: "separator" },
    { label: "退出", click: () => { quitting = true; app.quit(); } },
  ]);
}

/* ---------- 状态栏面板（macOS 上自绘）----------
   原生 NSMenu 的规矩是「点一项就收起」，想连着点几下——应援一下、看它动、
   再换个大小——就得反复把菜单点出来。所以 mac 上改成自己画一个小浮窗：
   点菜单项只执行动作，面板留着；点到外面（窗口失焦）、按 ESC 或再点一次托盘图标才关。

   窗口透明无边框，四周留 8px 给阴影。高度由页面量完报上来再显示，窗口跟着内容长；
   不然透明区域也会吃掉点击（点在那儿既没反应也不关菜单，像卡住了）。
   Windows / Linux 上仍用原生菜单（那边托盘没有这么强的「连着点」需求，也省得适配）。 */
const TRAY_W = 252;
let trayMenuWin = null;
let trayClosedAt = 0;      // 上次关闭的时刻：点托盘图标时用它区分「关」和「开」

function trayState() {
  const st = readState();
  const active = (Array.isArray(st.reminders) ? st.reminders : []).filter((k) => EVERY[k]);
  return {
    size: st.size || "m",
    reminders: active,
    // 间隔与「下一次几点响」都从 beats 这套规则现算，不在页面里写死第二份
    every: Object.fromEntries(Object.entries(EVERY).map(([k, ms]) => [k, Math.round(ms / 60_000)])),
    nextAt: active.length ? Math.min(...active.map((k) => beats.nextBeat(k, Date.now()))) : null,
    soundOn: st.soundOn !== false,
    analyticsOn: st.analyticsOn !== false,
    autostart: app.getLoginItemSettings().openAtLogin,
    visible: !!(win && !win.isDestroyed() && win.isVisible()),
    cache: cacheLabel(),
    update: updateInfo ? `有新版本 ${updateInfo.version}` : "检查更新…",
    hasUpdate: !!updateInfo,
    updateVersion: updateInfo ? updateInfo.version : "",
  };
}

function pushTrayState() {
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    trayMenuWin.webContents.send("tray:state", trayState());
  }
}

/** 贴着托盘图标弹：下方放得下就往下，放不下翻到上面（Windows 任务栏常在底部），
    两边都不够才夹在可视区里，不让它跑出屏幕 */
function placeTrayMenu() {
  if (!tray || !trayMenuWin || trayMenuWin.isDestroyed()) return;
  const tb = tray.getBounds();
  const wa = screen.getDisplayNearestPoint({ x: tb.x, y: tb.y }).workArea;
  const [w, h] = trayMenuWin.getSize();
  let x = Math.round(tb.x + tb.width / 2 - w / 2);
  x = Math.max(wa.x + 4, Math.min(x, wa.x + wa.width - w - 4));

  const below = wa.y + wa.height - (tb.y + tb.height);
  const above = tb.y - wa.y;
  let y;
  if (below >= h + 6) y = Math.round(tb.y + tb.height + 2);
  else if (above >= h + 6) y = Math.round(tb.y - h - 2);
  else y = Math.max(wa.y + 4, wa.y + wa.height - 4 - h);

  trayMenuWin.setBounds({ x, y, width: w, height: h });
}

function openTrayMenu(source = "tray") {
  // 点托盘图标关掉面板后，mouseup 还会补一个 click 事件；260ms 内的这一下算「关」
  if (Date.now() - trayClosedAt < 260) return;
  ta.track("tray_open", { source });
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    placeTrayMenu();
    trayMenuWin.show();
    trayMenuWin.focus();
    return;
  }
  trayMenuWin = new BrowserWindow({
    width: TRAY_W,
    height: 460,                     // 估值：页面报真实高度后立刻改
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,          // 第一次点就响应，不用先点活窗口
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  trayMenuWin.setAlwaysOnTop(true, "screen-saver");
  if (isMac) trayMenuWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  trayMenuWin.loadFile(path.join(__dirname, "..", "prototype", "tray-menu.html"));
  trayMenuWin.on("blur", () => closeTrayMenu());
  trayMenuWin.on("closed", () => { trayMenuWin = null; });
  // 兜底：页面脚本万一没报高度，300ms 后也照常弹出来（高度是估值，能看能用）
  setTimeout(() => {
    if (trayMenuWin && !trayMenuWin.isDestroyed() && !trayMenuWin.isVisible()) {
      placeTrayMenu();
      trayMenuWin.show();
      trayMenuWin.focus();
    }
  }, 300);
}

function closeTrayMenu() {
  if (!trayMenuWin || trayMenuWin.isDestroyed()) return;
  trayClosedAt = Date.now();
  trayMenuWin.close();
  trayMenuWin = null;
}

/** 状态变了刷一次：mac 上面板开着就推状态，Windows/Linux 上重建原生菜单 */
let trayBadged = null;          // 上次画的是「有红点」还是「没红点」，变了才重建图标
function refreshTrayMenus() {
  const badge = !!updateInfo;
  if (tray && badge !== trayBadged) {
    trayBadged = badge;
    tray.setImage(trayIcon(badge));
  }
  if (!isMac) tray?.setContextMenu(trayMenu());
  pushTrayState();
}

ipcMain.handle("tray:get-state", () => trayState());

ipcMain.on("tray:height", (_e, h) => {
  if (!trayMenuWin || trayMenuWin.isDestroyed()) return;
  const H = Math.min(820, Math.max(120, Math.round(Number(h) || 0)));
  const [w, cur] = trayMenuWin.getSize();
  if (cur !== H) {
    trayMenuWin.setSize(w, H);
    placeTrayMenu();
  }
  if (!trayMenuWin.isVisible()) {
    trayMenuWin.show();
    trayMenuWin.focus();
  }
});

ipcMain.on("tray:close", () => closeTrayMenu());

ipcMain.on("tray:act", (_e, msg) => {
  const { action, arg } = msg || {};
  const cmd = (c) => win?.webContents.send("pet:command", c);
  ta.track("tray_action", { action: String(action || "").slice(0, 30), arg: arg === undefined ? "" : String(arg).slice(0, 30) });

  switch (action) {
    case "weather": showWeather(true); break;
    case "say": cmd("say"); break;
    case "cheer": cmd("cheer"); break;
    case "fidget": cmd("fidget"); break;
    case "angry": cmd("angry"); break;
    case "size": applySize(arg); break;
    case "remind": {
      const now = new Set(Array.isArray(readState().reminders) ? readState().reminders : []);
      if (arg && arg.on) now.add(arg.key); else if (arg) now.delete(arg.key);
      writeState({ reminders: [...now] });
      cmd(`remind:${[...now].join(",")}`);
      broadcastState();
      scheduleReminders();
      break;
    }
    case "sound":
      writeState({ soundOn: !!arg });
      broadcastState();
      break;
    case "remind.test": cmd("remind:test"); break;
    case "remind.preview": previewTomorrow(); break;
    case "toggle": toggleVisible(); break;
    case "autostart":
      app.setLoginItemSettings({ openAtLogin: !!arg });
      break;
    case "analytics": {   /* 托盘里已去掉这行，留着兜住旧版面板的点击 */
      const on = !!arg;
      writeState({ analyticsOn: on });
      ta.setEnabled(on);
      broadcastState();
      break;
    }
    case "cache":
      (async () => {
        const freed = await clearCaches("tray");
        notifyCleaned(freed);
        pushTrayState();
      })();
      break;
    // 下面几个会开新窗口 / 退出：窗口一出来面板自己就失焦了，不用手动关
    case "settings.weather": openSettings({ only: "weather" }); return;
    case "update": openUpdateWin({ check: true }); return;
    case "diag": showDiag(); return;
    case "dragtest": dragStress(); return;
    case "quit": quitting = true; app.quit(); return;
    default: break;
  }
  pushTrayState();
});

/* ---------- 拖动压测：把「往上拖 12 次」这个动作在进程内重放一遍 ----------
   用户报的现象是「往上拖七八次以后慢慢没高度」，靠人手一次一次点很难对账，
   所以做成一条菜单：程序自己按真实路径跑 12 轮「拖到顶 → 松手 → 落回地面」，
   每轮记下窗口宽高/位置/基准尺寸，最后写到桌面 bubu-dragtest.txt。
   如果窗口真的在掉高度，这份表里第 N 轮的数字会明显小于第 1 轮。 */
let stressRunning = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function dragStress() {
  if (!win || win.isDestroyed() || stressRunning) return;
  stressRunning = true;
  const log = [];
  const rec = (tag) => {
    if (!win || win.isDestroyed()) return;
    const g = win.getBounds();
    const base = sizeBase ? `${sizeBase.width}x${sizeBase.height}` : "null";
    const want = windowSize(SIZES[sizeKeyNow] || SIZES.m);
    log.push(`${String(tag).padEnd(9)} 窗口 ${String(g.width + "x" + g.height).padEnd(9)}`
      + ` @${g.x},${g.y}\t基准 ${String(base).padEnd(9)} 应为 ${want.width}x${want.height}`);
  };
  try {
    stopPhysLoop();
    dragOffset = null;
    await sleep(260);
    rec("起点");
    const b0 = bounds();
    for (let i = 1; i <= 12; i++) {
      /* 按真实拖动路径走：dragOffset 有值 = 「握着」，这段自检不纠尺寸；
         每帧 40px、16ms 一帧，和 60Hz 轮询一致。 */
      dragOffset = { x: 0, y: 0 };
      let y = win.getPosition()[1];
      let guard = 0;
      while (y > b0.y && guard++ < 200) {
        y = Math.max(b0.y, y - 40);
        safePos(win.getPosition()[0], y, false);
        await sleep(16);
      }
      rec(`拖到顶#${i}`);
      await sleep(80);
      dragOffset = null;
      launchPhysics(0, 0);              // 松手 → 重力落地 → 落定后 settle 对账
      await sleep(1200);
      rec(`落地#${i}`);
      await sleep(150);
    }
    rec("结束");
  } catch (e) {
    log.push(`压测中断：${e && e.message}`);
  }
  stressRunning = false;
  try {
    const want = windowSize(SIZES[sizeKeyNow] || SIZES.m);
    const tail = (() => {
      try {
        return fs.readFileSync(path.join(app.getPath("userData"), "drag.log"), "utf8")
          .trim().split("\n").slice(-25);
      } catch { return ["(没有 drag.log)"]; }
    })();
    const out = path.join(app.getPath("desktop"), "bubu-dragtest.txt");
    fs.writeFileSync(out, "\uFEFF" + [
      `我的卜卜 ${appVersion()}   拖动压测（12 轮：拖到顶 → 松手 → 落地）`,
      `时间 ${new Date().toLocaleString()}   平台 ${process.platform}   尺寸档 ${sizeKeyNow}`,
      `应为 ${want.width}x${want.height}   FLOOR_MARGIN=${PHYS.FLOOR_MARGIN}`,
      "",
      ...log,
      "",
      "---- drag.log 尾部（几何自检记录在这里）----",
      ...tail,
    ].join("\r\n"), "utf8");
    shell.openPath(out);
  } catch (e) {
    console.warn("[dragtest] 写不出来", e && e.message);
  }
}

function buildTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("我的卜卜");
  if (isMac) {
    // 不挂原生菜单，左右键都开自绘面板
    tray.on("click", () => openTrayMenu());
    tray.on("right-click", () => openTrayMenu());
  } else {
    // Windows 也用同一块自绘面板：原生菜单里塞不下「有新版本」红点/缓存占用这些
    tray.on("click", () => openTrayMenu());
    tray.on("right-click", () => openTrayMenu());
    tray.on("double-click", () => toggleVisible());
  }
}

function toggleVisible() {
  if (!win) return createWindow();
  if (win.isVisible()) win.hide();
  else { win.showInactive(); win.setAlwaysOnTop(true, "screen-saver"); }
}

/* ---------- IPC ---------- */
ipcMain.on("pet:ignore", (_e, shouldIgnore) => {
  if (!win) return;
  if (dragOffset) return;            // 拖动途中不许开穿透，否则松手事件会丢
  if (shouldIgnore === ignoring) return;
  ignoring = shouldIgnore;
  win.setIgnoreMouseEvents(!!shouldIgnore, { forward: true });
});

/* ---------- 顶部：窗口被菜单栏钳住之后，宠物在窗口里继续往上走 ----------
   macOS 不让窗口越过菜单栏（y 设负数会被系统推回来），所以「拖到顶」以前做的是
   磁吸 + 整只换布局，手感像被吸住。现在改成：窗口照旧钳在 workArea.y，
   多出来的那一段拖动量转成窗口内部的位移发给页面（shift），宠物 1:1 跟手往上走，
   直到叶子贴住菜单栏为止。没有磁吸、没有跳变、也不会「拖到一半拖不动」。 */
function maxShift() {                       // 画布能在窗口里上移的上限 = 头顶透明带 + 气泡位
  if (!win || win.isDestroyed()) return 0;
  /* Windows 上这个必须为 0。mac 的 workArea.y 是菜单栏下沿（约 25），窗口顶被系统钳在那儿，
     想让宠物「顶到菜单栏底下」只能靠窗口内部位移；Windows 的 workArea.y 就是屏幕最上沿、
     窗口已经贴在天花板上，再让画布在窗口里往上走就是把宠物往屏幕外推 ——
     拖到顶部时看着「越拖越矮」，可点的范围也跟着缩，松手往下拖又会整体跳一下。 */
  if (isWin) return 0;
  const [, h] = win.getSize();
  const petH = h - BUBBLE_ROOM;
  /* = 宠物头顶那段透明带（画布 89/420）+ 上面一整块气泡位。
     顶到这个数时，宠物「看得见的头顶」正好贴在窗口顶上 —— 再多就把头切掉了。 */
  return Math.max(0, h - petH - 6 + Math.round((petH * 89) / 420));
}
/* 「虚拟窗口位置」= 窗口 y 减掉窗口内位移，也就是宠物在屏幕上真正所处的那一格位置。
   拖动和物理都按这个坐标算，窗口顶撞到菜单栏之后就只涨 shift、不长 y，
   这样宠物在屏幕上是 1:1 跟手的，松手/落地时 shift 又自然归零，中间不会有跳变。 */
function virtualY() {
  if (!win || win.isDestroyed()) return 0;
  return win.getPosition()[1] - viewShift;
}

function setShift(px) {
  const v = Math.max(0, Math.min(Math.round(px), maxShift()));
  if (v === viewShift) return;
  viewShift = v;
  if (win && !win.isDestroyed()) win.webContents.send("pet:command", `shift:${v}`);
}

/* ---------- 拖动：主进程按光标 60Hz 轮询，不靠页面的 pointermove ----------
   以前窗口位置是「页面每来一个 pointermove 就发一条 IPC」驱动的，Windows 上有两个硬伤：

   1) 每次 setPosition 都可能让系统发 WM_CAPTURECHANGED，Chromium 借机把指针捕获丢掉，
      页面随即收到 lostpointercapture —— 以前那玩意儿被当成「松手」直接收尾，于是
      拖到一半卜卜忽然掉下去：位置变低、能抓的范围跟着往下移、最后贴到屏幕最底下。
      （这是「拖着一会自己高度就变低」最可能的原因，抓起来的那一下也会因为
       setIgnoreMouseEvents 同样丢一次捕获。）
   2) IPC 一来一回差一帧，鼠标一快窗口就追不上，看着一蹦一蹦。

   现在页面只负责「抓起了 / 松开了」两件事，位置全由主进程按光标轮询算，1:1 跟手：
   丢捕获、丢 pointermove 都不影响跟手，只有真松手（pointerup / buttons=0）才收尾。 */
let dragPoll = null;
let dragLastC = null;

function dragTarget(c) {
  const b = bounds();
  let nx = Math.round(c.x - dragOffset.x);
  let ny = Math.round(c.y - dragOffset.y);      // 虚拟位置：宠物该在的窗口高度
  nx = Math.max(b.x, Math.min(nx, b.maxX));
  ny = Math.max(b.y, Math.min(ny, b.maxY - PHYS.FLOOR_MARGIN));
  // 快贴边时吸过去
  const snap = PHYS.SNAP;
  if (nx <= b.x + snap) nx = b.x;
  if (nx >= b.maxX - snap) nx = b.maxX;
  if (ny >= b.maxY - PHYS.FLOOR_MARGIN - snap) ny = b.maxY - PHYS.FLOOR_MARGIN;
  return { nx, ny };
}

function dragTick(cIn) {
  if (!win || win.isDestroyed() || !dragOffset) return;
  const c = cIn || screen.getCursorScreenPoint();
  if (!cIn && dragLastC && c.x === dragLastC.x && c.y === dragLastC.y) return;  // 没动就别折腾窗口
  const now = Date.now();
  if (dragLastC) {
    const dt = now - dragLastC.t;
    if (dt > 0 && dt < 120) {
      const ivx = (c.x - dragLastC.x) * 1000 / dt;
      const ivy = (c.y - dragLastC.y) * 1000 / dt;
      if (dragVel == null) dragVel = { vx: ivx, vy: ivy };
      else {
        dragVel.vx = dragVel.vx * 0.55 + ivx * 0.45;
        dragVel.vy = dragVel.vy * 0.55 + ivy * 0.45;
      }
    }
  }
  dragLastC = { x: c.x, y: c.y, t: now };
  const { nx, ny } = dragTarget(c);
  safePos(nx, ny, false);
  setShift(ny - Math.round(c.y - dragOffset.y));
  checkSizeWhileDrag();
}

function startDragPoll() {
  stopDragPoll();
  dragLastC = null;
  dragPoll = setInterval(dragTick, 1000 / 60);
}
function stopDragPoll() {
  clearInterval(dragPoll);
  dragPoll = null;
  dragLastC = null;
}

ipcMain.on("pet:drag-start", (_e, pt) => {
  if (!win) return;
  stopPhysLoop();                 // 抓住就停下所有飞行
  dragVel = null;                 // 每次重新抓都清零，别沿用上一次拖动留下的速度
  const c = screen.getCursorScreenPoint();
  /* 上次要是拖到顶上留下了内部位移，先把它还原成真实位置再抓 ——
     否则抓起来的一瞬间宠物会从窗口顶「掉」回窗口底，看着像抽了一下。 */
  if (viewShift > 0) {
    const [x0, y0] = win.getPosition();
    win.setPosition(x0, Math.round(y0 - viewShift));
    setShift(0);
  }
  enforceGeometry("drag-start");
  dragSizeAt = 0;             // 每次重新抓都归零，进拖动就先量一次
  const [wx] = win.getPosition();
  dragOffset = { x: c.x - wx, y: c.y - virtualY() };
  lastDragPoint = { x: c.x, y: c.y, t: Date.now() };
  /* 只在「真的在穿透」时才去改窗口样式。Electron 每次调用 setIgnoreMouseEvents 都会碰
     SetWindowLong / SetLayeredWindowAttributes，Windows 借这个机会把鼠标捕获重置掉。 */
  if (ignoring !== false) {
    ignoring = false;
    win.setIgnoreMouseEvents(false);
  }
  startDragPoll();
  logDrag("start");
});

/* 页面还会发 drag-move，但位置已经由轮询驱动 —— 这里只当「这一帧立刻对一次」的提示。
   不用事件里的 screenX/screenY：某些环境（远程桌面、DPR 非整数的屏）报的是物理像素，
   拿来做位置会让卜卜一下蹿出去几十上百像素，反而更乱。 */
ipcMain.on("pet:drag-move", () => {
  if (!win || !dragOffset) return;
  dragTick();
});

ipcMain.on("pet:drag-end", () => {
  if (!dragOffset) return;           // 重复收尾（正常松手 + 兜底）只认第一次
  dragTick();                        // 补最后一帧
  stopDragPoll();
  const v = dragVel || { vx: 0, vy: 0 };
  dragVel = null;
  dragOffset = null;
  lastDragPoint = null;
  if (!win) return;

  const b = bounds();
  const [wx] = win.getPosition();
  logDrag("end");
  ta.track("pet_drag", {
    place: wx <= b.x + PHYS.SNAP ? "left" : wx >= b.maxX - PHYS.SNAP ? "right" : "free",
    at_top: viewShift > 0,
    x_pct: Math.round(((wx - b.x) / Math.max(1, b.maxX - b.x)) * 100),
    vy: Math.round(v.vy || 0),
  });
  /* 松手时贴着左右边就吸住 —— 贴着墙挂着，哪怕已经顶到菜单栏也不掉（往下贴着墙
     蹭的时候也一样挂着）。不贴边才交给重力。 */
  if (wx <= b.x + PHYS.SNAP) {
    stickTo(-1);
  } else if (wx >= b.maxX - PHYS.SNAP) {
    stickTo(1);
  } else {
    launchPhysics(v.vx, v.vy);
  }
});

/* 吸到左右边：短距离滑过去，眼神也跟上 */
function stickTo(side) {
  if (!win) return;
  const b = bounds();
  const [fx, fy] = win.getPosition();
  const tx = side < 0 ? b.x : b.maxX;
  kick({ syv: 0, sxv: 0, sx: 1, sy: 1 }, 0.75);
  win.webContents.send("pet:command", `stick:${side}`);

  const start = Date.now();
  const dur = 170;
  const t = setInterval(() => {
    if (!win || win.isDestroyed()) { clearInterval(t); return; }
    const f = Math.min(1, (Date.now() - start) / dur);
    const ease = 1 - Math.pow(1 - f, 1.7);
    safePos(Math.round(fx + (tx - fx) * ease), fy, false);
    if (f >= 1) { clearInterval(t); savePos(); setTimeout(() => enforceGeometry("stick-settle"), 200); }
  }, 1000 / 60);
}

ipcMain.on("pet:size-changed", (_e, petW) => {
  // 渲染层自己换了尺寸（托盘以外的情况），窗口跟着走
  if (!win) return;
  const key = Object.keys(SIZES).find((k) => SIZES[k] === petW);
  if (key) applySize(key);
});

/* ---------- 设置页 IPC ---------- */
ipcMain.on("settings:open", () => openSettings());
// 长按卜卜 = 打开状态栏那份列表（PC 上不再有单独的一页设置界面）
ipcMain.on("pet:open-menu", () => openTrayMenu("long_press"));
ipcMain.on("settings:close", () => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close(); });

ipcMain.handle("settings:get-state", () => statePayload());

ipcMain.on("settings:set-size", (_e, key) => { if (SIZES[key]) applySize(key); });

ipcMain.on("settings:set-autostart", (_e, on) => {
  app.setLoginItemSettings({ openAtLogin: !!on });
  ta.track("switch_change", { key: "autostart", on: !!on });
  broadcastState();
  refreshTrayMenus();
});

ipcMain.on("settings:set-reminders", (_e, keys) => {
  const clean = (Array.isArray(keys) ? keys : []).filter((k) => EVERY[k]);
  ta.track("switch_change", { key: "reminders", on: clean.length > 0, count: clean.length, list: clean.join(",") });
  writeState({ reminders: clean });
  win?.webContents.send("pet:command", `remind:${clean.join(",")}`);
  scheduleReminders();
  broadcastState();
  refreshTrayMenus();
});

ipcMain.on("settings:set-sound", (_e, on) => {
  ta.track("switch_change", { key: "sound", on: !!on });
  writeState({ soundOn: !!on });
  broadcastState();          // 渲染层从 state 里读 soundOn，不用单独发指令
  refreshTrayMenus();
});

ipcMain.on("settings:set-weather", (_e, on) => {
  ta.track("switch_change", { key: "weather", on: !!on });
  writeState({ weatherOn: !!on });
  broadcastState();
  // 刚打开就立刻拉一次，别让人对着空卡片等
  if (!!on) showWeather(false);
});

ipcMain.on("settings:refresh-weather", (_e, force) => {
  weatherForSettings(!!force);
});

/* 匿名统计开关（设置页和托盘菜单同一份状态） */
ipcMain.on("settings:set-analytics", (_e, on) => {
  writeState({ analyticsOn: !!on });
  ta.setEnabled(!!on);
  broadcastState();
  refreshTrayMenus();
});

/* 桌宠窗口里的小动作（点了几下、生气、念歌词）自己报不上来，走这里转给统计 */
ipcMain.on("pet:track", (_e, name, props) => {
  if (typeof name !== "string" || !name) return;
  const ok = props && typeof props === "object" ? props : {};
  ta.track(name.slice(0, 40), ok);
});

ipcMain.on("settings:command", (_e, cmd) => {
  if (typeof cmd === "string") win?.webContents.send("pet:command", cmd);
});

/* ---------- 更新窗口 IPC ---------- */
ipcMain.handle("update:get-state", () => updateState);
ipcMain.on("update:check", () => checkUpdate({ manual: true, ui: true }));
ipcMain.on("update:start", () => downloadUpdate());
ipcMain.on("update:close", () => { if (updateWin && !updateWin.isDestroyed()) updateWin.close(); });
// 页面量完内容报个高度过来：窗口高度跟着内容走，不多留空白也不出滚动条
ipcMain.on("update:height", (_e, h) => {
  if (!updateWin || updateWin.isDestroyed()) return;
  const H = Math.min(600, Math.max(300, Math.round(Number(h) || UPDATE_H)));
  const [w, cur] = updateWin.getContentSize();
  if (cur !== H) updateWin.setContentSize(w, H);
});

/* ---------- 生命周期 ---------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) createWindow();
    win.showInactive();
  });

/* 运行时把自己压成「后台/配件应用」：Dock 不出图标。
   注意这跟「启动台能不能看到」是两件事 —— 启动台只看 Info.plist 里有没有 LSUIElement，
   这里改的是运行时策略，随便怎么切都不会把启动台里的条目弄没。 */
function goAccessory() {
  if (!isMac) return;
  try { app.dock?.hide(); } catch { /* 尽力 */ }
  try { app.setActivationPolicy?.("accessory"); } catch { /* 老版本 Electron 没这个 API */ }
  if (process.env.PET_TRACE_DOCK) {
    console.log("[dock] hide called, obj =", !!app.dock,
      "visible =", app.dock?.isVisible?.() ?? "n/a",
      "policy =", app.getActivationPolicy?.() ?? "n/a", Date.now());
  }
}

let dockGuard = null;
let flushStarted = false;   // 退出时只跑一次统计 flush，避免 app.quit() 自我循环
/** 从启动台 / open -a 启动时，LaunchServices 会在 App 起来之后又把它设回前台应用，
    Dock 里就冒出卜卜图标。单次 hide 和补两刀都会被覆盖，所以按 1 秒一次自检
    isVisible，压到真的隐藏为止（最多 12 秒），成功就立刻停，不留常驻定时器。 */
function keepAccessory() {
  if (!isMac) return;
  goAccessory();
  clearInterval(dockGuard);
  let tries = 0;
  dockGuard = setInterval(() => {
    tries++;
    const visible = app.dock?.isVisible?.();
    if (visible === false || tries >= 12) {
      clearInterval(dockGuard);
      dockGuard = null;
      if (process.env.PET_TRACE_DOCK) console.log("[dock] settled, tries =", tries, "visible =", visible);
      return;
    }
    goAccessory();
  }, 1000);
}

app.whenReady().then(() => {
  keepAccessory();
  app.on("did-become-active", goAccessory);   // 每次被激活再压一次，防后来被改回去
  // Windows 会带一条默认菜单栏（File / Edit …），点 Alt 就冒出来，跟桌宠不搭
  if (isWin) Menu.setApplicationMenu(null);
  // 通知归属：不设这个，Windows 的 toast 没有身份，天气/更新提醒有时候干脆不弹。
  // 用 exe 自己的路径当 AUMID，不需要额外注册开始菜单快捷方式。
  if (isWin) { try { app.setAppUserModelId(process.execPath); } catch { /* 老系统没有就算了 */ } }
  checkPendingUpdate();        // 上次更新装成没装成，这次启动才算得出来
  refreshCacheSize();          // 实测一遍走盘 1ms 都不到，先量好再建托盘，菜单里数字才是真的
    /* 使用统计先起：appId 没填（electron/ta-config.json）就整个模块静默，
       后面所有 ta.track 都是空调用，不产生任何网络请求。 */
    {
      const disp = screen.getPrimaryDisplay();
      ta.init({
        dir: app.getPath("userData"),
        version: appVersion(),
        platform: process.platform,
        arch: process.arch,
        locale: app.getLocale(),
        screenW: disp.size.width,     // 物理分辨率，不是 workArea：菜单栏/Dock 不该影响这个数
        screenH: disp.size.height,
        analyticsOn: readState().analyticsOn !== false,
      });
    }
    createWindow();
    buildTray();
    // 自测钩子：把发给桌宠窗口的指令打印出来，用来验证「点开关不会顺手弹提醒」
    if (process.env.PET_CMDS && win) {
      const origSend = win.webContents.send.bind(win.webContents);
      win.webContents.send = (channel, ...args) => {
        if (channel === "pet:command") console.log("PET_CMD", args[0]);
        return origSend(channel, ...args);
      };
    }
    scheduleReminders();
    scheduleTomorrowReport();
    watchDailyWeather();          // 每天第一次亮屏时挂天气
    startCacheGuard();
    startUpdateCheck();
    // 自测入口：PET_UPDATE_OPEN=1 启动就把更新窗口叫出来（顺便触发一次检查）
    if (process.env.PET_UPDATE_OPEN) setTimeout(() => openUpdateWin({ check: true }), 2500);
    // 自测入口：PET_TRAY_OPEN=1 直接弹状态栏面板；PET_TRAY_SHOT 给张截图
    // PET_TRAY_JS 可以注入一句脚本（比如点开「定时提醒」分组）看展开态
    if (process.env.PET_TRAY_OPEN) {
      setTimeout(async () => {
        openTrayMenu();
        console.log("TRAY_OPENED");
        await new Promise((r) => setTimeout(r, 900));
        if (process.env.PET_TRAY_JS && trayMenuWin) {
          try {
            const r = await trayMenuWin.webContents.executeJavaScript(process.env.PET_TRAY_JS);
            console.log("TRAY_JS_RESULT", JSON.stringify(r));
          } catch (e) { console.error("TRAY_JS_ERROR", e.message); }
          await new Promise((r) => setTimeout(r, 400));
        }
        console.log("TRAY_STATE", JSON.stringify(trayState()));
        console.log("TRAY_BOUNDS", JSON.stringify(trayMenuWin ? trayMenuWin.getBounds() : null));
        if (process.env.PET_TRAY_SHOT && trayMenuWin) {
          const img = await trayMenuWin.webContents.capturePage();
          fs.writeFileSync(process.env.PET_TRAY_SHOT, img.toPNG());
        }
        if (process.env.PET_TRAY_BLUR) {
          trayMenuWin && trayMenuWin.blur();      // 模拟点到菜单外面
          await new Promise((r) => setTimeout(r, 400));
          console.log("TRAY_AFTER_BLUR", trayMenuWin ? "still-open" : "closed");
        }
        if (process.env.PET_HOLD_MS) {
          await new Promise((r) => setTimeout(r, Number(process.env.PET_HOLD_MS) || 0));
        }
        quitting = true;
        app.quit();
      }, 2500);
    }
    globalShortcut.register("CommandOrControl+Alt+B", toggleVisible);
    app.on("activate", () => { if (!win) createWindow(); });
  });

  app.on("window-all-closed", () => {
    if (!isMac || quitting) app.quit();
  });

  app.on("before-quit", (e) => {
    quitting = true;
    clearInterval(remindTimer);
    clearInterval(cleanTimer);
    clearInterval(memTimer);
    clearInterval(updateTimer);
    clearTimeout(tomorrowTimer);
    /* 统计最后一批得在退出前发出去：主进程一退，没发完的请求直接断。
       最多等 1.2 秒，网络不顺也不拖住退出；发不出去的留在 ta-queue.jsonl 下次补。 */
    if (ta.enabled && !flushStarted) {
      flushStarted = true;
      e.preventDefault();
      ta.close(1200).finally(() => app.quit());
    }
  });
  app.on("will-quit", () => globalShortcut.unregisterAll());
}
