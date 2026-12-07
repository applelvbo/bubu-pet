/* ===== 卜卜桌宠 · Windows 自动更新（跑 NSIS 安装包，静默装完再拉起来） =====
   流程：
     下载 setup.exe → 校验 sha256 → 起一条 detached 的 cmd：
       setup.exe /S   （静默安装，安装器自己会 taskkill 掉正在跑的 BubuPet.exe）
       ping 等两秒     （等文件落完）
       start "" "BubuPet.exe"（把新版拉起来）
     主进程随即退出，cmd 继承下来的进程不受影响。

   为什么用 cmd 而不是 Node 的 spawn 链：Node 进程一退，子进程会被一起带走；
   cmd 是 detached 起的，退出后仍然活着，正好用来「装完再启动」。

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

/** 静默安装 + 装完重启。返回 { ok, method, error, target }，和 mac 那边保持同一套形状 */
async function installSilently(setup, { dry = false } = {}) {
  if (process.platform !== "win32") return { ok: false, method: "manual", error: "只支持 Windows" };
  if (!fs.existsSync(setup)) return { ok: false, method: "manual", error: "更新包不见了" };

  const target = process.execPath;
  if (dry) return { ok: true, method: "dry", target };

  if (isPortable()) {
    // 便携版没有安装器流程，不能静默替换自己：直接让用户手动换
    return { ok: false, method: "manual", error: "这个是便携版，得手动换一下文件" };
  }

  try {
    // /S 静默；ping 只是拖时间（timeout 命令在没有控制台时会直接报错）
    const cmd = `"${setup}" /S && ping -n 3 127.0.0.1 >nul && start "" "${target}"`;
    const p = spawn("cmd.exe", ["/c", cmd], { detached: true, stdio: "ignore", windowsHide: true });
    p.unref();
    return { ok: true, method: "auto", target, error: "" };
  } catch (e) {
    return { ok: false, method: "manual", error: (e && e.message) || "起不来安装器" };
  }
}

module.exports = { installSilently, installDir, isPortable };
