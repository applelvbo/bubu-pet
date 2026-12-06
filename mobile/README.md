# 卜卜桌宠 · Android

Capacitor 套壳，把 `prototype/` 那套 HTML/CSS/JS 装进一个原生 WebView。
不依赖 Electron，包体 4.4 MB。

## 产物

`dist/bubu-pet-2.2.6-debug.apk`（调试版，装手机上平时用这个）
`dist/bubu-pet-2.2.1-release.apk`（正式版样例，签名同 debug 钥匙，见 2.1.0 说明）

## 安装

```bash
# 手机开 USB 调试后
adb install -r dist/bubu-pet-1.9.8-debug.apk
```

或者把 apk 传到手机上点开装（需要在系统里允许「安装未知来源应用」）。

## 改完网页代码之后

```bash
npx cap sync android      # 把 www/ 同步进原生工程
cd android && ./gradlew assembleDebug
```

## 注意：这台机器上的构建环境

系统里没装 Android Studio，用的是 Unity 自带的那套：

```bash
export JAVA_HOME=/tmp/jdk17/jdk-17.0.21.1+2/Contents/Home        # 临时下载的 Temurin 17
export ANDROID_HOME=/Applications/Unity/Hub/Editor/2021.3.45f1/PlaybackEngines/AndroidPlayer/SDK
export GRADLE_USER_HOME=/tmp/gradle-home
cd android && ./gradlew assembleDebug --no-daemon
```

`android/gradle.properties` 里把 debug keystore 指到了 `/tmp/android-home/debug.keystore`
（沙箱写不了 `~/.android`）。换台机器要改回去，或者直接删掉那四行 injected 配置。

## 2.2.6 换 App 图标（放大 + 加元素 + 自适应）

**问题**：桌面上的图标里萝卜只占画布一半多点，四周一圈米白留白，看着又小又空。

**做法**：图标不再是"一张 PNG 缩五份"，改成一份 HTML 模板渲染三种层，再切各密度。

- `tools/icon/icon.html` —— 设计稿。`?mode=legacy|fg|bg` 切换三种输出：成品方图标 / adaptive 前景（透明）/ adaptive 背景。
- `tools/icon/make-icon.js` —— Electron 渲染成 1024 PNG。**这台机器逻辑分辨率只有 1280×800，1024 高的窗口会被裁**，所以窗口按 `SCALE=0.7` 开、用 CSS `transform: scale()` 把画布缩进去，截到 1434×1434 再放大回 1024（Retina 2x，仍有 1.3 倍冗余）。
- `tools/icon/install-icons.py` —— 切 48/72/96/144/192 和 adaptive 的 108/162/216/324/432，并写 `mipmap-anydpi-v26/*.xml`。

**设计**：背景 6 档径向渐变（#FFFEFB → #FFC48D）+ 顶部暖光 + 底部暖影；萝卜高度从画布的 55% 提到 68%；三颗四角星（右上主星、左下、右侧小星）+ 三个圆点；萝卜底下加椭圆落影，让它"坐"住而不是飘着。

**为什么补 adaptive icon**：之前只有 legacy PNG，系统会把它整张缩进圆形/圆角遮罩里 —— 这本身就让内容显得更小。现在前景/背景分层，安全区内可以画满。

**坑**：`am force-stop com.huawei.android.launcher` 能刷掉图标缓存，但会把桌面布局重排（我们的图标被挪到了最后一页）。下次宁可等系统自己刷新，或者只重启 App 再看。

## 2.2.5 修：弹窗开着按 Home，卜卜不回来

**现象**：有更新时点开说明，卜卜让开了（`setPetOverlayVisible(false)`）；这时候按 Home 回桌面，卜卜一直不出现，得重新进 App 再收起来/放出来才行。

**根因**：只有 `closeSheet()` 会把它放回来。用户直接从弹窗走人，页面关闭逻辑压根没跑，`onStop()` 里也没有任何恢复动作，`host` 就一直 `GONE`。

**改法**：把「为什么藏」拆成两个独立状态，别让一个被清掉时误伤另一个。

| 时机 | 行为 |
|---|---|
| `onStop()`（按 Home / 切走 App） | 恢复可见，除非正在装包 |
| `onResume()` | `setOverlayVisible(!sheetOpen)` —— 弹窗还开着就继续躲 |
| `closeSheet()` → `setPetOverlayVisible(true)` | 正常回来 |
| `installApk()` | `installerRun = true` 后隐藏，60 秒兜底放回 |

- `sheetOpen` 在 bridge 的 `setPetOverlayVisible` 里顺带维护（入参就是"显示"，取反即"弹窗开着"）。
- `installerRun` 单独一个标志：装包时卜卜必须躲着（不然压住安装按钮），这时 `onStop` 不能把它放出来。`onResume` 里清掉它，另加 `ui.postDelayed(releaseInstallerFlag, 60000)` 兜底——万一用户从安装器直接回桌面，一分钟总该放回来了。
- 坑：`BridgeActivity.onStop()` 是 `public`，覆盖写成 `protected` 会编译不过（"无法覆盖"）。

**验证**（真机 2.2.5，三条都截图）：弹窗开着按 Home → 桌面卜卜回来；切回 App → 弹窗还在、卜卜继续让开；点「以后再说」→ 卜卜回来。

## 2.2.0 悬浮卜卜头顶的「有更新 ❗」

**效果**：有新版时，桌面上的卜卜头顶挂一个白色小药丸 `有更新 ❗`（❗ 是红色）。点它 → 打开设置页 → **更新说明自动弹出来**，不用再点右上角那个按钮。点了「以后再说」，关掉说明回到桌面，气泡还在原处继续提醒；真装上新版之后它自己消失。

**实现要点**

- 气泡是**独立的悬浮窗**（`PetService.tip`），不是 WebView 里画的 —— 宠物窗口只有 96dp 宽，塞不下一个可点的气泡。
- 能点的窗口不能加 `FLAG_NOT_TOUCHABLE`（现有的说话气泡加了，所以点不动）。这里只留 `FLAG_NOT_FOCUSABLE`，点击走 `setOnClickListener`。
- `❗` 用 `SpannableString` 单独上色（`0xFFE5484D`），不整句染红。
- **跟着卜卜走**：拖动/抛飞时 `setTipVisible(false)` 藏起来，`onLand` / `onStick` 回来时 `placeTip()` + 显示。不然气泡会孤零零挂在半空。
- **别挡正文**：弹更新说明时 JS 调 `bridge.setPetOverlayVisible(false)` 把卜卜连气泡一起藏起来，`closeSheet` 再放回来（`onResume` 也兜一层，防止从安装器回来时卜卜不见了）。
- **传参**：气泡点击 → `Intent` 带 `EXTRA_OPEN_UPDATE` → 冷启动走 `consumeOpenUpdate()`（页面初始化时取走，只认一次），热启动走 `onNewIntent` 直接 evaluate `window.__openUpdate()`，260ms / 900ms 各打一次防页面没加载完。
- **清残留**：缓存里可能还留着上次的 `hasUpdate`，所以 `maybeShowTip` 在「没有更新」时也会把气泡撤掉，否则装完新版头顶还挂着过期的提示。

**踩过的坑**

- 华为纯净模式又出来拦了一次：应用内下载完拉起安装器，弹「应用备案状态未知」，要点勾选框 + 「继续安装」才能装。这不是 App 的问题，代码侧无法绕过。
- 发版后 Gitee raw 有 60s+ 的缓存（`X-Cache: HIT`），刚发的清单会被读到上一版；验证「有没有新版本」时要等一分钟，别以为是代码没生效。

**截图**：`docs/pet-update-tip.png`（气泡）、`docs/pet-update-tip-sheet.png`（点开自动弹说明）、`docs/pet-update-tip-back.png`（以后再说 → 气泡回来）。

## 2.1.0 更新分两条通道：debug 只认 debug，release 只认 release

**为什么分**：调试包和正式包的编译方式、签名都不一样。把一个推给另一种包，结果就是下载几 MB、安装器报「签名不一致」或「版本降级」，白折腾。所以清单分开放，各查各的。

| 包类型 | 判断依据 | 读的清单 | Release tag |
| --- | --- | --- | --- |
| 调试版 | `AndroidManifest` 里 `debuggable=true` | `update-debug.json` | `2.1.1-debug` |
| 正式版 | `debuggable` 缺省（false） | `update-release.json` | `2.1.1-release` |

`BuildConfig.DEBUG` 在 AGP 8 里默认不生成，所以用运行时读 `ApplicationInfo.FLAG_DEBUGGABLE`，跟实际安装的包一致，也跟用什么钥匙签无关。

**三道防线**（任何一道都能挡住推错包）：

1. URL 不同 —— 调试包根本不会去请求 `update-release.json`
2. 清单里带 `"channel": "debug"` 字段，对不上就整份作废（`channel mismatch`），宁可不提示
3. 缓存按通道分键存（`updateInfo_debug` / `updateInfo_release`），换了包也不会拿旧通道的结论

**页面上能看出来**：版本号后面直接标 `· 调试版` / `· 正式版`；更新弹窗副标题也会写这次要装的是哪种包。

**发版**：

```bash
./tools/publish-gitee.command            # 发 debug 通道（默认）
./tools/publish-gitee.command release    # 发 release 通道
```

脚本按通道读版本号、编译（没现成包时自动 `assembleDebug` / `assembleRelease`）、传包、写 `update-<通道>.json`；更新说明优先取 `tools/release-notes-<通道>.txt`，没有就用共用的 `tools/release-notes.txt`。

**老版本兼容**：2.0.x 及更早只认 `update.json`，所以 debug 通道发版时会顺手写一份 `update.json` 副本。release 通道不碰它。

**签名**：`android/keystore.properties` 存在就用真钥匙，不存在退回 debug 钥匙（现在是后者）。手机上装的是 debug 钥匙签的包，**换钥匙会导致装不上，必须先卸载**——等要上架再补这个文件，格式：

```properties
storeFile=../bubu-release.jks
storePassword=xxx
keyAlias=bubu
keyPassword=xxx
```

**踩过的坑：Gitee raw 对新提交的文件有几分钟 404**。刚 `PUT` 上去的文件，`/raw/master/xxx.json` 会返回 404（API 查得到、git 树里也有），脚本末尾的校验因此会打出 `Repository or file not found`，等一两分钟自己就好了。App 侧已经兜了一层：raw 取不到就改走 `api/v5/repos/.../contents/update-<通道>.json`（base64 解码），所以不会出现「发了版用户查不到」。

## 2.0.0 应用内自更新（Gitee）

**效果**：设置页标题右边多一个「更新」小药丸，**只有远端版本号比本机大时才出现**，右上角一颗红点（首次呼吸，点开过就变静）。没更新时按钮整个不渲染，想看有没有新版就点页面底部的版本号，会提示「已是最新」。

**数据从哪来**：Gitee 仓库根目录的 `update.json`，App 用 `HttpURLConnection` 拉（不是 WebView fetch —— file:// 源撞 CORS）。

```json
{
  "versionCode": 26,
  "versionName": "2.0.1",
  "size": "4.3 MB",
  "publishedAt": "2026-12-02",
  "notes": ["一行一条，最多显示 6 条"],
  "url": "https://gitee.com/<owner>/<repo>/releases/download/v2.0.1/xxx.apk"
}
```

**比较规则**：只比 `versionCode` 整数，不比版本名字符串（`1.10.0` vs `1.9.0` 那种坑不用踩）。结果缓存在 `SharedPreferences("pet").updateInfo`，断网时沿用上次结论，不会因为没网就把按钮藏掉。

**下载安装**：点「立即更新」→ `DownloadManager` 下到 `getExternalFilesDir("apk")/bubu-update.apk` → 每 400ms 把百分比回调给页面 → 下完用 `FileProvider` 拉起系统安装器。没有「安装未知应用」权限时先跳设置页，不给权限就装不了。

**发版**：

```bash
# 1. 改 android/app/build.gradle 的 versionCode / versionName
# 2. 写 tools/release-notes.txt（一行一条）
# 3. 编包
cd android && ./gradlew assembleDebug
cd .. && cp android/app/build/outputs/apk/debug/app-debug.apk dist/bubu-pet-<版本>-debug.apk
# 4. 发到 Gitee（建 Release + 传 APK + 写 update.json 一步到位）
./tools/publish-gitee.command
```

令牌存在 `mobile/.gitee-token`（权限 600），仓库名存 `mobile/.gitee-repo`。两个文件都别提交。

**改仓库要改两处**：`UpdateChecker` 里的 `BASE` / `API_BASE` 常量 + `.gitee-repo`，改完重新编包。（2.1.0 起清单按通道分，`UPDATE_URL` 常量已经拆成 `URL_DEBUG` / `URL_RELEASE`。）

## 1.9.8 自启问题定位到根因（真机验证通过）

**结论：代码没坏，是华为「应用启动管理」把开机广播拦了。**

真机（LYA-AL00 / EMUI）实测数据：

| 状态 | `boot_count` | 收到的 action | 结果 |
|---|---|---|---|
| 没放行自启 | 78 | 无（`bootSeenCount` 卡在 77） | 重启 4 分钟没有任何广播，看门狗任务也没被执行 |
| 已在「应用启动管理」里打开 | 81 | `BOOT_COMPLETED` | `bootResult=ok`，重启后约 100 秒自己出来 |

对应的系统日志把链路钉死了：

```
12:47:07.709 am_proc_start: [... com.bubu.pet,broadcast,{com.bubu.pet/com.bubu.pet.BootReceiver}]
12:47:08.565 am_create_service: [... .PetService ...]
12:47:13      dumpsys window: APPLICATION_OVERLAY 0 → 1
```

**顺带纠正 1.9.4 里的两个判断**

1. 华为的「应用启动管理」是**受保护组件**（`com.huawei.permission.external_app_settings.USE_COMPONENT`），第三方应用即使声明了这个权限也跳不进去，显式组件和 `huawei.intent.action.HSM_STARTUPAPP_MANAGER` 都会失败（后者还会弹出「没有应用可执行此操作」的空选择框）。所以「去设置」改成退到**手机管家首页** `com.huawei.systemmanager/.mainscreen.MainScreenActivity`——那里右侧就有一格「应用启动管理」，再配一条 Toast 说路径。
2. 记账不能把 `MY_PACKAGE_REPLACED` 也算成「这次开机收到过广播」，否则装个新版本，设置页就会误报「这次开机已自动恢复」。现在只有 `BOOT_COMPLETED` / `QUICKBOOT_POWERON` 才写 `bootSeenCount`，JS 侧也再用 action 正则兜一层。

**给用户的动作只有一步**：手机管家 → 应用启动管理 → 我的卜卜 → 关掉「自动管理」，打开「自启动」。放行之后代码原封不动就通了。

## 1.9.4 自启诊断 + 看门狗兜底

上一版加了默认开启和厂商设置跳转，用户实测仍然「开机没有自启」。问题在于**没法分辨是哪一环断的**：广播没到手上？收到了但启动失败？缺悬浮窗权限？外面看都是「没有卜卜」。

**诊断（能自己说出原因）**

- `BootReceiver` 收到广播时记三笔：`bootAction`、`bootSeenAt`、`bootSeenCount`（= 当时的 `Settings.Global.BOOT_COUNT`）。
- 启动结果另记 `bootResult`：`ok` / `off` / `running` / `no-overlay` / `fail:异常名`。
- 设置页 `bootStatus()` 把这两组值交给 JS：**`seenCount !== bootCount` 就说明这次开机的广播根本没到我们手上**（被厂商自启动管理拦了）；相等则说明广播到了，再看 `bootResult` 判断下一步。
- 提示行文案随之变化（正常时也写「这次开机已自动恢复」，不再只写一句笼统的「去放行」）。注意：只有开机类 action 才记账，见 1.9.8。

**兜底：`Watchdog`（JobScheduler）**

`setPeriodic(15min) + setPersisted(true)`。持久化任务由系统在重启后自己排队恢复，**不经过「给应用发广播」这一步**，所以广播被拦时它还有机会把卜卜拉回来。只在 `wanted && autostart && 有悬浮窗权限 && INSTANCE == null` 时动手——用户主动「收起卜卜」会把 `wanted` 置 false，不会被偷偷拉起。

**顺手修的**

- `BootReceiver` 不再因为 `canDrawOverlays` 为 false 提前放弃。刚开机那几秒这个值偶尔返回 false，白丢一次自启；权限改由 `PetService.onCreate` 判。
- `PetService.onCreate` 加权限守卫：没权限时先 `startForeground` 兑现前台服务契约，再发一条「卜卜没能出来 → 点这里去开」的通知并 `stopSelf()`，不会抛异常把进程搞崩。
- 接 `MY_PACKAGE_REPLACED`：覆盖安装后自动把卜卜放回来（以前每装一版都要手动点一次）。
- `INSTANCE` 从 `onCreate` 开头挪到 `addView` 成功之后，避免半初始化状态被判成「已经在跑」。

**为什么改不掉的部分还是要手动放行**：厂商的「应用启动管理」是在系统侧决定要不要把广播投递给应用，没有公开 API 能绕过。能做的只有：默认开、多接几个 action、走 JobScheduler 第二条路、把原因讲清楚。

## 1.9.3 改名「我的卜卜」+ 提醒改成系统通知 + 自启加固

**改名**：`strings.xml` 的 `app_name` / `title_activity_main`、`capacitor.config.json` 的 `appName`、设置页 `<title>` 和 `<h1>`，统一成「我的卜卜」。桌面图标下显示的就是 `app_name`，改完重装才生效。

**提醒搬到原生**（`ReminderScheduler` + `ReminderReceiver`）

原来的 `setInterval` 在 `float.html` 里，WebView 一进后台就被系统冻住，息屏更是一声不响。现在：

- 用 `AlarmManager.setAndAllowWhileIdle(RTC_WAKEUP, ...)` 排，Doze 里也能醒。**不用 `setExactAndAllowWhileIdle`**——Android 12+ 精确闹钟要单独授权，喝水提醒晚两三分钟不值得多问一次权限。
- 到点先判断：`screenOn && PetService.INSTANCE != null` → 调 `cmdSayText(line)` 让卜卜念（气泡）；否则弹系统通知（渠道 `bubu_remind`，小图标 `drawable/ic_notify`）。
- 触发后自己排下一次（`setAndAllowWhileIdle` 是一次性的）。
- `saveReminders` 里立刻 `apply()` 重排；`MainActivity.onCreate` 也重排一次（force-stop 会清掉闹钟）；`BootReceiver` 里再重排一次（重启会清掉全部闹钟）。
- 网页里的 `REM` / `setInterval` 整段删掉了，避免和原生双发。

**自启**

`BootReceiver` 原本就有，但 `autostart` 默认是 `false`，用户没开过就不会自启。现在：

- `getAutostart()` 默认返回 `true`。
- 广播多接 `QUICKBOOT_POWERON` / `com.htc.intent.action.QUICKBOOT_POWERON`（有些机型快速开机不走 `BOOT_COMPLETED`）。
- 加了 `BUBUBOOT` 日志；启动前判重（`PetService.INSTANCE != null` 就不叠第二只）。
- 设置页开关下面多一行「还要放行系统自启 → 去设置」，点了跳厂商的启动管理页（华为 `StartupNormalAppListActivity`、小米 `AutoStartManagementActivity`、OPPO / vivo / 三星各一条，都不认就退到应用详情页）。

**为什么用户昨天没自启**：两个原因叠一起——开关默认关着；华为「应用启动管理」默认会掐第三方自启。代码链路本身没问题，用自定义调试广播验过：`boot broadcast → pet started`，悬浮窗计数 0→1。

**验证提醒**：临时把 water 间隔改成 8 秒，勾上喝水→息屏→12 秒后 `dumpsys notification` 里出现 `id=2000 channel=bubu_remind`，锁屏通知标题「该喝水啦」。验完改回 45 分钟。

## 1.9.2 切到蓝色怒卜卜时收掉应援特效

连点 5 下会切蓝色怒卜卜，但前 4 下各自跑过 `showCheer()`，满屏蓝纸飞机已经在飞了。原来 `setAngry(true)` 只 `ACTIONS.forEach(remove)` 摘掉 `.cheer`，**没管 `sparkTimer` 和已经生成的特效元素** —— 结果：
- `sparkTimer` 还在每 520ms 补 `spark()` + `planes(3)`，蓝飞机继续往蓝卜卜身上飘，撞成一坨；
- 音符也跟着冒，和冒火混在一起。

**修法**：纸飞机和音符挪进独立容器 `#fxc`（在 `#fx` 里），切愤怒时整层 `opacity: 0`（0.3s）淡出，320ms 后清空。`cheerLayer()` 负责交容器时顺手把 `cool` 摘掉，所以下次应援能正常恢复。

**为什么不用 `opacity: 0 !important` 硬切**：元素各自跑着 `planeFall` / `planeSway`，`!important` 能压过动画但会瞬间跳没；套一层容器做 transition 才有淡出。

## 1.9.1 加天花板：往上扔不会飞出屏幕

原来只有左右墙和地面，`integrate()` 里没有顶边判断，往上猛甩时 `lp.y` 会变成负数，窗口直接飞出屏幕顶部（消失在状态栏里，过一会儿才掉回来）。

- 新增 `ceilY`，取系统 `status_bar_height`（这台 102px），取不到按 24dp 兜底。`lp.y` 是从物理屏幕顶端算的，所以 y=0 会盖住状态栏、挖孔屏还会顶进孔里。
- 飞行时撞顶：`vy` 反向乘 `CEIL_REST = 0.26`（比地面 0.34 更"闷"），横向再衰减 0.88，附一次 `kick` 压扁。慢速贴顶（< 600 px/s）直接清零，免得在顶上抖。
- 拖动时 `ny` 的下限从 0 改成 `ceilY`，吸顶也落在 `ceilY`。

实测向上猛甩：`launch from y=102 v=(0,-9000)` → `ceiling hit=8981 down=2335` → 落地弹两下 → 停，全程没有一帧跑到 y<102。

## 1.9.0 重力系统：拖起来会掉，靠边会吸住

窗口位置只能由 `WindowManager` 改，所以**物理跑在原生层**（`PetService.DragHost`），网页只管表演。

**行为**

- 拖起来松手 → 按松手时的速度和方向飞出去，然后往下掉，落地弹几下停住。
- 松手时窗口挨着左右边（26dp 吸附区内）→ **吸在那边不动**，不管多高都不会掉。
- 再拖一下就从墙上下来，重新受重力。

**物理参数**（都在 `DragHost` 顶部，改这几个数就够）

| 参数 | 值 | 说明 |
|---|---|---|
| `G` | 9400 px/s² | 约 0.55 秒掉完一屏 |
| 空气阻力 | 0.55 /s | 横向速度慢慢衰减，甩出去会滑一段 |
| `REST` | 0.34 | 地面弹性：6900 → 2330 → 790 → 停，正好弹三下 |
| `WALL_REST` | 0.42 | 撞左右墙的反弹，速度小于 700 就直接贴住 |
| 帧步长上限 | 0.034s | 掉帧时不让它一步跨太远，否则会穿墙 |

- 初速度取自拖动最后 120ms 的采样（EMA 0.55/0.45），所以**甩出去真的有惯性**。
- 循环用 `postOnAnimation` 跟屏幕刷新，不用固定 `postDelayed`。

**形变**：用一个阻尼弹簧（k=250, c=15）逐帧算 `sx / sy`，**不用 `animate()`**——视图动画和逐帧 `setScale` 会打架。

- 空中：速度越快竖向拉得越长（最多 7.5%，横向同时收一点，体积大致守恒）。
- 落地：按撞击力度压扁，然后弹回来带过冲，所以看着像软胶。

**表演**（网页侧）

- `cmdLand(p)`：脚底炸开半圈白色冲击波 + 眨一下眼，`p > .55` 时整个身体再颤一下。
- `cmdStick(side)`：吸在左边就朝右看，吸在右边就朝左看（`.hug-l / .hug-r` 位移瞳孔）。
- 撞得狠（> 3200 px/s）时给 14ms 短震动。

**踩坑**

- `DisplayMetrics.heightPixels` **不含状态栏**（这台设备 2238，实际屏幕 2340），所以地板比屏幕低一截。原来的 48dp 留白刚好让卜卜停在 Dock 上方，所以没动它。
- 落地烟尘放身体下层会被身体整块盖住；放上层又是白对白看不清。最后做成「圆心压在窗口底边上、只露上半圈」的冲击波才成立。
- `<use>` 里的图形不能靠外层选择器改样式，`fill-opacity` 必须写在 path 属性上（1.8.1 那条的延伸）。

## 1.8.1 两根棒子合并成一份图形 + 摆幅加大

用户发现左右荧光棒**长度不一样**：左手柄比右手柄短一截。查下来不是 CSS 的问题，是两根棒子各写了一套 SVG，抄的时候抄歪了：

| | 握把 y | 手柄高 | 发光段 |
|---|---|---|---|
| 左 | 185（73%） | 45 | 73% |
| 右 | 150（59%） | 79 | 59% |

修法不是把左边改长，而是**把整套图形抽成 `<g id="stickArt">` 放进 `<defs>`，左右两根各 `<use>` 一次**。以后只可能一起改，不会再分叉。

- 顺带把握把位置统一到 **59%**（1.7.1 里记录的真机位置），`.glow` 的 `inset` 从 `27.2%` 跟到 `41%`，光正好停在握把上沿。
- 印花从 8 个重排到 9 个，铺满发光段（原来最下面那个笑脸在 y=160，现在握把在 150，会被盖住）。
- **管身透明度改成 path 上的 `fill-opacity=".4"` 属性**：`<use>` 的内容在影子树里，外面的 `.rod .tube` 选择器打不进去，写在 CSS 里等于没写。

**摆幅**：`--d` 从 7° 加到 12°（2°→14°，单边扫过 12°），并且在甩到头那一刻 `translateY(-2.6%)` 提一下，像真举着棒子打拍子。全程只往里倾，不会撞到窗口边缘。

**纸飞机**：边长 `.10 → .118` 大一丢丢；每架的固定倾角（±40°）、摆动方向、摆动幅度（14~34°）都单独随机，落下来的角度才参差。范围再大就认不出是飞机了。

**踩坑**：试过把 `.show` 挪到身体前面（14° 时棒头会压到肚子），结果 27px 的光晕整个糊在卜卜身上变成一大块蓝斑，退回身体后面。

## 1.8.0 手柄不发光 + 纸飞机换成实拍轮廓

**手柄**：握把环以下的电池仓是实心的，不跟着变色。

- `.glow` 改成 `inset: 0 0 27.2% 0`（只覆盖握把环以上），下面不再透光。
- 新增 `.handle` 路径，`url(#handleCream)` 实心奶白——原来整根 `.tube` 都是 40% 透，底下会透出桌面壁纸。
- 顺带修了个隐藏 bug：`.stick` 的 8.4% × 41% 和 viewBox 的 26:254 **比例不一致**，SVG 被 letterbox 挤成 70% 宽，光晕比管身还宽一圈。现在 CSS 比例和 viewBox 严格相等（7% × 48.8%）。

**纸飞机**：用户给了五月天 5525 现场的实拍图——不是折纸飞镖，是**俯视的整机轮廓**（机头 / 主翼 / 尾翼）。

- 从实拍图上用 marching squares 描轮廓 + Douglas-Peucker 简化到 68 个点，旋转 85°（按机头↔机尾连线校正）让机头朝上，归一化到 `0 0 100 100`。
- 颜色从原图的青绿 `#7fd6d8` 往蓝挪了一档：`#8ed6f4 → #63c0e9 → #4aa9d8` 渐变。
- 轮廓路径存在 `PLANE_SVG` 常量里，重描轮廓的话直接换那段 path。

## 1.7.1 荧光棒改成五月天官方款 + 蓝纸飞机

用户给了官方应援棒的实拍图，要求照那个形象做，并且发光部分要会变色；彩带换成演唱会喷的蓝纸飞机。

**荧光棒**（`.stick` 里是四层 `.glow` + 一个 SVG）

- 管身按官方款画：**米白半透明管 + 彩色印花**（皇冠、六只彩色笑脸、蓝花、音符、星星）+ **蓝色硅胶握把圈 + 白色爪印**，握把在管身 59% 处（真机就是在这个位置）。
- 印花是内联 SVG（`viewBox 0 0 26 254`），所以任何尺寸都不糊；`<symbol id="face">` 复用笑脸，本体吃 `currentColor`。
- **变色**：蓝 → 黄 → 粉 → 绿，3.2 秒一轮，正好一次应援走完。四层各带同色 `box-shadow` 光晕，`lightUp` **硬切不渐变**——真实 LED 换色就是一下跳过去，交叉淡入淡出中间会出现「没光」的灰点。
- `fill-opacity: .4` 是关键：管身太实，底下的变色光透不出来；太透，米白的「磨砂塑料」感就没了。
- **光晕模糊半径跟 `--pet-w` 联动**（`.085 / .18`），固定 px 在大号下会显得没光。
- 尺寸：宽 8.4% / 高 41%（原来 3.2% × 64%，像筷子戳到头顶）。应援时身体缩到 84%。

**蓝纸飞机**（`.plane`）

- 外层 `.plane` 管下落，内层 `.pw` 管左右飘 + 翻转，两层各跑各的，不会互相打架。
- 5 架起手，之后每两拍补 3 架；边长 `--pet-w * .10`，小号下也认得出。
- 纸飞机比彩带慢（2.6~4s），会落在应援结束后还在飘，像真演唱会。

**踩过的坑**

- 棒子保持 V 字内倾 2°~9°，**外倾超过 2° 就被原生窗口裁掉**（窗口宽度 == 宠物宽度）。
- 想加大外挥幅度必须先让原生窗口比宠物宽，但那会回到气泡撑窗导致的画面抖动。

## 1.5.3 应援动作（荧光棒 + 彩带）

点一下卜卜 = 念一句歌词 + 掏出两根荧光棒跟着节拍摇 + 摇滚点头 + 彩带飘落，3.2 秒（6 拍）自动收场。

- **荧光棒**按五月天演唱会那种**蓝白冷光管**做：细长管身 + 短黑手柄 + 顶端白帽，`box-shadow` 三层叠出光晕。
- **应援时整只卜卜缩到 88%**（`.scale-layer`），两侧才有空间。荧光棒在 `.show` 层，不在缩放层里，所以身体变小、棒子不跟着缩。
- **窗口宽度 = 宠物宽度**，超出会被原生窗口直接裁掉——这是硬限制。所以在 300×420 的画布里，棒长 269px 时最多只能外倾 2° 左右。**棒子只能内倾（V 字）+ 小幅度摆动**，别再加大倾角。
- **彩带**：10 片起手，之后每两拍补 3 片，尺寸按 `--pet-w` 等比（`.022 / .055`），小号下不会显得太粗。
- **词库扩充**：idle 从 12 条加到 50 条，angry 5 条加到 15 条（`www/lyrics.js`）。
- 顺带把 `.fx` 移到缩放层外面，气泡窗在上方不会挡住上浮的小音符；小音符改到身体两侧起飞。

## 1.4.1 描边回退

试过黑色细边（待机 黑硬 2.8px + 柔光 6px/26%，生气 近白 2.4px），真机看过**否决**了：黑线在花壁纸上像线稿，但丢掉了毛绒玩具的柔和感。已还原成原来的白边：

| 形态 | 现在 |
|---|---|
| 待机（橙） | 白 硬 1.5px + 柔光 7px/32% |
| 生气（蓝） | 白 硬 1.5px + 柔光 7px/32% |

`tools/make_outline.py` 留着，想再调参数直接跑，别改 `www/assets/` 里的成品图。

## 1.4.0 动画重做

**动画**

- **拆成两层**：`.rig` 只跑呼吸（一直不停），`#pet` 只跑一次性动作。以前两个动画压在同一元素上，跳完呼吸从 0% 重来，看着像「抽一下」。
- 呼吸 3.6s，吸气略快、顶部停一下、呼气慢落，比对称 ease-in-out 更像活物。
- 跳：下蹲蓄力 → 蹬地拉伸 → 落地压扁 → 小幅回稳，1.15s。
- 歪头：歪过去停一下再回，回来带一点过冲。
- **点击新增挤压回弹**（0.38s）+ 白色小涟漪。
- 眨眼三成概率连眨两下；随机小动作 6~11 秒一次，刚被戳过 1.2 秒内不抢戏。
- 生气抖动加了挤压，呼吸同步停掉。


## 1.3.0 动作幅度加大

| 动作 | 之前 | 现在 |
|---|---|---|
| 呼吸 | scale 1.022/.982，4.2s | **scale 1.055/.945** + 上下浮 2%，**3.2s** |
| 随机小动作 | 跳 -6%、转 ±3° | **跳 -14%、转 ±7°**，频率 4~8 秒一次 |
| 歪头 | ±4° | **±8°** + 轻微缩放 |
| 生气抖动 | ±2px / 1.1° | **±4px / 2.2°** + 挤压 |
| 撞边果冻 | 压扁 0.90、过冲 3.2、520ms | **压扁 0.84、过冲 4.6、620ms** |

## 1.2.0

- **果冻吸附**：拖到离屏幕边 26dp 以内会被磁吸贴边；撞边瞬间压扁到 0.90，
  再用 `OvershootInterpolator(3.2)` 回弹 520ms——就是「duang」那一下。
- **白边再减一档**：硬描边 1.5px + 柔光 7px/32%（上一版是 2.5px / 45%）。
- **震动放慢**：波形从 `[0,90,160,90,260]` 改成 `[0,45,600,45,900]`，
  一次只震 45ms，中间停 0.6 / 0.9 秒，不再嗡嗡嗡。

## 1.1.0

- **白边细化**：硬描边从 4px 降到 2.5px（画布尺度，约 1dp），外面加一圈 6px 的高斯柔光（45% 白）。
  效果从「贴纸描边」变成「毛绒玩具的轮廓光」，仍然能在花壁纸上分出来。对比图 `docs/verify-outline-v2.png`
- **尺寸整体缩 20%**：小 95→**76** / 中 120→**96** / 大 150→**120**（dp）。
  真机实测窗口宽 228 / 288 / 360 px（×3 density），比原来小一圈。

## 1.0.0 真机验证结果（华为 LYA-AL00 / Android 10）

| 项目 | 结果 |
|---|---|
| 白边 | ✅ 深色/花哨壁纸上轮廓清晰，截图见 `docs/verify-outline.png` |
| 屏幕内限制 | ✅ 拖到左上角停在 `(0,0)`，拖到右下角停在 `x=795`（= 1080−285），拖不出去 |
| 生气震动 | ✅ `dumpsys vibrator` 抓到 `Waveform{[0,90,160,90,260], mRepeat=0}`，opPkg=com.bubu.pet；6.8 秒后 `mCurrentVibration=null` 自动停 |
| 连点 5 下变蓝 | ✅ 截图 `docs/verify-angry.png` |
| 长按 0.8s 进设置 | ✅ |

## 0.9.2

- **白色描边**：把白边直接烘进 PNG（`body_outline.png` / `bubu-angry-outline.png`），
  运行时零开销，任何壁纸上都能和背景分开。
- **屏幕四周限制**：拖动时整只卜卜被限制在屏幕内（`0 ≤ x ≤ 屏宽-宽`，
  底部给导航栏留 48dp），拖不出去。
- **生气震动**：`Bridge.vibrateStart()` 用波形循环震（90ms 震 / 160ms 停 / 90ms 震 / 260ms 停），
  消气时 `vibrateStop()`；加了 `VIBRATE` 权限。

## 0.9.1（修「卜卜直接不见了」）

**根因**：`www/float.html` 被 `index.html`（设置页）覆盖了——两个文件内容完全一样（8030 字节）。
悬浮窗加载的其实是设置页，所以屏幕上看到的是"设置页的一小块"，卜卜当然不出来。

我把 `float.html` 整份重写（待机 + 生气 + 呼吸/歪头/眨眼 + 连点 + 长按 + 提醒），
并在构建后加了校验：`float.html` 和 `index.html` 不能一样。

真机验证：连点 5 下 → 蓝色怒卜卜 + 冒火 + 「你戳到我胡萝卜须了」。

## 0.9.0（修「连点没有蓝卜卜」）

上一版**根本没生效**：`float.html` 里那段点击处理还是老的（"气泡露着时再点一下 = 去设置"），
我的连点计数补丁没匹配上，所以点两下就跳设置去了。现在把手势处理整段重写了：

- 单击 → 念歌词
- **4 秒内点第 5 下 → 蓝色怒卜卜**（冒火 + 蓝光晕 + 抖动 6.8 秒）
- 长按 0.8 秒 → 设置
- 日志里能看到每次点击的计数（`BUBUJS: tap N angry=false`），已用 adb 验证计数正确

## 0.8.0

- **蓝色怒卜卜**：和 PC 一样的判定——3 秒内点超过 5 下变蓝，冒火 + 蓝色光晕 + 抖动，6.8 秒自己消气。
- **设置页新增三行**：说句话 / 惹他生气 / 开机自启。
- **版本号**：设置页底部显示 `卜卜 vX.Y.Z`（从 PackageManager 读）。
- 开机自启走 `BOOT_COMPLETED` 广播，开关存在 SharedPreferences，没有悬浮窗权限时不会硬起。

## 0.7.0 真机复测后修的

| 你反馈的 | 根因 | 修法 |
|---|---|---|
| 点击会抖动 / 气泡偏移 | 气泡是网页里的 div，为了放得下要**动态改悬浮窗尺寸**，窗口一改页面重排，卜卜就跟着抖；靠边时还要夹 x，于是气泡和卜卜一起偏 | 气泡改成**原生 TextView 独立小窗**（`TYPE_APPLICATION_OVERLAY` + `NOT_TOUCHABLE`），宠物窗口尺寸从头到尾不动 |
| 不能连点 | 每一次 `say()` 里都在调 `bridge.expandUp/expandBubble`，Java 侧改了签名后 JS 抛异常，气泡只显示空壳，看起来像"点了没反应" | 删掉所有改窗口的调用，JS 只调 `bridge.say(text)`；长按阈值 600ms→800ms（手慢时容易被误判成长按） |
| 改了代码手机上没变化 | WebView 缓存了 `file://` 页面 | 页面 URL 加时间戳 + `LOAD_NO_CACHE` + `clearCache` |

## 0.6.0 真机复测后修的

| 你反馈的 | 原因 | 修法 |
|---|---|---|
| 动画和 PC 不一致 | 悬浮页自己写了一套（4s、50% 关键帧），PC 是 4.2s、42% 关键帧，还少了随机小动作 | 关键帧、时长、origin 全部照抄 PC 的 `style.css`，并补上 5.5~11.5 秒一次的「跳一下 / 歪左 / 歪右」 |
| 点了会漂移 | 气泡展开时窗口对称变宽，卜卜是居中的，靠近屏幕边缘夹边后卜卜就被推走了 | 展开时分别计算左右能伸多少，用 `padding` 把卜卜按回原屏幕位置；气泡自己再夹在窗口里 |
| 眼睛跑出来 | 点击时我给瞳孔加了 `translate(6%)`，瞳孔图层是整张画布，一挪就飞出眼睛 | 删掉这个效果 |
| 不能连点 | 主要是上面几个问题叠加（点完位置变了、眼睛飞了） | 修完后每次点都会重新念一句；长按 0.6 秒才进设置 |

## 0.5.0 真机复测后修的

| 你反馈的 | 真正的原因 | 修法 |
|---|---|---|
| 切大小不实时 | 窗口尺寸变了，但页面里的 `--pet-w` 是启动时从 URL 拿的，卜卜本身不变 | 改尺寸时**重建 WebView**（带新的 `?w=`），窗口和画面一起变。顺带修了一个致命 bug：给眼睛加 class 时把绝对定位弄丢了，整只卜卜被挤出窗口（画面全空） |
| 启动 logo 变形 | `splash.png` 被当成窗口背景，系统按屏幕比例拉伸 | 换成 `layer-list`：纯色底 + `bitmap gravity=center`，图标永远不缩放 |
| 没有动画 | 悬浮窗那个页面是静态的 | 加了呼吸（4s 缩放）+ 随机眨眼（3~6s 一次，眼白瞳孔一起压扁） |
| 点一下就弹设置 | 之前"再点一下 = 设置" | 改成**长按 0.6 秒**进设置，单击只念歌词 |

## 0.4.0 真机复测后修的

| 你反馈的 | 原因 | 修法 |
|---|---|---|
| 拖动不流畅 | 拖动走 JS→原生桥，每个 move 事件都要跨线程 + 重排一次窗口 | 拖动整段搬到原生 `DragHost`（`onInterceptTouchEvent` 超阈值就劫持），手指动多少窗口走多少，实测 1:1 |
| 改大小不能实时改 | 只是写 SharedPreferences，再靠 `startService` 让服务自己读，有延迟/竞态 | `PetService.INSTANCE.setWidthNow()` 直接改，实测 小285 / 中360 / 大450 立刻变 |
| 设置页左上角卜卜没眼睛 | 用的是 `body.png`——眼睛本来就是单独图层，body 上的眼睛被挖掉了 | 换成合成好的 `pet-icon.png`（身体+眼白+瞳孔） |
| 桌面图标变形/太小 | 直接把 300×420 的竖图塞进方形图标，透明边太多被系统裁 | 重做：奶油底圆角方 + 卜卜占 74% 高，按 mdpi~xxxhdpi 重新出图 |

## 0.3.0 在真机上修掉的问题

手机是华为 LYA-AL00 / Android 10，用 adb 实际跑出来的：

| 现象 | 原因 | 修法 |
|---|---|---|
| 点一下卜卜就闪退 | `@JavascriptInterface` 跑在 WebView 的 JS 线程，直接调 `WindowManager.updateViewLayout` → `IllegalStateException` | 所有窗口操作 `ui.post(...)` 回主线程 |
| 拖动跟手差 3 倍 | 手指位移是 CSS px（=dp），`LayoutParams.x` 是物理像素 | 位移乘 `density` |
| 气泡被裁成一条 / 跑出屏幕 | 悬浮窗只有宠物那么大；宠物靠右时气泡右半截在屏幕外 | 露气泡时窗口临时加宽加高，并按屏幕边界夹住 x |
| 点气泡没反应，还多蹦一句歌词 | 气泡是 `#pet` 的子元素，事件冒泡到宠物 | 气泡上 `stopPropagation`；并且**再点一下宠物也能进设置** |
| 设置页按钮显示"让卜卜出来"但卜卜已经在外面 | 页面上的 `running` 是本地变量，和 Service 不同步 | Service 把运行状态写进 SharedPreferences，设置页启动时读 |

## 现在是什么形态（0.3.0）

- **真悬浮窗**：`PetService` 用 `TYPE_APPLICATION_OVERLAY` 把 WebView 浮在所有 App 上面，
  可以拖到任意位置，位置记在 SharedPreferences
- **点一下**卜卜 → 念一句歌词；**点它头上的气泡**（或长按 0.6 秒）→ 打开设置页
- 设置页：开关悬浮窗、大中小三档（95/120/150dp）、喝水/起身/上厕所三个提醒
- 提醒跑在悬浮窗的 JS 里（服务活着就一直跑），设置改了每 10 秒同步一次

## 结构

```
www/index.html     设置页（启动 App 看到的就是它，跑在 Capacitor 的 WebView 里）
www/float.html     悬浮窗里的卜卜（透明背景，跑在 PetService 的 WebView 里）
PetService.java    悬浮窗本体：WindowManager + WebView + 前台通知
MainActivity.java  设置页宿主 + 悬浮窗权限申请
```
