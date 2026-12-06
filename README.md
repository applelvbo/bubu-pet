# 卜卜桌宠 · BubuPet

五月天「卜卜」的桌面宠物原型。透明置顶、会呼吸发呆、叶子会晃、逗急了变蓝色怒卜卜冒火、点一下念歌词，
头顶挂天气、举荧光棒应援、还会按整点节拍叫你喝水活动。

- 策划方案：[plan.md](plan.md)
- 效果截图：`docs/screenshot-idle.png`、`docs/screenshot-angry.png`

## 现在就能看

```bash
# 1. 纯浏览器预览（零依赖）
open prototype/index.html

# 2. 当真正的桌宠跑（需要 Node 18+）
npm install
npm start
```

浏览器里：点一下念歌词、点 6 下变怒卜卜、拖着走，左下角小控制条可以换大中小和试提醒。
装成桌面版后额外有：托盘菜单（看天气 / 说句话 / 应援 / 生气 / 大小 / 定时提醒 / 设置 / 开机自启）、
设置窗口（**长按卜卜 0.8 秒**或托盘「设置…」打开）、全局快捷键 `⌘/Ctrl + Alt + B`、
空白处点击穿透、重启记住位置和尺寸。

## 桌面上都有些什么

**天气**：每天首次启动挂一次三行气泡（城市+天气+温度 / 今天几度到几度+体感 / 该注意啥+穿什么），
挂 1 分钟后自动收起；每天 18:00 弹一条系统通知讲明天。托盘「看看天气」随时再叫一次。
定位走 ip-api、天气走 wttr.in，全程免 key。

**提醒**：把 8:00 当零点往后整拍走，不是「开开关的时刻 + 间隔」——
喝水 8:45 / 9:30 / 10:15…，动一动 9:00 / 10:00…，上厕所 9:30 / 11:00…。
12:00–14:00 午休、夜里和清早都不打扰，落在窗外的节拍直接跳到下一个窗口起点，不会整夜白醒。
三条提醒各有自己的提示音（`assets/sounds/`），可在设置里关掉声音。

**排期只有一份，在主进程**（`beats.js` 算点 + `main.js` 20 秒巡一次）。渲染层只负责"响了之后说什么、
放哪个音频"，绝不再自己 `setTimeout` —— 早期两份调度叠着跑，新装包首启时三条提醒会各挂一个 6 秒首响，
于是三条同时炸出来。合盖醒来错过的节拍也直接丢弃（只补下一次），不排队重播。

**应援**：托盘或设置页点「应援」，卜卜举起两根荧光棒挥舞，撒一屏蓝纸飞机。

**更新**：托盘「检查更新…」开一个小窗口，六种状态都画清楚——检查中 / 有新版本（列改动）/
下载进度条 / 校验 / 正在装 / 已经是最新（或失败原因）。下载完直接 `ditto` 进「应用程序」并重启，
装不进去才退回「打开 dmg 让你拖一下」。另有启动后 45 秒、之后每天一次的静默检查，发现了才弹通知。

清单是 Gitee 仓库根目录的 `pc-update.json`，发布脚本 `tools/publish-gitee-pc.command` 打包上传时顺手写。
Gitee 单附件上限 100MB 而 dmg 有 126MB，所以发布时切成两段，客户端下完按顺序拼回并校验 sha256。
`electron/install.js` 负责挂载、拷贝、覆盖、回滚；因为包是 ad-hoc 签名，Squirrel 那套用不了，所以这层自己实现。

**常驻保养**：托盘「清理缓存（7.3 MB）」显示当前缓存占用，点一下清掉 HTTP/字节码/GPU 着色器缓存，
清完弹通知说释放了多少。后台每 6 小时量一次，超过 80MB 才自动清；内存连续两次超过 500MB
（正常整机约 170MB）会清缓存并重载渲染进程，避免挂上几天后越跑越钝。
细节见 `electron/cache.js`，自测脚本 `tools/test-cache.js`。

## 目录

```
plan.md                 策划方案（美术拆件 / 状态机 / 选型 / 打包 / 里程碑）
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
  cache.js              缓存目录枚举 / 占用统计 / 安全删除（常驻保养用）
  update.js             更新清单 / 下载 / 拼段 / sha256
  install.js            dmg 挂载 → 拷进「应用程序」→ 覆盖 → 回滚
  preload.js            安全桥（宠物窗 / 设置窗各一套，只暴露必要方法）
assets/
  bubu-idle.png         待机形象（新胡萝卜 1080×1080，抠白底 + 边缘染色 + 去叶子）
  bubu-idle-leaves.png  叶子层（单独摇摆用）
  bubu-angry.png        生气形象（蓝色卜卜，处理同上）
  bubu-angry-leaves.png 蓝色卜卜的叶子层
  bubu-idle-*.png       荧光棒 / 纸飞机等应援素材
  sounds/               三条提醒的提示音（water / move / toilet）
  tray-32.png           托盘图标
tools/
  make_assets.py        从两张原图生成上面四张 + 托盘图标（抠图 / 去影子 / 拆叶子 / 统一画布）
  make_icons.py         生成 1024 应用图标
  make_docs_shots.py    把窗口截图合成到假桌面上，出 docs 效果图
  test-beats.js         提醒节拍单测（node tools/test-beats.js）
  test-install.js       安装模块自测（挂载 / 覆盖 / 坏包回滚）
  test-update-live.js   发版后对 Gitee 真下载一遍，校验拼段与 sha256
  check-bridge.js       检查 preload 暴露的方法和页面调用是否对得上（宠物 / 设置 / 更新三套桥）
```

## 自测

```bash
node tools/test-beats.js     # 节拍：一整天连排 + 午休跳过 + 各种起算时刻
node tools/check-bridge.js   # 桥接：页面调的方法 preload 里都有
```

设置页可以脱离 Electron 看排版：`open "prototype/settings.html?demo=1"`，
`&w=380` 可以模拟窄窗口下的折行。

## 已知坑

打包时 `build.files` 里要带上所有 `assets/*.png`（叶子图漏了的话，桌面上会看到宠物外面有个 1px 灰框）。

## 改词库

打开 `prototype/lyrics.js`，`idle` 和 `angry` 两个数组随便加。
抽词是洗牌式的，一轮抽完才重复，不会老报同一句。

## 待机形态的分层

`python3 tools/build_idle_rig.py` 生成 `assets/idle/`：

- `body.png` —— **一整只卜卜**（叶子、嘴都在，只有眼睛被挖掉补平）
- `eyeL/eyeR.png`、`pupilL/pupilR.png` —— 眼白和瞳孔，瞳孔单独一层，跟着鼠标转

叶子和嘴不再拆分：整只一起呼吸反而最干净，不会出现切缝或重影。

## 拆件

`python3 tools/split_parts.py` 会把两张商品图拆成部件（身体 / 三片叶子 / 眼白 / 瞳孔 / 嘴 / 怒眉），
输出在 `parts/`，清单和说明见 [parts/README.md](parts/README.md)，效果图见 `docs/parts-preview.png`。

## 打包

```bash
bash tools/pack-mac.command          # 离线打 dmg（版本取 package.json），不联网
bash tools/publish-gitee-pc.command  # 打包 + 传 Gitee + 写 pc-update.json，一条龙
```

为什么不用 electron-builder：国内网络下它下完 electron 二进制后还会走 GitHub 源，动不动 600 秒超时（`RequestError: Timeout awaiting 'request'`）。`pack-mac.command` 走的是「套 Electron.app 骨架 + asar + PlistBuddy + ad-hoc 重签」，全离线，一分钟内出包。

未签名的包，macOS 首次打开要「右键 → 打开」，或 `xattr -dr com.apple.quarantine /Applications/BubuPet.app`。

## 说明

角色形象版权归五月天 / 相信音乐所有，本项目仅作个人使用。歌词同此——要公开分发前先确认授权。
