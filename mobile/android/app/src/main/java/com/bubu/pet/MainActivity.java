package com.bubu.pet;

import android.app.DownloadManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;

import java.io.File;

/**
 * 启动页 = 设置界面。从这里开/关悬浮卜卜、改大小、开提醒。
 * 悬浮窗本体在 PetService 里。
 */
public class MainActivity extends BridgeActivity {

    private static final int REQ_OVERLAY = 41;
    private static final int REQ_NOTIFY = 42;

    /** 从悬浮窗的「有更新」气泡点进来：页面加载后自动把更新说明弹出来 */
    public static final String EXTRA_OPEN_UPDATE = "openUpdate";
    private boolean openUpdateOnLoad = false;

    /* ---------- 更新包下载 ---------- */
    private final Handler ui = new Handler(Looper.getMainLooper());
    private long dlId = -1;
    private Runnable dlTick;

    /** 更新说明还开着：回到 App 时卜卜继续让开，别压在说明文字上 */
    private boolean sheetOpen = false;
    /** 正在去装更新包：这时候卜卜要躲着，别挡系统安装器的按钮 */
    private boolean installerRun = false;

    /** 安装窗口可能一直不开或者用户直接回桌面，过一会儿就把「装包中」这个状态解掉 */
    private final Runnable releaseInstallerFlag = () -> {
        installerRun = false;
        // 走到这儿说明人已经离开 App 了（回前台时 onResume 会把这个定时器撤掉），卜卜该回到桌面上
        if (PetService.INSTANCE != null) PetService.INSTANCE.setOverlayVisible(true);
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE);

        // 从更新气泡点进来：记下来，页面初始化时用 consumeOpenUpdate() 取走
        openUpdateOnLoad = getIntent() != null
                && getIntent().getBooleanExtra(EXTRA_OPEN_UPDATE, false);

        // 长按选了「锁屏」但还没授权：从悬浮窗点进来时顺手把系统授权框弹出来
        maybeAskLockQuick();

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView w = this.bridge.getWebView();
            w.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
            w.clearCache(true);
            w.setBackgroundColor(Color.parseColor("#f2ede6"));
            w.addJavascriptInterface(new SettingsBridge(), "AndroidPet");
        }

        askNotifyPermission();
        // 闹钟在「强制停止」后会丢，每次打开 App 都重排一遍（幂等，开着的不受影响）
        ReminderScheduler.apply(this,
                getSharedPreferences("pet", MODE_PRIVATE).getString("reminders", "[]"));
        // 兜底任务也挂上：开机广播被系统拦了，它还有机会把卜卜叫回来
        Watchdog.ensure(this);
        // release 包启动时初始化统计 SDK（debug 包内部直接 return）
        Stat.onLaunch(this);
    }

    /** Android 13+ 通知要单独授权，不然息屏提醒发不出来 */
    private void askNotifyPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFY);
    }

    private boolean canNotify() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
    }

    /** 有没有「在其他应用上层显示」的权限 */
    private boolean canOverlay() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return Settings.canDrawOverlays(this);
    }

    private void askOverlay() {
        if (canOverlay()) return;
        Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()));
        startActivityForResult(i, REQ_OVERLAY);
    }

    private void startPet() {
        if (!canOverlay()) {
            askOverlay();
            Toast.makeText(this, "先允许「显示在其他应用上层」，卜卜才能浮出来", Toast.LENGTH_LONG).show();
            return;
        }
        startForegroundService(new Intent(this, PetService.class));
        getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("wanted", true).apply();
        Toast.makeText(this, "卜卜出来了，拖动它换个位置", Toast.LENGTH_SHORT).show();
    }

    private void stopPet() {
        stopService(new Intent(this, PetService.class));
        // 用户主动收起：看门狗不许再把它偷偷拉起来
        getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("wanted", false).apply();
        Toast.makeText(this, "卜卜回家了", Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_OVERLAY && canOverlay()) startPet();
    }

    /* ======================= 更新包：下载 + 安装 ======================= */

    private File apkFile() {
        File dir = new File(getExternalFilesDir(null), "apk");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, "bubu-update.apk");
    }

    /** 没有「安装未知应用」权限时系统安装器不会弹，先把人送过去 */
    private boolean ensureInstallPermission() {
        if (Build.VERSION.SDK_INT < 26) return true;
        if (getPackageManager().canRequestPackageInstalls()) return true;
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            try { startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)); } catch (Exception ignored) { }
        }
        Toast.makeText(this, "允许「安装未知应用」，回来再点一次更新", Toast.LENGTH_LONG).show();
        return false;
    }

    private void startDownload(String url) {
        if (url == null || url.isEmpty()) { toast("没拿到下载地址，检查一下网络"); return; }
        if (!ensureInstallPermission()) {
            // 告诉页面别傻等：得先去把「安装未知应用」打开
            callJs("window.__onDownload && window.__onDownload(-2)");
            return;
        }

        File target = apkFile();
        if (target.exists() && !target.delete()) { /* 系统会自己覆盖 */ }

        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        req.setTitle("我的卜卜");
        req.setDescription("正在下载新版本…");
        req.setMimeType("application/vnd.android.package-archive");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
        req.setDestinationInExternalFilesDir(this, null, "apk/bubu-update.apk");

        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) { toast("系统下载服务不可用"); return; }
        try {
            dlId = dm.enqueue(req);
        } catch (Exception e) {
            toast("下载失败：" + e.getMessage());
            return;
        }
        callJs("window.__onDownload && window.__onDownload(0)");
        watchDownload(dm);
    }

    /** 每 400ms 问一次下载进度，推给页面；下完直接拉安装器 */
    private void watchDownload(DownloadManager dm) {
        if (dlTick != null) ui.removeCallbacks(dlTick);
        dlTick = new Runnable() {
            @Override public void run() {
                DownloadManager.Query q = new DownloadManager.Query().setFilterById(dlId);
                int pct = -1;
                boolean done = false;
                Cursor c = null;
                try {
                    c = dm.query(q);
                    if (c != null && c.moveToFirst()) {
                        int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                        long so = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                        long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                        pct = total > 0 ? (int) (so * 100 / total) : 0;
                        done = status == DownloadManager.STATUS_SUCCESSFUL;
                        if (status == DownloadManager.STATUS_FAILED) pct = -1;
                    }
                } catch (Exception ignored) {
                    pct = -1;
                } finally {
                    if (c != null) c.close();
                }
                callJs("window.__onDownload && window.__onDownload(" + pct + ")");
                if (done) { installApk(); return; }
                if (pct >= 0) ui.postDelayed(this, 400);
            }
        };
        ui.post(dlTick);
    }

    private void installApk() {
        File f = apkFile();
        if (!f.exists()) { toast("安装包不见了，重下一次"); return; }
        try {
            // 卜卜是悬浮在所有应用上面的，会压住安装器的「继续/安装」按钮，装的时候先收起来
            installerRun = true;
            if (PetService.INSTANCE != null) PetService.INSTANCE.setOverlayVisible(false);
            // 兜底：万一用户从安装器直接回桌面（没走 onResume），过一分钟把卜卜放回来
            ui.removeCallbacks(releaseInstallerFlag);
            ui.postDelayed(releaseInstallerFlag, 60000);
            Uri u = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(u, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            toast("拉起安装器失败：" + e.getMessage());
        }
    }

    private void callJs(String js) {
        runOnUiThread(() -> {
            WebView w = (bridge != null) ? bridge.getWebView() : null;
            if (w != null) w.evaluateJavascript(js, null);
        });
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onResume() {
        super.onResume();
        installerRun = false;
        ui.removeCallbacks(releaseInstallerFlag);
        // 回到 App：弹窗还开着就让卜卜继续躲着，关掉了才放回来
        // （从安装器回来也是这条路，兜住「装完/取消安装」两种结果）
        if (PetService.INSTANCE != null) PetService.INSTANCE.setOverlayVisible(!sheetOpen);
        // 刚才可能去系统里授权了设备管理：回前台让页面重新读一次「锁屏授权好了没」
        WebView w = (bridge != null) ? bridge.getWebView() : null;
        if (w != null) w.evaluateJavascript("window.__petResume && window.__petResume()", null);
    }

    @Override
    public void onStop() {
        super.onStop();
        // 用户按 Home / 切到别的 App 走了：桌面上的卜卜得回来。
        // 只有「正要去装更新包」这一种情况例外，那时候卜卜必须躲着，不能挡安装按钮。
        if (!installerRun && PetService.INSTANCE != null) PetService.INSTANCE.setOverlayVisible(true);
    }

    /** 设置页已经开着时又点了悬浮窗的气泡：直接让页面把更新说明弹出来 */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra(EXTRA_OPEN_UPDATE, false)) {
            openUpdateOnLoad = true;
            openUpdateInPage();
        }
        // 长按「锁屏」没授权被带进来：页面已经在后台时不会走 onCreate，这里补一次
        maybeAskLockQuick();
    }

    /** 带了 askLockQuick 就弹系统授权框；页面刚起来时小程序可能还没画完，稍等一下 */
    private void maybeAskLockQuick() {
        Intent it = getIntent();
        if (it == null || !it.getBooleanExtra("askLockQuick", false)) return;
        it.removeExtra("askLockQuick");     // 只处理一次，别每次回前台都弹
        ui.postDelayed(() -> {
            if (!QuickLaunch.lockReady(MainActivity.this)) QuickLaunch.askLockAdmin(MainActivity.this);
        }, 700);
    }

    /** 页面可能还没加载完，隔一下重试一次；`__openUpdate` 自己会再刷一次更新信息 */
    private void openUpdateInPage() {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final WebView w = this.bridge.getWebView();
        final String js = "window.__openUpdate && window.__openUpdate()";
        for (long d : new long[]{260, 900}) {
            w.postDelayed(() -> w.evaluateJavascript(js, null), d);
        }
    }

    /**
     * 安卓返回键 / 侧滑返回：二级界面（快捷抽屉、更新弹窗）或天气二级页开着时先关它，
     * 别直接退出 App。页面里的 __petBack / __wxBack 返回 true 表示它吃了这次返回。
     */
    @Override
    public void onBackPressed() {
        WebView w = (bridge != null) ? bridge.getWebView() : null;
        if (w == null) { super.onBackPressed(); return; }
        w.evaluateJavascript(
                "(function(){try{return (window.__petBack && window.__petBack()) "
                        + "|| (window.__wxBack && window.__wxBack()) ? true : false}catch(e){return false}})()",
                value -> { if (!"true".equals(value)) runOnUiThread(this::exitByBack); });
    }

    private void exitByBack() { super.onBackPressed(); }

    @Override
    public void onDestroy() {
        if (dlTick != null) ui.removeCallbacks(dlTick);
        super.onDestroy();
    }

    public class SettingsBridge {
        @JavascriptInterface
        public boolean hasOverlayPermission() {
            return canOverlay();
        }

        @JavascriptInterface
        public void showPet() {
            runOnUiThread(() -> startPet());
        }

        @JavascriptInterface
        public void hidePet() {
            runOnUiThread(() -> stopPet());
        }

        @JavascriptInterface
        public void setPetWidth(int px) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putInt("petWidth", px).commit();
            if (PetService.INSTANCE != null) PetService.INSTANCE.setWidthNow(px);   // 立刻生效
        }

        @JavascriptInterface
        public void saveReminders(String json) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putString("reminders", json).apply();
            ReminderScheduler.apply(MainActivity.this, json);      // 改完立刻重排闹钟
        }

        /** 通知权限有没有（Android 13+ 需要） */
        @JavascriptInterface
        public boolean notificationsAllowed() {
            return canNotify();
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "找不到通知设置，去系统设置里找「我的卜卜」", Toast.LENGTH_LONG).show();
                }
            });
        }

        /** 跳到各厂商的「自启动管理」。华为默认会把第三方应用的自启掐掉，必须手动放行 */
        @JavascriptInterface
        public void openAutostartSettings() {
            runOnUiThread(() -> {
                /* 华为这两个页面是受保护组件，没 com.huawei.permission.external_app_settings.USE_COMPONENT
                   就会被 SecurityException 顶回来，掉到普通「应用信息」页（那儿根本没有自启开关）。 */
                String[][] targets = {
                        {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                        {"com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"},
                        {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
                        {"com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                        {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
                        {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
                        {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
                        {"com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity"},
                };
                for (String[] t : targets) {
                    try {
                        Intent i = new Intent();
                        i.setComponent(new ComponentName(t[0], t[1]));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                        return;
                    } catch (Exception ignored) { }
                }
                // 厂商页面打不开（华为把启动管理做成了受保护组件，第三方只能跳到手机管家首页），
                // 至少把用户送到「应用启动管理」旁边，再把路径说一遍
                try {
                    Intent i = new Intent();
                    i.setComponent(new ComponentName("com.huawei.systemmanager",
                            "com.huawei.systemmanager.mainscreen.MainScreenActivity"));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                    Toast.makeText(MainActivity.this,
                            "点「应用启动管理」→ 我的卜卜 → 关掉自动管理，打开「自启动」",
                            Toast.LENGTH_LONG).show();
                    return;
                } catch (Exception ignored) { }

                // 实在跳不过去：退到应用详情页，并把路径说清楚
                try {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + getPackageName())));
                    Toast.makeText(MainActivity.this,
                            "设置 → 应用 → 应用启动管理 → 我的卜卜：关掉自动管理，打开「自启动」",
                            Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "请到「设置 → 应用 → 我的卜卜」里允许自启动", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public String loadReminders() {
            return getSharedPreferences("pet", MODE_PRIVATE).getString("reminders", "[]");
        }

        /* ---------------- 长按快捷功能 ---------------- */

        /** 当前选中项（很小，同步返回）：{kind, pkg, name, lockReady} */
        @JavascriptInterface
        public String quickPick() {
            return QuickLaunch.pickJson(MainActivity.this);
        }

        /** 应用清单有一百多个包、图标要现画，扔后台线程，算完回调 window.__onQuickList(json) */
        @JavascriptInterface
        public void loadQuickList() {
            final Context ctx = getApplicationContext();
            new Thread(() -> {
                String json = QuickLaunch.listJson(ctx, false);
                callJs("window.__onQuickList && window.__onQuickList("
                        + org.json.JSONObject.quote(json) + ")");
            }, "quick-list").start();
        }

        @JavascriptInterface
        public void quickSet(String kind, String pkg) {
            QuickLaunch.set(MainActivity.this, kind, pkg);
        }

        /** 只要当前选中那一个应用的图标（很轻）：进程刚重启、应用清单还没拉时用 */
        @JavascriptInterface
        public String quickIcon(String pkg) {
            return QuickLaunch.iconFor(MainActivity.this, pkg);
        }

        /** 锁屏有没有拿到设备管理授权 */
        @JavascriptInterface
        public boolean quickLockReady() {
            return QuickLaunch.lockReady(MainActivity.this);
        }

        /** 弹系统授权框（只声明了 force-lock，框里只写「锁屏」） */
        @JavascriptInterface
        public void quickLockActivate() {
            runOnUiThread(() -> QuickLaunch.askLockAdmin(MainActivity.this));
        }

        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "?";
            }
        }

        @JavascriptInterface
        public int versionCode() {
            return UpdateChecker.localCode(MainActivity.this);
        }

        /** "debug" 或 "release"：两种包各自只认自己那条更新通道 */
        @JavascriptInterface
        public String channel() {
            return UpdateChecker.channel(MainActivity.this);
        }

        /** 缓存的检查结果，秒回；页面先用它画，再去 refreshUpdate 拉新的 */
        @JavascriptInterface
        public String updateInfo() {
            return UpdateChecker.resultJson(MainActivity.this);
        }

        /** 后台拉一次 update.json，结果回调到 window.__onUpdate(json) */
        @JavascriptInterface
        public void refreshUpdate() {
            UpdateChecker.check(MainActivity.this, json -> {
                callJs("window.__onUpdate && window.__onUpdate("
                        + org.json.JSONObject.quote(json) + ")");
            });
        }

        /**
         * 是不是从悬浮窗的「有更新 ❗」气泡点进来的。
         * 只认一次：页面初始化时取走，之后就当作普通打开。
         */
        @JavascriptInterface
        public boolean consumeOpenUpdate() {
            boolean v = openUpdateOnLoad;
            openUpdateOnLoad = false;
            return v;
        }

        /** 弹更新说明时让卜卜先躲开，关上再回来（不然它正好压在说明文字上） */
        @JavascriptInterface
        public void setPetOverlayVisible(boolean on) {
            // 记下弹窗状态：切到后台再回来时，靠它判断卜卜该不该继续躲着
            sheetOpen = !on;
            if (PetService.INSTANCE != null) PetService.INSTANCE.setOverlayVisible(on);
        }

        @JavascriptInterface
        public void downloadUpdate(String url) {
            runOnUiThread(() -> startDownload(url));
        }

        @JavascriptInterface
        public boolean getAutostart() {
            // 默认开着：用户装上就希望开机能看到卜卜
            return getSharedPreferences("pet", MODE_PRIVATE).getBoolean("autostart", false);
        }

        @JavascriptInterface
        public void setAutostart(boolean on) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("autostart", on).commit();
        }

        /** 提醒声音开关：息屏通知时要不要播自定义提示音（默认开） */
        @JavascriptInterface
        public boolean getSoundOn() {
            return getSharedPreferences("pet", MODE_PRIVATE).getBoolean("soundOn", true);
        }

        @JavascriptInterface
        public void setSoundOn(boolean on) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("soundOn", on).commit();
        }

        /** 陀螺仪开关：倾斜手机让卜卜左右走（默认关，贴在两边时不动） */
        @JavascriptInterface
        public boolean getGyroOn() {
            return getSharedPreferences("pet", MODE_PRIVATE).getBoolean("gyroOn", false);
        }

        @JavascriptInterface
        public void setGyroOn(boolean on) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("gyroOn", on).commit();
            // 立刻反映到悬浮窗：打开就开始收加速度，关掉就摘传感器
            if (PetService.INSTANCE != null) PetService.INSTANCE.setGyroOnPublic(on);
        }

        /** 显示天气开关：每天首次亮屏头顶挂半小时天气（默认开） */
        @JavascriptInterface
        public boolean getWeatherOn() {
            return getSharedPreferences("pet", MODE_PRIVATE).getBoolean("weatherOn", true);
        }

        @JavascriptInterface
        public void setWeatherOn(boolean on) {
            getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("weatherOn", on).commit();
            // 立刻反映到悬浮窗：关掉就撤掉气泡，打开就等下面这次刷新拿到数据再挂
            if (PetService.INSTANCE != null) PetService.INSTANCE.setWeatherOnPublic(on);
            // 18:00 的明日播报跟着开关走
            if (on) TomorrowReport.schedule(MainActivity.this);
            else TomorrowReport.cancel(MainActivity.this);
        }

        /** 当前天气城市：IP 定位的结果（只读展示） */
        @JavascriptInterface
        public String getWeatherCity() {
            return getSharedPreferences("pet", MODE_PRIVATE).getString("weatherCity", "");
        }

        /** 上次拉到的完整天气 JSON，页面先拿它画，不用干等网络 */
        @JavascriptInterface
        public String weatherCache() {
            return getSharedPreferences("pet", MODE_PRIVATE).getString("weatherJson", "");
        }

        /**
         * 拉天气（开关打开、页面打开时调）。
         * 1 小时内已经有数据就直接给缓存，不打接口 —— 开关来回切、页面反复打开
         * 都不该每次都发一次请求。超过 1 小时才真的去拉。
         * 结果回调到 window.__onWeather(json)。
         */
        @JavascriptInterface
        public void refreshWeather() {
            String fresh = WeatherFetcher.freshJson(MainActivity.this);
            if (!fresh.isEmpty()) {
                callJs("window.__onWeather && window.__onWeather("
                        + org.json.JSONObject.quote(fresh) + ")");
                return;
            }
            fetchWeather();
        }

        /** 强制拉一次（设置页「重新定位」按钮）：不管缓存新旧，重新定位 + 请求 */
        @JavascriptInterface
        public void refreshWeatherForce() {
            // 清掉时间戳，让这次请求的结果算「新拉的」
            getSharedPreferences("pet", MODE_PRIVATE).edit()
                    .remove("weatherAt").apply();
            fetchWeather();
        }

        private void fetchWeather() {
            WeatherFetcher.fetch(MainActivity.this, true, w -> {
                String json = (w == null) ? "{\"ok\":false}" : w.toJson();
                callJs("window.__onWeather && window.__onWeather("
                        + org.json.JSONObject.quote(json) + ")");
                if (w != null && PetService.INSTANCE != null) {
                    PetService.INSTANCE.showWeatherPublic(w.shortText());
                }
            });
        }

        /**
         * 自启自检：把「这次开机有没有收到系统广播」摊开给设置页看。
         * bootCount 是系统开机次数，seenCount 是我们收到广播时记下的那个值；
         * 两者不等 → 这次开机广播根本没到我们手上（被厂商的自启动管理拦了）。
         */
        @JavascriptInterface
        public String bootStatus() {
            SharedPreferences sp = getSharedPreferences("pet", MODE_PRIVATE);
            org.json.JSONObject o = new org.json.JSONObject();
            try {
                o.put("bootCount", BootReceiver.bootCount(MainActivity.this));
                o.put("seenCount", sp.getInt("bootSeenCount", -2));
                o.put("seenAt", sp.getLong("bootSeenAt", 0));
                o.put("action", sp.getString("bootAction", ""));
                o.put("result", sp.getString("bootResult", ""));
                o.put("autostart", sp.getBoolean("autostart", false));
                o.put("running", PetService.INSTANCE != null);
            } catch (Exception ignored) { }
            return o.toString();
        }

        @JavascriptInterface
        public void sayNow() {
            if (PetService.INSTANCE != null) PetService.INSTANCE.sayNowPublic();
        }

        @JavascriptInterface
        public void cheerNow() {
            if (PetService.INSTANCE != null) PetService.INSTANCE.cheerNowPublic();
        }

        /** 「看看天气」：头顶立刻挂一次当前天气。缓存新鲜就用缓存，否则拉一次。不改开关。 */
        @JavascriptInterface
        public void showWeatherNow() {
            String fresh = WeatherFetcher.freshJson(MainActivity.this);
            if (!fresh.isEmpty()) {
                String text = getSharedPreferences("pet", MODE_PRIVATE).getString("weatherText", "");
                if (!text.isEmpty() && PetService.INSTANCE != null) {
                    PetService.INSTANCE.peekWeatherPublic(text);
                    return;
                }
            }
            WeatherFetcher.fetch(MainActivity.this, w -> {
                if (w != null && PetService.INSTANCE != null) {
                    PetService.INSTANCE.peekWeatherPublic(w.shortText());
                }
            });
        }

        @JavascriptInterface
        public void angerNow() {
            if (PetService.INSTANCE != null) PetService.INSTANCE.angerNowPublic();
        }

        @JavascriptInterface
        public boolean isPetRunning() {
            return PetService.INSTANCE != null;     // 同一个进程，直接看服务在不在
        }

        @JavascriptInterface
        public int loadPetWidth() {
            return getSharedPreferences("pet", MODE_PRIVATE).getInt("petWidth", 96);
        }
    }
}
