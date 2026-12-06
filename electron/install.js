/* ===== 卜卜桌宠 · 从 dmg 自动装到「应用程序」 =====
   为什么能自动装：dmg 里那个 .app 是完整包，只要把它放到 /Applications 覆盖旧的就行。
   Squirrel 那套自动更新要正式签名，我们用的是 ad-hoc 签名，所以自己动手：
     挂载 dmg → ditto 拷到暂存目录 → 旧包挪开 → 新的就位 → 失败回滚 → 卸载 dmg
   全程有一层回滚：新包没拷成 / 换位失败，就把旧包原样放回去，绝不留半个空目录。

   拷完还要 `xattr -dr com.apple.quarantine`：包是我们从网络下载的，某些系统会给文件
   打隔离标记，不清掉的话新版本第一次启动会被拦一句"无法验证开发者"。

   这台机器 /Applications 是 admin 组可写的，普通用户直接能拷；拷不进去就老实返回
   manual，让主进程退回到"打开 dmg + 访达里拖一下"的老路，不硬来。
*/

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

/** 跑一条命令，永不 reject（拿 code 判断），stderr 截断到 400 字够看原因 */
function run(cmd, args, timeout = 120_000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
        stdout: String(stdout || ""),
        stderr: String(stderr || "").slice(0, 400),
      });
    });
  });
}

/** 挂载 dmg 到我们指定的空目录（-nobrowse 不弹访达窗口） */
async function mountDmg(dmg, mountpoint) {
  fs.mkdirSync(mountpoint, { recursive: true });
  const r = await run("hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen",
    "-mountpoint", mountpoint, dmg]);
  if (r.code !== 0) {
    // 挂载失败时目录是我们刚建的，得自己收拾，不然 /tmp 里会攒一堆空壳
    try { fs.rmSync(mountpoint, { recursive: true, force: true }); } catch { /* 尽力 */ }
    throw new Error(`挂载失败：${(r.stderr || "").trim() || "hdiutil 返回 " + r.code}`);
  }
  return mountpoint;
}

async function unmount(mountpoint) {
  if (!mountpoint) return;
  await run("hdiutil", ["detach", mountpoint, "-quiet"], 30_000);
  try { fs.rmSync(mountpoint, { recursive: true, force: true }); } catch { /* 卷还占着就算了 */ }
}

/** dmg 里那个 .app（正常只有一个） */
function findApp(dir) {
  const names = fs.readdirSync(dir).filter((n) => n.endsWith(".app"));
  if (!names.length) return null;
  return path.join(dir, names[0]);
}

/** 包是不是完整的（没有可执行文件就说明拷坏了，别拿去覆盖好包） */
function isValidApp(p) {
  try {
    const macos = path.join(p, "Contents", "MacOS");
    return fs.existsSync(path.join(p, "Contents", "Info.plist"))
      && fs.readdirSync(macos).length > 0;
  } catch {
    return false;
  }
}

/** 读 Info.plist 里某个键（用 PlistBuddy，不自己解析 plist） */
async function plistValue(plist, key) {
  const r = await run("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist], 10_000);
  return r.code === 0 ? r.stdout.trim() : "";
}

/** /Applications 里「同一个 App、但装在别的文件名下」的旧包。
    0.3.11 之前包叫 BubuPet.app，现在叫「我的卜卜.app」；不处理的话升级后会并排
    两个卜卜，用户也不知道点哪个。所以按 bundle id 认亲，装完把老名字的收走。 */
async function sameBundleApps(appsDir, bundleId, exceptName) {
  if (!bundleId) return [];
  let names = [];
  try { names = fs.readdirSync(appsDir).filter((n) => n.endsWith(".app")); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (n === exceptName) continue;
    const p = path.join(appsDir, n);
    const id = await plistValue(path.join(p, "Contents", "Info.plist"), "CFBundleIdentifier");
    if (id === bundleId) out.push(p);
  }
  return out;
}

/** 删一个 .app 目录：先 fs，删不干净再上 rm -rf。
    .app 里有成千上万个小文件，fs.rmSync 偶尔会在某个子项上抛 EPERM 就整棵停下，
    /Applications 里就会留下几百兆的隐藏备份（实测踩过）。 */
async function removeDir(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 下面用 shell 再试 */ }
  if (!fs.existsSync(p)) return true;
  await run("rm", ["-rf", p], 60_000);
  return !fs.existsSync(p);
}

/** 把 src 装成 /Applications/<name>。返回 { ok, target, method, error } */
async function installApp(src, appName) {
  const appsDir = "/Applications";
  const name = appName || path.basename(src);
  const target = path.join(appsDir, name);
  const stamp = `${Date.now()}`;
  const staging = path.join(appsDir, `.${name}.new-${stamp}`);
  const backup = path.join(appsDir, `.${name}.old-${stamp}`);

  // 有些机器 /Applications 只有 root 能写，先探一下，别拷到一半失败
  try { fs.accessSync(appsDir, fs.constants.W_OK); }
  catch { return { ok: false, method: "manual", error: "没有写 /Applications 的权限" }; }

  const bundleId = await plistValue(path.join(src, "Contents", "Info.plist"), "CFBundleIdentifier");
  const legacy = await sameBundleApps(appsDir, bundleId, name);
  const movedLegacy = [];      // [旧路径, 备份路径]

  let moved = false;
  try {
    const cp = await run("ditto", [src, staging], 600_000);
    if (cp.code !== 0 || !isValidApp(staging)) {
      throw new Error(`拷贝失败${cp.stderr ? "：" + cp.stderr : ""}`);
    }
    if (fs.existsSync(target)) {
      fs.renameSync(target, backup);
      moved = true;
    }
    // 老名字的包先挪到隐藏备份名，安装成功再一起删；失败要放回去
    for (let i = 0; i < legacy.length; i++) {
      const b = path.join(appsDir, `.${path.basename(legacy[i])}.old-${stamp}-${i}`);
      try {
        fs.renameSync(legacy[i], b);
        movedLegacy.push([legacy[i], b]);
      } catch { /* 挪不动就留着，至少新包能装 */ }
    }
    fs.renameSync(staging, target);
    // 隔离标记：留着的话新版第一次开会被 Gatekeeper 拦
    // 顺手清掉其它扩展属性（ditto 会把 com.apple.provenance 之类一起搬过去，
    // 有它们在 codesign --verify --strict 会报「碎屑不允许」，个别启动台类 App 会因此不收这个包）
    await run("xattr", ["-dr", "com.apple.quarantine", target], 20_000);
    await run("xattr", ["-cr", target], 20_000);
    if (moved) await removeDir(backup);
    for (const [, b] of movedLegacy) await removeDir(b);
    return { ok: true, method: "auto", target };
  } catch (e) {
    // 回滚：把旧包放回去，暂存目录清掉
    try { if (!fs.existsSync(target) && moved) fs.renameSync(backup, target); } catch { /* 尽力 */ }
    for (const [oldP, b] of movedLegacy) {
      try { if (!fs.existsSync(oldP)) fs.renameSync(b, oldP); } catch { /* 尽力 */ }
    }
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 尽力 */ }
    return { ok: false, method: "manual", target, error: (e && e.message) || "安装失败" };
  }
}

/**
 * 完整流程：挂载 → 找到 .app → 拷进 /Applications → 卸载
 * dry=true 只挂载看一眼（自测用），不动 /Applications
 */
async function installFromDmg(dmg, { dry = false, appName } = {}) {
  if (process.platform !== "darwin") return { ok: false, method: "manual", error: "只支持 macOS" };
  if (!fs.existsSync(dmg)) return { ok: false, method: "manual", error: "更新包不见了" };

  const mountpoint = path.join(os.tmpdir(), `bubu-dmg-${Date.now()}`);
  let mounted = false;
  try {
    await mountDmg(dmg, mountpoint);
    mounted = true;
    const src = findApp(mountpoint);
    if (!src || !isValidApp(src)) return { ok: false, method: "manual", error: "更新包里没找到完整的卜卜" };
    if (dry) return { ok: true, method: "dry", target: src };
    // 默认沿用包里 .app 的文件名（现在是「我的卜卜.app」），改名也不用改这里
    return await installApp(src, appName || path.basename(src));
  } catch (e) {
    return { ok: false, method: "manual", error: (e && e.message) || "安装失败" };
  } finally {
    if (mounted) await unmount(mountpoint);
    else { try { fs.rmSync(mountpoint, { recursive: true, force: true }); } catch { /* 尽力 */ } }
  }
}

module.exports = {
  run, mountDmg, unmount, findApp, isValidApp, plistValue, sameBundleApps, installApp, installFromDmg,
};
