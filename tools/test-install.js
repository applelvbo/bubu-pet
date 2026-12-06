/* 自测 install.js：挂载 dmg + 在 /Applications 里做一次真实的"装 → 覆盖 → 坏包回滚"，
   全程用 BubuPetSelfTest.app 这个名字，跑完删掉，不碰真正的卜卜。 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const install = require("../electron/install");

const APP_NAME = "BubuPetSelfTest.app";
const TEST_TARGET = path.join("/Applications", APP_NAME);

/** 造一个最小的 .app：Info.plist + 一个可执行文件（够 isValidApp 通过） */
function makeApp(root, marker) {
  const app = path.join(root, marker + ".app");
  fs.mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents", "Info.plist"), `<plist>${marker}</plist>`);
  fs.writeFileSync(path.join(app, "Contents", "MacOS", "run"), `#!/bin/sh\necho ${marker}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(app, "Contents", "marker.txt"), marker);
  return app;
}

function hasMarker(app) {
  try { return fs.readFileSync(path.join(app, "Contents", "marker.txt"), "utf8"); }
  catch { return null; }
}

(async () => {
  let pass = 0, fail = 0;
  const check = (name, ok, extra = "") => {
    if (ok) { pass++; console.log(`  ✓ ${name}${extra ? " — " + extra : ""}`); }
    else { fail++; console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`); }
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bubu-inst-"));
  const dmg = path.resolve(__dirname, "..", "release", "BubuPet-0.3.6-arm64-mac.dmg");

  console.log("1) 挂载 dmg 两次（确认不会残留挂载点）");
  if (fs.existsSync(dmg)) {
    const a = await install.installFromDmg(dmg, { dry: true });
    check("第一次挂载并找到 .app", a.ok && a.method === "dry", a.target || a.error);
    const b = await install.installFromDmg(dmg, { dry: true });
    check("连续第二次也能挂载", b.ok && b.method === "dry", b.error || "");
    const mounts = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("bubu-dmg-"));
    check("挂载点已清理", mounts.length === 0, mounts.join(",") || "无残留");
  } else {
    console.log("  （跳过：没找到 0.3.6 的 dmg）");
  }

  console.log("2) 装到 /Applications（用 BubuPetSelfTest.app 这个名字）");
  const v1 = makeApp(tmp, "v1");
  const v2 = makeApp(tmp, "v2");
  const broken = path.join(tmp, "broken.app");
  fs.mkdirSync(path.join(broken, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(broken, "Contents", "Info.plist"), "<plist>bad</plist>");  // 没有可执行文件

  const r1 = await install.installApp(v1, APP_NAME);
  check("首次装入", r1.ok && r1.method === "auto", r1.error || "");
  check("内容正确（v1）", hasMarker(TEST_TARGET) === "v1");

  const r2 = await install.installApp(v2, APP_NAME);
  check("覆盖安装", r2.ok && r2.method === "auto", r2.error || "");
  check("内容换成 v2", hasMarker(TEST_TARGET) === "v2");
  const stray = fs.readdirSync("/Applications").filter((n) => n.includes(APP_NAME + ".old"));
  check("旧包备份已清理", stray.length === 0, stray.join(",") || "无");

  const r3 = await install.installApp(broken, APP_NAME);
  check("坏包被拒绝", !r3.ok && r3.method === "manual", r3.error || "");
  check("坏包之后旧版仍完好（v2）", hasMarker(TEST_TARGET) === "v2");
  const partial = fs.readdirSync("/Applications").filter((n) => n.includes(APP_NAME + ".new"));
  check("暂存目录没留下", partial.length === 0, partial.join(",") || "无");

  fs.rmSync(TEST_TARGET, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  check("测试包已删除", !fs.existsSync(TEST_TARGET));

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("崩溃", e); process.exit(1); });
