#!/usr/bin/env node
/* ===== 给 exe 塞图标和版本信息（纯 JS，不需要 wine / Windows）=====
   用法：
     node tools/win/rcedit.js <进.exe> <出.exe> <icon.ico> <版本号> [显示名]

   为什么自己写：Electron 官方的 electron.exe 里带的是 Electron 自己的图标和
   "Electron" 版本信息，直接改名成 BubuPet.exe，资源管理器、桌面快捷方式、任务
   管理器里显示的还是那只 Electron 图标、公司名 GitHub, Inc.。
   常规做法是 rcedit.exe（Windows 二进制）配 wine，mac 上跑不了 —— 这台机器
   连 brew 都被沙箱挡着。electron-builder 后来也是改用 resedit 这个纯 JS 实现，
   这里直接用它（node_modules 里就有，随 electron-builder 一起装的）。

   只动两样东西：RT_GROUP_ICON/RT_ICON（图标）和 RT_VERSION（版本信息），
   清单（manifest）、字符串表那些原样留着，不动 PE 结构，改完还是同一个 exe。
*/

const fs = require("node:fs");
const path = require("node:path");

const ResEdit = require("resedit");
const { NtExecutable, NtExecutableResource } = ResEdit;

const [, , inPath, outPath, icoPath, verArg, nameArg, fileArg] = process.argv;
if (!inPath || !outPath || !icoPath || !verArg) {
  console.error("用法：node tools/win/rcedit.js <进.exe> <出.exe> <icon.ico> <版本号> [显示名] [文件名]");
  process.exit(2);
}

const APPNAME = nameArg || "我的卜卜";
// 写进版本信息里的文件名单独给：进来是 electron.exe、出去叫 BubuPet.exe，
// 直接用 basename(outPath) 会变成 "BubuPet.rcedit"（中途那个临时文件名）
const EXENAME = fileArg || path.basename(outPath);
const VER = verArg;
const COPYRIGHT = "仅个人使用，角色形象版权归五月天 / 相信音乐所有";

const buf = fs.readFileSync(inPath);
const exe = NtExecutable.from(buf, { ignoreCert: true });
const res = NtExecutableResource.from(exe);
if (!res.entries || !res.entries.length) throw new Error("这个 exe 里没有资源段，改不了");

/* ---------- 1) 图标 ---------- */
const icoFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
// 一个 ico 里有多档尺寸（16/24/32/48/64/128/256），整组塞进去，
// Windows 按 DPI 自己挑合适的，不会在缩放 125% 的屏上糊成一片。
const icons = icoFile.icons.map((it) => it.data);
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
if (!groups.length) throw new Error("原 exe 里没有图标组，这里不负责新建");
for (const g of groups) {
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);
}

/* ---------- 2) 版本信息 ---------- */
const vis = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
if (!vis.length) throw new Error("原 exe 里没有版本信息，这里不负责新建");
for (const vi of vis) {
  vi.setFileVersion(VER);
  vi.setProductVersion(VER);
  // 每种语言的字符串表都刷一遍：任务管理器「详细信息」里那列读的是 FileDescription
  for (const lang of vi.getAllLanguagesForStringValues()) {
    vi.setStringValues(lang, {
      CompanyName: "吕博",
      FileDescription: APPNAME,
      ProductName: APPNAME,
      InternalName: path.basename(EXENAME, ".exe"),
      OriginalFilename: EXENAME,
      LegalCopyright: COPYRIGHT,
    });
  }
  vi.outputToResourceEntries(res.entries);
}

res.outputResource(exe);
fs.writeFileSync(outPath, Buffer.from(exe.generate()));
console.log(`   rcedit：图标 + 版本 ${VER}（${APPNAME}）`);
