/* ===== 卜卜桌宠 · Windows 自动更新（跑 NSIS 安装包，静默装完再拉起来） =====
   流程：
     下载 setup.exe → 校验 sha256 → 直接起 setup.exe /S（detached）
     → 主进程退出 → 安装器 taskkill 掉残留、覆盖文件、装完由安装器自己 Exec 新版
     → 新版起来后核对版本号（见 main.js 的 pendingUpdate）

   为什么不起 cmd：0.3.25 之前是 `cmd /c "setup.exe /S && ping && start app"`。
   这条命令行里有三对引号外加 && 和 >，正好踩中 cmd /c 的解析规则（首字符是引号、
   又含特殊字符时，它只把最外层那一对引号剥掉），于是首尾各啃掉一个引号，
   剩下的串谁的看不懂 —— 安装器根本没起来，App 却已经说了「装好了」然后退出。
   现在改成 spawn(setup, ["/S"])：Node 走 CreateProcess 直接传参数，不过 shell，
   没有引号和代码页这一层，路径多怪都不怕。
   「装完再启动」的活儿也交给安装器自己干（installer.nsi 里 ${If} ${Silent} → Exec），
   它最清楚最后装到哪、装没装成。

   便携版（zip 解压的那种）没有安装器，这里返回 manual，让主进程退回「打开文件夹
   让用户自己换」的老路，不硬来。 */

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

/** 当前 exe 所在目录就是安装目录（安装版和便携版都成立） */
function installDir() {
  return path.dirname(process.execPath);
}

/** 是不是便携版：便携版目录里没有 uninstall.exe */
function isPortable() {
  try {
    return !fs.existsSync(path.join(installDir(), "uninstall.exe"));
  } catch {
    return true;
  }
}

/** 静默安装 + 装完重启。返回 { ok, method, error, target }，和 mac 那边保持同一套形状
    opts.log(line) 是调用方塞进来的日志（写到 userData/update.log），排查用 */
async function installSilently(setup, { dry = false, log = () => {} } = {}) {
  if (process.platform !== "win32") return { ok: false, method: "manual", error: "只支持 Windows" };
  if (!fs.existsSync(setup)) return { ok: false, method: "manual", error: "更新包不见了" };

  const target = process.execPath;
  const sizeMB = (() => {
    try { return Math.round(fs.statSync(setup).size / 1048576 * 10) / 10; } catch { return 0; }
  })();
  log(`安装包 ${setup}（${sizeMB} MB）`);
  log(`安装目录 ${installDir()}　便携版=${isPortable()}`);

  if (dry) return { ok: true, method: "dry", target };

  if (isPortable()) {
    // 便携版没有安装器流程，不能静默替换自己：直接让用户手动换
    log("便携版，不走静默安装");
    return { ok: false, method: "manual", error: "这个是便携版，得手动换一下文件" };
  }

  try {
    const p = spawn(setup, ["/S"], { detached: true, stdio: "ignore", windowsHide: true });
    p.on("error", (e) => log(`spawn 失败：${(e && e.message) || e}`));
    p.on("exit", (code, sig) => log(`安装器退出 code=${code} sig=${sig || ""}`));
    p.unref();
    log(`已启动安装器 /S（pid ${p.pid}），主程序准备退出`);
    return { ok: true, method: "auto", target, error: "" };
  } catch (e) {
    log(`起不来安装器：${(e && e.message) || e}`);
    return { ok: false, method: "manual", error: (e && e.message) || "起不来安装器" };
  }
}

module.exports = { installSilently, installDir, isPortable };
