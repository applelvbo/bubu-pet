<div align="center">

# 🥕 卜卜桌宠 · BubuPet

**一只住在你屏幕上的五月天小萝卜**

透明置顶 · 会呼吸发呆 · 叶子会晃 · 逗急了变蓝冒火 · 点一下念歌词 🎤

![macOS](https://img.shields.io/badge/macOS-Apple_Silicon-orange?style=for-the-badge&logo=apple&logoColor=white)
![Android](https://img.shields.io/badge/Android-8.0%2B-green?style=for-the-badge&logo=android&logoColor=white)
![License](https://img.shields.io/badge/license-personal--use-blue?style=for-the-badge)

</div>

---

## 🚀 三十秒就能见到它

```bash
# ① 纯浏览器先看一眼（零依赖，最省事）
open prototype/index.html

# ② 让它真的住进桌面（需要 Node 18+）
npm install
npm start
```

浏览器里就能做的：**点一下念歌词** · **点 6 下变怒卜卜** · **拖着走** · 左下角小控制条换大中小 🥕

---

## 🌟 它都会些什么

| | 技能 | 说明 |
|:--:|:--|:--|
| 🟠 | **呼吸待机** | 会发呆、会呼吸，叶子单独一层轻轻晃，一点不僵 |
| 🔴 | **生气形态** | 逗急了整只变成蓝色，头上冒火，脾气还挺大 |
| 🟡 | **点一下念歌词** | 词库洗牌式抽取，一轮抽完才重复，不会老念同一句 |
| 🟢 | **头顶挂天气** | 每天首次启动挂一次三行气泡：城市+天气 / 温度区间+体感 / 穿什么 · 挂 1 分钟自动收 |
| 🔵 | **举荧光棒应援** | 托盘或设置页点「应援」，两根荧光棒挥舞，撒一屏蓝纸飞机 ✈️ |
| 🟣 | **按节拍提醒** | 喝水 / 动一动 / 上厕所，各配专属提示音，午休和深夜不打扰 |
| ⚪ | **常驻保养** | 托盘显示缓存占用，一键清理；内存飙到 500MB 会自己喘口气 |

### 🎛️ 装成桌面版后才有的

托盘菜单（看天气 / 说句话 / 应援 / 生气 / 大小 / 定时提醒 / 设置 / 开机自启）、
设置窗口（**长按卜卜 0.8 秒**或托盘「设置…」）、全局快捷键 `⌘/Ctrl + Alt + B`、
空白处自动点击穿透、重启记住位置和尺寸。

### 📱 Android 版

`mobile/` 是手机上的那一套：WebView 页面 + `PetService` 悬浮窗。同样会挂天气气泡、按节拍提醒、
点一下唱歌词，还能拖到屏幕左右边缘吸附，气泡统一挂在头顶、把绿叶完整露出来 🥕

---

## 🍊 几个值得说的细节

**提醒不是「开开关的时刻 + 间隔」**，而是把 8:00 当零点往后整拍走——喝水 8:45 / 9:30 / 10:15…，
动一动 9:00 / 10:00…，上厕所 9:30 / 11:00…。12:00–14:00 午休、夜里和清早都不打扰，
落在窗外的节拍直接跳到下一个窗口起点，不会整夜白醒 ☕

**排期只有一份，在主进程**（`beats.js` 算点 + `main.js` 20 秒巡一次）。渲染层只负责「响了之后说什么、
放哪个音频」，绝不再自己 `setTimeout`——早期两份调度叠着跑，新装包首启时三条提醒会各挂一个 6 秒首响，
于是三条同时炸出来 😵 合盖醒来错过的节拍直接丢弃，只补下一次，不排队重播。

**更新窗口把六种状态都画清楚**：检查中 / 有新版本（列改动）/ 下载进度条 / 校验 / 正在装 / 已经是最新（或失败原因）。
下载完直接 `ditto` 进「应用程序」并重启，装不进去才退回「打开 dmg 让你拖一下」。

**为什么不用 electron-builder**：国内网络下它下完 electron 二进制后还会走 GitHub 源，动不动 600 秒超时
（`RequestError: Timeout awaiting 'request'`）。`pack-mac.command` 走「套 Electron.app 骨架 + asar +
PlistBuddy + ad-hoc 重签」，全离线，一分钟内出包 ⚡

---

## 📦 打包

```bash
bash tools/pack-mac.command    # 离线打 dmg（版本取 package.json），不联网
```

未签名的包，macOS 首次打开要「右键 → 打开」，或：

```bash
xattr -dr com.apple.quarantine /Applications/BubuPet.app
```

---

## 🗂️ 目录

```
plan.md                 策划方案（美术拆件 / 状态机 / 选型 / 打包 / 里程碑）
prototype/              舞台、设置窗、更新窗、样式、状态机、词库
electron/               主进程、天气、节拍、缓存、更新、安装、preload 桥
assets/                 待机与生气形象、叶子层、应援素材、提示音、托盘图标
tools/                  生成素材 / 图标 / 效果图，打包，各类自测脚本
mobile/                 Android 版（www 页面 + android 原生悬浮窗）
parts/                  商品图拆出来的部件（身体 / 叶子 / 眼白 / 瞳孔 / 嘴 / 怒眉）
docs/                   效果截图
```

<details>
<summary>🥕 想看每个文件的职责？点开这里</summary>

```
prototype/
  index.html            舞台结构 + SVG 覆盖层
  settings.html         设置窗口（大小 / 定时提醒 / 天气 / 开机自启+清理缓存 / 检查更新）
  update.html           更新窗口（检查中 / 有新版本 / 进度条 / 已是最新 / 失败）
  style.css             呼吸 / 抖动 / 恶魔角 / 气泡 / 粒子
  pet.js                状态机、点击、拖动、歌词抽取、提醒与天气气泡
  lyrics.js             词库（idle / angry 两组，可自由改）

electron/
  main.js               透明窗口、托盘、快捷键、穿透、位置记忆、设置窗/更新窗、提醒调度、天气
  weather.js            定位 + 拉天气 + 中文描述 + 穿衣建议（与移动端同一套规则）
  beats.js              提醒节拍（纯函数：8:00 起整拍 + 午休跳过）
  cache.js              缓存目录枚举 / 占用统计 / 安全删除
  update.js             更新清单 / 下载 / 校验
  install.js            dmg 挂载 → 拷进「应用程序」→ 覆盖 → 回滚
  preload.js            安全桥（宠物窗 / 设置窗各一套，只暴露必要方法）

tools/
  make_assets.py        从原图生成形象 + 托盘图标（抠图 / 去影子 / 拆叶子 / 统一画布）
  make_icons.py         生成 1024 应用图标
  make_docs_shots.py    把窗口截图合成到假桌面上，出 docs 效果图
  build_idle_rig.py     生成待机分层（整只身体 + 眼球 / 瞳孔分开）
  split_parts.py        把商品图拆成部件，输出到 parts/
  test-beats.js         提醒节拍单测
  test-install.js       安装模块自测（挂载 / 覆盖 / 坏包回滚）
  check-bridge.js       检查 preload 暴露的方法和页面调用是否对得上
```

</details>

---

## 🧪 自测

```bash
node tools/test-beats.js     # 节拍：一整天连排 + 午休跳过 + 各种起算时刻
node tools/check-bridge.js   # 桥接：页面调的方法 preload 里都有
```

设置页可以脱离 Electron 看排版：`open "prototype/settings.html?demo=1"`，
`&w=380` 可以模拟窄窗口下的折行。

---

## 🥕 想改点自己的东西

**换词库**：打开 `prototype/lyrics.js`，`idle` 和 `angry` 两个数组随便加。

**换形象**：`python3 tools/build_idle_rig.py` 生成 `assets/idle/`——
`body.png` 是一整只卜卜（叶子、嘴都在，只有眼睛被挖掉补平），
`eyeL/eyeR.png`、`pupilL/pupilR.png` 是眼白和瞳孔，瞳孔单独一层跟着鼠标转。
叶子和嘴不再拆分：整只一起呼吸反而最干净，不会出现切缝或重影。

**拆件**：`python3 tools/split_parts.py` 把两张商品图拆成部件，效果图见 `docs/parts-preview.png`。

---

## ⚠️ 已知坑

打包时 `build.files` 里要带上所有 `assets/*.png`——叶子图漏了的话，桌面上会看到宠物外面有个 1px 灰框 🥕

---

## 💛 说明

角色形象版权归**五月天 / 相信音乐**所有，本项目仅作个人使用。
歌词同此——要公开分发前先确认授权。
