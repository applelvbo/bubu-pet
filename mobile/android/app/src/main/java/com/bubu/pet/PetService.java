package com.bubu.pet;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.StyleSpan;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;

/**
 * 悬浮桌宠：叠在别的 App 上面的透明 WebView。
 * 拖动在原生层做（手指一动直接挪窗口，不走 JS，所以跟手）；
 * 点按 / 气泡 / 设置还是交给网页。
 */
public class PetService extends Service {

    public static PetService INSTANCE;          // 设置页直接拿到它改尺寸

    private static final String CHANNEL_ID = "bubu_pet";
    private static final int NOTI_ID = 1001;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private WindowManager wm;
    private DragHost host;
    private WebView web;
    private WindowManager.LayoutParams lp;
    private int baseW, baseH;
    private android.widget.TextView bubble;
    /** 气泡的「代」：每次要它说话就 +1，淡出的收尾只认自己那一代 */
    private int bubbleSeq = 0;
    private android.os.Vibrator vibrator;
    private WindowManager.LayoutParams bubbleLp;
    private final Runnable hideBubble = this::hideBubbleNow;

    /* 有更新时挂在卜卜头顶的小提示（能点，点了直接去设置页并弹更新说明） */
    private android.widget.TextView tip;
    private WindowManager.LayoutParams tipLp;
    // 任何一次更新检测完成都用最新结论刷新气泡（页面先检测到更新时卜卜也能立刻挂上）
    private final UpdateChecker.Callback updateTipListener = this::maybeShowTip;

    /* ---- 天气气泡：每天首次亮屏挂半小时，平时空闲时也显示 ---- */
    private android.widget.TextView weatherBubble;
    private WindowManager.LayoutParams weatherLp;
    /** 天气气泡这一天的有效期结束时刻（epoch ms），过期前空闲时就显示 */
    private long weatherValidUntil = 0;
    private String weatherText = "";
    private boolean weatherOn = false;
    private final Runnable hideWeather = this::hideWeatherNow;
    /** 卜卜还在飞的时候收到的天气文案：落地停稳后再挂出来 */
    private String pendingWeatherText = null;
    private android.content.BroadcastReceiver screenOnReceiver;

    /* ---- 陀螺仪：拿在手里歪一歪，卜卜跟着左右走 ----
       用加速度计的重力分量算倾斜（比真陀螺仪稳、也省电，用户嘴里说的「陀螺仪」就是这个体感）。
       只在卜卜站在地面上、又没贴住左右两边时才响应；贴在边上（自动吸过去或手动放过去）一律不理。 */
    private SensorManager sensorMgr;
    private Sensor accelSensor;
    private boolean gyroOn = false;          // 用户开关
    private boolean sensorOn = false;        // 传感器当前是否注册着
    private boolean screenOff = false;       // 息屏时不收数据，省电
    private boolean cheering = false;        // 正在放「应援」：这期间不理陀螺仪
    private boolean angryPose = false;       // 正在「生气」：同样不理陀螺仪
    private float tiltNow = 0f;
    private float tiltLogged = 0f;

    private final SensorEventListener tiltListener = new SensorEventListener() {
        @Override public void onSensorChanged(SensorEvent e) {
            float ax = e.values[0], ay = e.values[1];
            /* 竖屏就是左右倾；横屏时屏幕转了，左右方向跟着换到另一根轴上。
               注意整体取反：实测手机往右歪时 ax 是正数，可那样卜卜该往右走，
               而原始值是反的——所以这里一律先翻个方向（真机已验证过一次）。 */
            float g;
            switch (screenRotation()) {
                case android.view.Surface.ROTATION_90:  g =  ay; break;
                case android.view.Surface.ROTATION_180: g =  ax; break;
                case android.view.Surface.ROTATION_270: g = -ay; break;
                default: g = -ax; break;
            }
            float raw = Math.max(-1f, Math.min(1f, g / 9.81f));
            /* 低通一下：手拿着手机总会抖，原样喂给物理会变成「卜卜抽搐」；
               时间常数约 80ms，歪的动作跟得上，抖的噪点传不过去 */
            tiltNow += (raw - tiltNow) * 0.22f;
            if (Math.abs(tiltNow - tiltLogged) > 0.15f) {      // logcat -s BUBUG 看倾斜方向对不对
                tiltLogged = tiltNow;
                Log.d("BUBUG", "tilt=" + tiltNow + " raw=" + Math.round(ax) + "," + Math.round(ay)
                        + " rot=" + screenRotation());
            }
            if (host != null) host.setTilt(tiltNow);
        }
        @Override public void onAccuracyChanged(Sensor s, int accuracy) { }
    };

    @Override
    public void onCreate() {
        super.onCreate();

        // 开机自启、被 Watchdog 拉回来都走这儿；和 MainActivity 共用一个「本进程只 init 一次」的闸
        Stat.onLaunch(this);

        /* 没有悬浮窗权限：不能直接 addView（会抛异常把进程搞崩）。
           但既然是被 startForegroundService 叫起来的，必须先兑现前台服务契约，
           再留下一条能点回设置页的通知，最后自己退出。 */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            startForegroundNotice("卜卜没能出来", "缺「显示在其他应用上层」权限，点这里去开");
            getSharedPreferences("pet", MODE_PRIVATE).edit().putString("bootResult", "no-overlay").apply();
            Log.d("BUBUBOOT", "no overlay permission, service stopped");
            stopSelf();
            return;
        }

        wm = (WindowManager) getSystemService(WINDOW_SERVICE);

        int petW = getSharedPreferences("pet", MODE_PRIVATE).getInt("petWidth", 96);
        baseW = dp(petW);
        baseH = Math.round(baseW * 420f / 300f);

        web = buildWeb(petW);

        lp = new WindowManager.LayoutParams(
                baseW, baseH,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                        : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
        // 图片左右各有 11% 透明留白：容器要往外推这么多，身体才真正贴屏幕边
        int edgePad = Math.round(baseW * 0.11f);
        int rightWall = dm.widthPixels - baseW + edgePad;
        int leftWall  = -edgePad;
        lp.x = getSharedPreferences("pet", MODE_PRIVATE).getInt("x", rightWall);
        // 靠边 24dp 内直接吸附到边（旧版存的 16dp 留白也会被吸过来），身体贴住屏幕
        if (lp.x > rightWall - dp(24)) lp.x = rightWall;
        else if (lp.x < leftWall + dp(24)) lp.x = leftWall;
        lp.y = getSharedPreferences("pet", MODE_PRIVATE).getInt("y", Math.round(dm.heightPixels * 0.62f));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        vibrator = (android.os.Vibrator) getSystemService(VIBRATOR_SERVICE);
        // Android 12+ 规范上建议用 VibratorManager 拿默认震动器，个别 ROM（VIVO 等）
        // 对旧方式 getSystemService 拿到的实例会限流，这里优先用 VibratorManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && vibrator == null) {
            try {
                android.os.VibratorManager vm = (android.os.VibratorManager) getSystemService(VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vibrator = vm.getDefaultVibrator();
            } catch (Exception ignored) { }
        }
        host = new DragHost(this, wm, lp, this);
        host.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        wm.addView(host, lp);
        host.settleAtStart();       // 刚挂上来就是静止的，state 得先算「已停稳」，不然陀螺仪不认
        INSTANCE = this;

        // 用户此刻是想要它在外面：看门狗只在这个前提下才会把它拉回来
        getSharedPreferences("pet", MODE_PRIVATE).edit()
                .putBoolean("running", true)
                .putBoolean("wanted", true)
                .apply();
        startForegroundNotice();

        // 有新版就在头顶挂个「有更新 ❗」（缓存优先，网络在后）
        checkUpdateTip();

        // 天气：注册亮屏监听 + 读开关状态。首次亮屏当天弹一次，挂 1 分钟。
        weatherOn = getSharedPreferences("pet", MODE_PRIVATE).getBoolean("weatherOn", true);
        registerScreenOnReceiver();
        TomorrowReport.schedule(this);       // 每天 18:00 播报明日天气

        // 陀螺仪开关是上次留下的状态，服务一活就按它来决定要不要收数据
        gyroOn = getSharedPreferences("pet", MODE_PRIVATE).getBoolean("gyroOn", false);
        syncSensor();
    }

    /* ---------------- 陀螺仪 ---------------- */

    /** 屏幕转了多少度：横屏时「左右」不再对应设备的 x 轴 */
    private int screenRotation() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.view.Display d = getDisplay();
                if (d != null) return d.getRotation();
            }
            return wm.getDefaultDisplay().getRotation();
        } catch (Throwable t) {
            return android.view.Surface.ROTATION_0;
        }
    }

    /** 开关 / 浮窗显隐 / 息屏都会走这里：只在真的需要的时候才挂传感器，其余时间一律摘掉 */
    private void syncSensor() {
        boolean want = gyroOn && !screenOff && host != null
                && host.getVisibility() == android.view.View.VISIBLE;
        if (want == sensorOn) return;

        if (want) {
            if (sensorMgr == null) sensorMgr = (SensorManager) getSystemService(SENSOR_SERVICE);
            if (sensorMgr == null) return;
            if (accelSensor == null) accelSensor = sensorMgr.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            if (accelSensor == null) return;         // 极少数平板没有加速度计，就当没这功能
            sensorOn = sensorMgr.registerListener(tiltListener, accelSensor,
                    SensorManager.SENSOR_DELAY_GAME);   // 约 50Hz：滑动不卡顿，也不是什么耗电大户
        } else {
            if (sensorMgr != null) sensorMgr.unregisterListener(tiltListener);
            sensorOn = false;
            tiltNow = 0f;
            if (host != null) host.setTilt(0f);
        }
    }

    /** 设置页拨了陀螺仪开关：立刻生效，不用重启服务 */
    public void setGyroOnPublic(final boolean on) {
        ui.post(() -> {
            gyroOn = on;
            syncSensor();
        });
    }

    /** 亮屏监听：每天第一次亮屏触发天气显示（挂 1 分钟，空闲时显示） */
    private void registerScreenOnReceiver() {
        try {
            screenOnReceiver = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String a = intent.getAction();
                    if (Intent.ACTION_SCREEN_OFF.equals(a)) {
                        screenOff = true;
                        syncSensor();                  // 息屏就别再收加速度了
                    } else if (Intent.ACTION_SCREEN_ON.equals(a)) {
                        screenOff = false;
                        syncSensor();
                        checkUpdateOnceADay();         // 手机今天第一次被拿起来：顺手看看有没有新版
                        onScreenOn();
                    } else if (Intent.ACTION_USER_PRESENT.equals(a)) {
                        // 解开了锁（有些机器亮屏和解锁之间会隔一会儿，这里再兜一次；重复会被闸挡掉）
                        checkUpdateOnceADay();
                    }
                }
            };
            android.content.IntentFilter f = new android.content.IntentFilter();
            f.addAction(Intent.ACTION_SCREEN_ON);
            f.addAction(Intent.ACTION_SCREEN_OFF);
            f.addAction(Intent.ACTION_USER_PRESENT);   // 解锁那一刻：比亮屏更贴近「打开手机」
            // Android 14 (targetSdk 34) 起，动态注册系统广播必须显式 exported，
            // 否则默认 NOT_EXPORTED 收不到 SCREEN_ON
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                registerReceiver(screenOnReceiver, f, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(screenOnReceiver, f);
            }
        } catch (Exception e) {
            android.util.Log.w("BubuWeather", "注册亮屏监听失败：" + e);
        }
    }

    /** 天气气泡挂多久：拿到数据后显示 1 分钟就收 */
    private static final long BUBBLE_MS = 60_000L;

    /**
     * 亮屏回调：每天第一次亮屏播一次天气（只播一次，后面再亮屏不重复打扰）。
     * 数据本身有 1 小时缓存：缓存还新就直接用，不浪费一次请求；过期了才拉新的。
     */
    private void onScreenOn() {
        if (!weatherOn) return;
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
        SharedPreferences sp = getSharedPreferences("pet", MODE_PRIVATE);
        if (today.equals(sp.getString("weatherShownDay", ""))) return;   // 今天已经播过

        String fresh = WeatherFetcher.freshJson(this);
        if (!fresh.isEmpty()) {
            sp.edit().putString("weatherShownDay", today).apply();
            String text = sp.getString("weatherText", "");
            if (!text.isEmpty()) showWeather(text);
            return;
        }
        // 缓存过期（或没有）：拉新的，拿到了才显示，失败则今天不播
        WeatherFetcher.fetch(this, w -> {
            if (w != null) {
                getSharedPreferences("pet", MODE_PRIVATE).edit()
                        .putString("weatherShownDay", today).apply();
                showWeather(w.shortText());
            }
        });
    }

    private void startForegroundNotice() {
        startForegroundNotice("卜卜在外面等你", "点这里打开设置");
    }

    private void startForegroundNotice(String title, String text) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "卜卜桌宠", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent i = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, i,
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        Notification n = b.setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(com.bubu.pet.R.mipmap.ic_launcher)
                .setContentIntent(pi)
                .setOngoing(true)
                .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTI_ID, n, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTI_ID, n);
        }
    }

    /** 尺寸变了就重建一个，保证 WebView 用新尺寸重新排版、重新绘制 */
    private WebView buildWeb(int petW) {
        WebView w = new WebView(this);
        w.setBackgroundColor(Color.TRANSPARENT);
        w.getSettings().setJavaScriptEnabled(true);
        w.setVerticalScrollBarEnabled(false);
        w.setHorizontalScrollBarEnabled(false);
        w.addJavascriptInterface(new Bridge(), "AndroidPet");
        w.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
                android.util.Log.d("BUBUJS", m.message() + " @" + m.lineNumber());
                return true;
            }
        });
        // 关缓存 + 每次带时间戳：否则改了页面手机上还是旧的
        w.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
        w.clearCache(true);
        w.loadUrl("file:///android_asset/public/float.html?w=" + petW + "&t=" + System.currentTimeMillis());
        return w;
    }

    private void showBubbleNow(final String text) {
        ui.post(() -> {
            if (host == null) return;
            final boolean fresh = bubble == null;
            // 卜卜开口说话，天气气泡先躲开，说完（淡出）再回来
            weatherDuck();
            // 这一代的气泡编号：hideBubbleNow 的收尾只对这一代有效，
            // 不然连点两下时，上一轮淡出的 endAction 会顺手把刚冒出来的气泡删掉。
            final int seq = ++bubbleSeq;

            if (fresh) {
                bubble = new android.widget.TextView(this);
                bubble.setTextColor(0xFF3A2A22);
                bubble.setTextSize(13);
                bubble.setGravity(android.view.Gravity.CENTER);
                bubble.setMaxWidth(dp(210));
                bubble.setPadding(dp(12), dp(8), dp(12), dp(8));
                android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
                bg.setShape(android.graphics.drawable.GradientDrawable.RECTANGLE);
                bg.setColors(new int[]{0xEEFFFFFF, 0xD9FFFFFF});  // 毛玻璃：上浅下略透的白磨砂
                bg.setGradientType(android.graphics.drawable.GradientDrawable.LINEAR_GRADIENT);
                bg.setCornerRadius(dp(14));
                bg.setStroke(1, 0x44FF8A4B);
                bubble.setBackground(bg);
                bubble.setElevation(dp(6));

                bubbleLp = new WindowManager.LayoutParams(
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                                : WindowManager.LayoutParams.TYPE_PHONE,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                        PixelFormat.TRANSLUCENT);
                bubbleLp.gravity = Gravity.TOP | Gravity.START;
            } else {
                /* 复用一个还亮着的气泡：只换字、只挪位置。
                   以前这里跟新建一样 alpha 归零再淡入，连点两下气泡就闪一下；
                   顺手把可能还在跑的淡出动画掐掉，把透明度扶回 1。 */
                bubble.animate().cancel();
                bubble.setAlpha(1f);
                bubble.setScaleX(1f);
                bubble.setScaleY(1f);
                Log.d("BUBUBUBBLE", "reuse seq=" + seq + " alpha=" + bubble.getAlpha());
            }

            bubble.setText(text);
            bubble.measure(android.view.View.MeasureSpec.makeMeasureSpec(dp(210), android.view.View.MeasureSpec.AT_MOST),
                    android.view.View.MeasureSpec.makeMeasureSpec(0, android.view.View.MeasureSpec.UNSPECIFIED));
            int bw = bubble.getMeasuredWidth() + dp(2);
            int bh = bubble.getMeasuredHeight();
            int screenW = getResources().getDisplayMetrics().widthPixels;
            int x = lp.x + baseW / 2 - bw / 2;
            x = Math.max(dp(6), Math.min(x, screenW - bw - dp(6)));
            int y = bubbleTopY(bh);  // 统一高度：跟天气/更新气泡同一套定位
            bubbleLp.x = x;
            bubbleLp.y = y;
            bubbleLp.width = bw;
            bubbleLp.height = bh;

            if (fresh) {
                // 位置量好了再挂上去，免得第一帧在 (0,0) 闪一下再跳过来
                bubble.setAlpha(0f);
                bubble.setScaleX(0.9f);
                bubble.setScaleY(0.9f);
                try {
                    wm.addView(bubble, bubbleLp);
                } catch (Exception e) {
                    bubble = null;          // 加不上就别留个野引用
                    return;
                }
                bubble.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(140).start();
            } else {
                try { wm.updateViewLayout(bubble, bubbleLp); } catch (Exception ignored) { }
            }

            ui.removeCallbacks(hideBubble);
            ui.postDelayed(hideBubble, 3600 + text.length() * 70L);
        });
    }

    private void hideBubbleNow() {
        if (bubble == null) return;
        final android.widget.TextView b = bubble;
        final int seq = bubbleSeq;
        // 注意别在这里 cancel()：取消进行中的动画会让属性直接跳到终值，
        // 看着就是「啪」地一下没了。直接 alpha(0) 会从当前值接着走。
        b.animate().alpha(0f).setDuration(130).withEndAction(() -> {
            // 淡出这 130ms 里如果又有人让它说话，这一代就作废：
            // 否则会把新气泡连 view 一起从窗口里删掉，看着就是「闪一下没了」
            if (seq != bubbleSeq || bubble != b) {
                Log.d("BUBUBUBBLE", "stale hide dropped seq=" + seq + " now=" + bubbleSeq);
                return;
            }
            b.setAlpha(0f);
            /* 摘窗口再等几帧：EMUI 上 removeView 之后偶尔会把淡出前那一帧
               不透明的内容再合成一次，肉眼就是「闪一下才关闭」。
               先让它稳定渲染几帧全透明，再摘，闪的就只是一片透明。 */
            ui.postDelayed(() -> {
                if (seq != bubbleSeq || bubble != b) return;
                try { wm.removeView(b); } catch (Exception ignored) { }
                bubble = null;
                // 说话气泡摘掉了，天气气泡若还在有效期内就重新露出来
                weatherResurface();
            }, 90);
        }).start();
    }

    /* ---------------- 有更新：头顶一个小气泡，点了去更新 ---------------- */

    /**
     * 每天第一次用手机时查一次更新 —— 不用打开 App，卜卜自己就知道。
     * 一天只真联网一次，其余时候这个调用一秒返回；有新版照样由监听器挂出头顶气泡。
     */
    private void checkUpdateOnceADay() {
        boolean fired = UpdateChecker.checkOncePerDay(this, null);
        if (fired) android.util.Log.i("BubuUpdate", "daily check fired");
    }

    /** 查一次更新，有新版就在卜卜头顶挂个「有更新 ❗」 */
    private void checkUpdateTip() {
        // 先拿缓存立刻画出来（有缓存就不用等网络）
        maybeShowTip(UpdateChecker.resultJson(this));
        // 常驻监听：页面或其他地方发起的检测一完成，也用最新结论刷一次气泡，
        // 避免「页面按钮出来了、卜卜头顶却没提示，要收起再放出才出现」
        UpdateChecker.addListener(updateTipListener);
        UpdateChecker.check(this, null);
    }

    private void maybeShowTip(String json) {
        try {
            org.json.JSONObject o = new org.json.JSONObject(json);
            if (o.optBoolean("hasUpdate", false)) {
                showUpdateTip(o.optString("name", ""));
            } else {
                hideTipNow();          // 已经没更新了（刚装完 / 版本被撤回）：把残留的提示收掉
            }
        } catch (Exception ignored) { }
    }

    private void hideTipNow() {
        ui.post(() -> {
            if (tip == null) return;
            try { wm.removeView(tip); } catch (Exception ignored) { }
            tip = null;
        });
    }

    private void showUpdateTip(final String verName) {
        ui.post(() -> {
            if (host == null) return;
            if (tip == null) {
                tip = new android.widget.TextView(this);
                tip.setTextColor(0xFF3A2A22);
                tip.setTextSize(13);
                tip.setGravity(Gravity.CENTER);
                tip.setIncludeFontPadding(false);
                tip.setPadding(dp(13), dp(8), dp(13), dp(8));

                // 「有更新」+ 红色感叹号：分两段上色，比整句染红克制
                String head = "有更新 ";
                SpannableString ss = new SpannableString(head + "❗");
                ss.setSpan(new StyleSpan(Typeface.BOLD), 0, head.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                ss.setSpan(new ForegroundColorSpan(0xFFE5484D), head.length(), ss.length(),
                        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                tip.setText(ss);

                android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
                bg.setColor(0xFFFFFFFF);
                bg.setCornerRadius(dp(18));
                bg.setStroke(dp(1), 0x55FF8A4B);
                tip.setBackground(bg);
                tip.setElevation(dp(8));

                tipLp = new WindowManager.LayoutParams(
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                                : WindowManager.LayoutParams.TYPE_PHONE,
                        // 这个气泡要能点，所以不能加 FLAG_NOT_TOUCHABLE
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                        PixelFormat.TRANSLUCENT);
                tipLp.gravity = Gravity.TOP | Gravity.START;
                tip.setOnClickListener(v -> tapUpdateTip(verName));
                wm.addView(tip, tipLp);
            }
            placeTip();
            tip.setVisibility(android.view.View.VISIBLE);
        });
    }

    /** 气泡跟着卜卜走：头顶放不下就放到脚下，左右都夹在屏幕里 */
    private void placeTip() {
        if (tip == null || tipLp == null || host == null) return;
        tip.measure(android.view.View.MeasureSpec.makeMeasureSpec(dp(220), android.view.View.MeasureSpec.AT_MOST),
                android.view.View.MeasureSpec.makeMeasureSpec(0, android.view.View.MeasureSpec.UNSPECIFIED));
        int tw = tip.getMeasuredWidth() + dp(2);
        int th = tip.getMeasuredHeight();
        int screenW = getResources().getDisplayMetrics().widthPixels;
        int x = lp.x + baseW / 2 - tw / 2;
        x = Math.max(dp(6), Math.min(x, screenW - tw - dp(6)));
        int y = bubbleTopY(th);  // 统一高度：跟歌词/天气气泡一致（原来这里还是老的 dp(6)）
        tipLp.x = x;
        tipLp.y = y;
        tipLp.width = tw;
        tipLp.height = th;
        try { wm.updateViewLayout(tip, tipLp); } catch (Exception ignored) { }
    }

    /** 拖动/飞的时候先藏起来，落定了再露出来（不然气泡会孤零零挂在原地） */
    private void setTipVisible(boolean on) {
        if (tip == null) return;
        if (on) {
            placeTip();
            tip.setVisibility(android.view.View.VISIBLE);
        } else {
            tip.setVisibility(android.view.View.INVISIBLE);
        }
    }

    /** 点气泡：先躲开 → 打开设置页（带上 openUpdate，页面自己把更新说明弹出来）。
     *  气泡只是暂时藏起来，用户关了说明还没更新，它还会挂在头顶继续提醒。 */
    private void tapUpdateTip(String verName) {
        setTipVisible(false);
        Log.d("BUBUJS", "update tip tapped: " + verName);
        try {
            Intent i = new Intent(PetService.this, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            i.putExtra(MainActivity.EXTRA_OPEN_UPDATE, true);
            startActivity(i);
        } catch (Exception e) {
            Log.w("BUBUJS", "open settings failed: " + e);
        }
    }

    /* ---------------- 天气气泡：每天首次亮屏挂 1 分钟，空闲时显示 ---------------- */

    /** 显示天气气泡。text 为 null/空则忽略。挂 1 分钟。 */
    private void showWeather(final String text) {
        if (text == null || text.isEmpty() || !weatherOn) return;
        // 卜卜正在被拖 / 正在飞：先把文案存着，等它落地停稳再挂
        // （悬空时挂气泡，气泡会钉在原地，看着像卡住了）
        if (host != null && host.isMoving()) {
            pendingWeatherText = text;
            weatherText = text;
            return;
        }
        ui.post(() -> {
            if (host == null) return;
            pendingWeatherText = null;
            weatherText = text;
            weatherValidUntil = System.currentTimeMillis() + BUBBLE_MS;

            if (weatherBubble == null) {
                weatherBubble = new android.widget.TextView(this);
                weatherBubble.setTextColor(0xFF2E4A6B);     // 天气用偏蓝的深色，跟提醒气泡区分
                weatherBubble.setTextSize(13);
                weatherBubble.setGravity(Gravity.CENTER);
                weatherBubble.setIncludeFontPadding(false);
                weatherBubble.setPadding(dp(12), dp(8), dp(12), dp(8));
                weatherBubble.setMaxWidth(dp(220));

                android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable();
                bg.setColor(0xFFFFFFFF);
                bg.setCornerRadius(dp(14));
                bg.setStroke(dp(1), 0x337BA7E0);
                weatherBubble.setBackground(bg);
                weatherBubble.setElevation(dp(6));

                weatherLp = new WindowManager.LayoutParams(
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        WindowManager.LayoutParams.WRAP_CONTENT,
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                                : WindowManager.LayoutParams.TYPE_PHONE,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                        PixelFormat.TRANSLUCENT);
                weatherLp.gravity = Gravity.TOP | Gravity.START;
                try {
                    wm.addView(weatherBubble, weatherLp);
                } catch (Exception e) {
                    weatherBubble = null;
                    return;
                }
            }
            weatherBubble.setText(bubbleStyled(text));
            placeWeather();
            weatherBubble.setVisibility(android.view.View.VISIBLE);
            // 1 分钟后淡出
            ui.removeCallbacks(hideWeather);
            ui.postDelayed(hideWeather, BUBBLE_MS);
        });
    }

    /**
     * 天气气泡可能是两行：
     *   第一行「郑州市 霾 6~15℃」正常字号
     *   第二行「戴口罩 · 早晚加衣」小一号、灰蓝，像一句旁注
     */
    private CharSequence bubbleStyled(String text) {
        int i = text.indexOf('\n');
        if (i < 0) return text;
        android.text.SpannableString ss = new android.text.SpannableString(text);
        int start = i + 1;
        int end = text.length();
        ss.setSpan(new android.text.style.RelativeSizeSpan(0.84f), start, end,
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        ss.setSpan(new android.text.style.ForegroundColorSpan(0xFF7B8FA6), start, end,
                android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return ss;
    }

    private void placeWeather() {
        if (weatherBubble == null || weatherLp == null || host == null) return;
        weatherBubble.measure(
                android.view.View.MeasureSpec.makeMeasureSpec(dp(220), android.view.View.MeasureSpec.AT_MOST),
                android.view.View.MeasureSpec.makeMeasureSpec(0, android.view.View.MeasureSpec.UNSPECIFIED));
        int tw = weatherBubble.getMeasuredWidth() + dp(2);
        int th = weatherBubble.getMeasuredHeight();
        int screenW = getResources().getDisplayMetrics().widthPixels;
        int x = lp.x + baseW / 2 - tw / 2;
        x = Math.max(dp(6), Math.min(x, screenW - tw - dp(6)));
        int y = bubbleTopY(th);  // 统一高度：跟歌词/更新气泡同一套定位
        weatherLp.x = x;
        weatherLp.y = y;
        weatherLp.width = tw;
        weatherLp.height = th;
        try { wm.updateViewLayout(weatherBubble, weatherLp); } catch (Exception ignored) { }
    }

    private void hideWeatherNow() {
        ui.post(() -> {
            if (weatherBubble == null) return;
            weatherBubble.animate().alpha(0f).setDuration(130).withEndAction(() -> {
                try { wm.removeView(weatherBubble); } catch (Exception ignored) { }
                weatherBubble = null;
                weatherValidUntil = 0;
            }).start();
        });
    }

    /** 卜卜要说话了：天气气泡先躲开，说话淡出后再露出来（还在有效期内的话） */
    private void weatherDuck() {
        if (weatherBubble != null) weatherBubble.setVisibility(android.view.View.INVISIBLE);
    }

    private void weatherResurface() {
        if (weatherBubble == null || !weatherOn) return;
        if (System.currentTimeMillis() >= weatherValidUntil) return;
        placeWeather();
        weatherBubble.setVisibility(android.view.View.VISIBLE);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    /**
     * 气泡要贴「看得见的卜卜」，不是贴画布。图片是 300×420，身体上下都有透明留白
     * （实测内容占 21%~96%），按整个 baseH 算就会悬在半空、离卜卜一截。
     */
    private int petVisibleTop()    { return lp.y + Math.round(baseH * 0.21f); }
    private int petVisibleBottom() { return lp.y + Math.round(baseH * 0.96f); }

    /**
     * 所有头顶气泡的统一高度（歌词 / 天气 / 有更新提示，以后新增气泡一律走这里，别再各写各的）：
     * 优先挂在绿叶上方、间距 38dp，保证叶子完整露出；
     * 卜卜贴到屏幕顶、头顶放不下时，落到脚下并把窗顶抬进身体透明区（兜底 36dp），视觉上贴紧卜卜。
     */
    private int bubbleTopY(int bubbleH) {
        int y = petVisibleTop() - bubbleH - dp(38);
        if (y < dp(40)) y = petVisibleBottom() + dp(2) - dp(36);
        return y;
    }

    private void applyLayout() {
        if (host == null) return;
        lp.width = baseW;
        lp.height = baseH;
        wm.updateViewLayout(host, lp);
    }

    public void sayNowPublic() {
        ui.post(() -> { if (web != null) web.evaluateJavascript("window.cmdSay && window.cmdSay()", null); });
    }

    /** 指定文案（提醒用）：亮着屏的时候直接让卜卜念，不走系统通知 */
    public void sayPublic(String text) {
        if (text == null) return;
        String js = "window.cmdSayText && window.cmdSayText(" + org.json.JSONObject.quote(text) + ")";
        ui.post(() -> { if (web != null) web.evaluateJavascript(js, null); });
    }

    /** 应援最后一拍结束就把陀螺仪收回来（网页报停是主路，这个是兜底：万一没报上也不会一直僵着） */
    private final Runnable cheerEnd = () -> setCheeringPublic(false);
    private static final long CHEER_MS = 3300;

    public void cheerNowPublic() {
        ui.post(() -> {
            if (web == null) return;
            setCheeringPublic(true);
            ui.removeCallbacks(cheerEnd);
            ui.postDelayed(cheerEnd, CHEER_MS);
            web.evaluateJavascript("window.cmdCheer && window.cmdCheer()", null);
        });
    }

    /** 应援开始 / 结束（网页那边放的，它自己报一声）：应援期间歪手机也不推着走 */
    public void setCheeringPublic(boolean on) {
        if (cheering == on) return;         // 网页和兜底定时器都会报，重复的不用再折腾一遍
        cheering = on;
        Log.d("BUBUG", "cheer=" + on);      // logcat -s BUBUG 看应援开没开、停没停
        applyPoseLock();
    }

    /** 生气期间也一样：蓝着脸发火的时候，歪手机不该把它推走 */
    public void setAngryPosePublic(boolean on) {
        if (angryPose == on) return;
        angryPose = on;
        Log.d("BUBUG", "angry=" + on);
        applyPoseLock();
    }

    /** 应援、生气 —— 任一个在表演，陀螺仪就先歇着 */
    private void applyPoseLock() {
        boolean lock = cheering || angryPose;
        ui.post(() -> { if (host != null) host.setPoseLock(lock); });
    }

    /** 生气约 6.8 秒，兜底 7 秒后把陀螺仪还回来 */
    private final Runnable angryEnd = () -> setAngryPosePublic(false);
    private static final long ANGRY_MS = 7000;

    public void angerNowPublic() {
        ui.post(() -> {
            if (web == null) return;
            setAngryPosePublic(true);
            ui.removeCallbacks(angryEnd);
            ui.postDelayed(angryEnd, ANGRY_MS);
            web.evaluateJavascript("window.cmdAngry && window.cmdAngry()", null);
        });
    }

    /* ---------- 天气：设置页改开关 / 手动刷新时调 ---------- */

    /** 开关变了：立刻生效，不用等重启服务 */
    public void setWeatherOnPublic(boolean on) {
        weatherOn = on;
        if (!on) {
            ui.removeCallbacks(hideWeather);
            hideWeatherNow();
        }
    }

    /**
     * 「看看天气」按钮：临时在头顶挂一次当前天气，不改「显示天气」开关。
     * 开关关着也照样显示这一次（用户主动点的），到期自动收，不影响每天的首次亮屏额度。
     */
    public void peekWeatherPublic(String text) {
        if (text == null || text.isEmpty()) return;
        boolean was = weatherOn;
        weatherOn = true;      // showWeather 只在同步入口查这个，post 里不查，显示完复位即可
        showWeather(text);
        weatherOn = was;
    }

    /** 设置页刚拉到的新天气：顺手在头顶挂一次，让用户看到确实生效了 */
    public void showWeatherPublic(String text) {
        if (text == null || text.isEmpty()) return;
        // 手动刷新也算今天的额度用过了，别再让亮屏重复打接口
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
        getSharedPreferences("pet", MODE_PRIVATE).edit()
                .putString("weatherFetchDay", today).apply();
        weatherOn = true;
        showWeather(text);
    }

    /* ---------- 重力的几个回调，都是 DragHost 在 UI 线程上直接调的 ---------- */

    void onGrab() {
        hideBubbleNow();
        weatherDuck();          // 天气气泡跟着躲：不然卜卜被拖走，气泡还钉在原地
        setTipVisible(false);
        if (web != null) web.evaluateJavascript("window.cmdStick && window.cmdStick(0)", null);
    }

    void onFly() {
        hideBubbleNow();
        weatherDuck();
        setTipVisible(false);
    }

    /**
     * 统一震动兜底：VIVO 等国产 ROM 对 hasVibrator() 偶尔误报 false、对循环波形限流，
     * 这里不信任 hasVibrator() 的结果，只要有 vibrator 实例就强试一次 createOneShot。
     * createOneShot 是最保守的单次震动，各厂商都认，实测 VIVO 上能震。
     */
    private void safeVibrate(long ms, int amp) {
        if (vibrator == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(android.os.VibrationEffect.createOneShot(ms, amp));
            } else {
                vibrator.vibrate(ms);
            }
        } catch (Exception ignored) { }
    }

    /** 落地：网页撒一圈烟尘 + 眨眼，撞得狠了再来一下短震动 */
    void onLand(float impact) {
        setTipVisible(true);
        // 天气不在这里出：弹跳过程中气泡跟着抖，很乱。等 onRest() 真正停稳再说
        if (web != null) {
            float p = Math.min(1f, impact / 6000f);
            web.evaluateJavascript("window.cmdLand && window.cmdLand(" + p + ")", null);
        }
        if (impact > 3200) {
            safeVibrate(14, 90);
        }
    }

    /** 完全停稳（不再弹跳、不再滑行）：这时候才把天气气泡按当前位置挂出来 */
    void onRest() {
        setTipVisible(true);
        if (pendingWeatherText != null) {
            String t = pendingWeatherText;
            pendingWeatherText = null;
            showWeather(t);
            return;
        }
        weatherResurface();
    }

    /** 吸到左右两边：网页把眼神转向屏幕中间 */
    void onStick(int side) {
        setTipVisible(true);
        if (web != null) {
            web.evaluateJavascript("window.cmdStick && window.cmdStick(" + side + ")", null);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            safeVibrate(10, 70);
        }
    }

    /** 陀螺仪推着它走起来：头顶的气泡先让路（跟被拖走时一个待遇） */
    void onWalk() {
        hideBubbleNow();
        weatherDuck();
        setTipVisible(false);
    }

    /** 走路方向变了：网页换成小跑动作（1 右 / -1 左 / 0 停下），只在变向时叫一次 */
    void onWalkDir(final int dir) {
        if (web == null) return;
        web.evaluateJavascript("window.cmdWalk && window.cmdWalk(" + dir + ")", null);
    }

    /** 装更新包 / 弹更新说明的时候把卜卜（连同头顶气泡）先藏起来，别挡住按钮和文字 */
    public void setOverlayVisible(final boolean on) {
        ui.post(() -> {
            if (host != null) host.setVisibility(on ? android.view.View.VISIBLE : android.view.View.GONE);
            setTipVisible(on);
            syncSensor();          // 被设置页挡住的时候不用听陀螺仪
        });
    }

    /** 设置页改了大小：立刻生效，不用重启服务 */
    public void setWidthNow(final int dpWidth) {
        ui.post(() -> {
            if (host == null) return;
            baseW = dp(dpWidth);
            baseH = Math.round(baseW * 420f / 300f);
            int screenW = getResources().getDisplayMetrics().widthPixels;
            int pad = Math.round(baseW * 0.11f);
            lp.x = Math.max(-pad, Math.min(lp.x, screenW - baseW + pad));
            applyLayout();
            placeTip();

            // 换一个新尺寸的 WebView（复用旧的话，窗口变大后画面会是空的）
            if (web != null) {
                host.removeView(web);
                web.destroy();
            }
            web = buildWeb(dpWidth);
            host.addView(web, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        });
    }

    /* ---------------- 原生拖动 + 重力 ----------------
       位置只能由 WindowManager 改，所以物理跑在原生层：松手后逐帧积分，
       重力加速度、空气阻力、地面弹性、压扁回弹都在这儿算。
       网页只负责「落地/贴边」的表演（烟尘、眨眼、眼神）。
       坐标系：lp.x / lp.y 都是「窗口左上角」的绝对像素。 */
    static class DragHost extends FrameLayout {

        /* 调参都在这几个数上：G 决定掉落快慢（9400 约 0.55 秒掉完一屏），
           REST 是地面弹性，WALL_REST 是撞到左右墙的弹性 */
        private static final float G = 9400f;
        private static final float MAX_V = 9000f;
        private static final float REST = 0.34f;
        private static final float WALL_REST = 0.42f;
        private static final float CEIL_REST = 0.26f;      // 撞天花板比撞地更「闷」，弹一下就往下掉
        private static final float STOP_VX = 60f;
        private static final boolean DBG = true;          // logcat -s BUBUG 看轨迹

        /* 陀螺仪推着走：歪得越狠推得越猛，配一点阻尼就变成「越斜越快、回正慢慢停」 */
        private static final float TILT_ACC = 6800f;      // 满格倾角时的加速度 px/s²（快了约 3 成）
        private static final float TILT_VMAX = 1800f;     // 最高速度（约 0.7 秒横穿一屏）
        private static final float TILT_DRAG = 5f;        // 阻尼，倾斜时形成匀速
        private static final float TILT_DEAD = 0.10f;     // 死区：拿在手里的小晃动不算

        private final WindowManager wm;
        private final WindowManager.LayoutParams lp;
        private final PetService svc;
        private final int slop;
        private final int snapPx;
        private final int floorMargin;
        private final int ceilY;         // 天花板 = 状态栏下沿再往上让一截，卜卜能碰到更高的位置

        private float downX, downY;
        private int startX, startY;
        private float lastRawX, lastRawY;
        private long lastMoveT;
        private boolean dragging;
        private boolean bumped;

        /* --- 刚体状态 --- */
        private boolean flying;          // 物理循环是否在跑
        private boolean loopOn;          // 动画回调是否还挂着
        private float px, py;            // 浮点位置（lp.x/y 是整数，抖）
        private float vx, vy;
        private long lastT;
        private int state;               // 0 = 空中，1 = 已经在地面上滑
        private int bounces;
        private int stuckSide;           // -1 贴左边 / 1 贴右边 / 0 没有

        /* --- 陀螺仪 --- */
        private float tilt;              // -1..1：正 = 手机往右歪 → 卜卜往右
        private boolean walking;         // 正被陀螺仪推着走（这段循环得一直转）
        private boolean poseLock;        // 正在应援 / 生气：把倾斜当水平，别把它推走
        private int walkDir;             // 网页此刻的跑动方向：1 右 / -1 左 / 0 没跑

        /** 正在被拖 / 正在飞 / 正被陀螺仪推着走：这段时间不挂气泡 */
        boolean isMoving() {
            return dragging || flying || walking;
        }

        /* --- 挤压回弹：阻尼弹簧，不用 animate()，免得和逐帧 setScale 打架 --- */
        private float sx = 1f, sy = 1f, sxv, syv;

        DragHost(Context c, WindowManager wm, WindowManager.LayoutParams lp, PetService svc) {
            super(c);
            this.wm = wm;
            this.lp = lp;
            this.svc = svc;
            this.slop = ViewConfiguration.get(c).getScaledTouchSlop();
            this.snapPx = Math.round(26 * c.getResources().getDisplayMetrics().density);
            this.floorMargin = Math.round(48 * c.getResources().getDisplayMetrics().density);

            /* lp.y 是从屏幕最顶端算的。原来的天花板是状态栏下沿，卜卜再也上不去了；
               现在允许往上多探一截（状态栏高度的一半），让卜卜能碰到更靠上的位置，
               但留一半状态栏不盖，免得整个顶到挖孔区里。 */
            int sid = c.getResources().getIdentifier("status_bar_height", "dimen", "android");
            int sb = sid > 0 ? c.getResources().getDimensionPixelSize(sid) : 0;
            int statusH = sb > 0 ? sb : Math.round(24 * c.getResources().getDisplayMetrics().density);
            this.ceilY = Math.max(0, statusH / 2);
        }

        @Override
        public boolean onInterceptTouchEvent(MotionEvent ev) {
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = ev.getRawX();
                    downY = ev.getRawY();
                    lastRawX = downX;
                    lastRawY = downY;
                    lastMoveT = ev.getEventTime();
                    startX = lp.x;
                    startY = lp.y;
                    dragging = false;
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (!dragging && Math.hypot(ev.getRawX() - downX, ev.getRawY() - downY) > slop) {
                        dragging = true;
                        grab();
                        return true;                 // 之后交给 onTouchEvent，网页收不到（点按也不会误触发）
                    }
                    break;
            }
            return false;
        }

        /** 手一碰就停下所有飞行：飞行中被抓住要能立刻接管 */
        private void grab() {
            flying = false;
            walking = false;
            setWalkDir(0);
            loopOn = false;
            removeCallbacks(step);
            vx = 0;
            vy = 0;
            stuckSide = 0;
            bumped = false;
            if (svc != null) svc.onGrab();
        }

        /** 「已经停稳」的状态标记：服务刚起来时卜卜就是静静站在上次的位置上，不是在空中 */
        void settleAtStart() {
            state = 1;
            px = lp.x;
            py = lp.y;
        }

        /** 服务要没了：整个物理循环收掉，别在摘掉的窗口上继续 updateViewLayout */
        void shutdown() {
            flying = false;
            walking = false;
            loopOn = false;
            removeCallbacks(step);
            setWalkDir(0);
        }

        /** 告诉网页换跑动方向：只在真的变向时才发一次，别每帧都 evaluateJavascript */
        private void setWalkDir(int d) {
            if (d == walkDir) return;
            walkDir = d;
            if (svc != null) svc.onWalkDir(d);
        }

        /**
         * 陀螺仪送来的倾斜量（-1 左 .. 1 右）。
         * 只有「站在地面上 + 没被两边吸住 + 没在拖 / 没在飞」才理它；
         * 其余情况直接吞掉——用户的原话：吸在两边的时候就不看陀螺仪了。
         */
        /** 表演（应援 / 生气）开始：松掉倾斜，让它自己减速站定（不硬刹，不然会像被拽住） */
        void setPoseLock(boolean on) {
            poseLock = on;
            if (!on) return;
            tilt = 0f;
            if (walking && !loopOn) pump();
        }

        void setTilt(float t) {
            if (poseLock) t = 0f;                 // 应援 / 生气中：手里再歪也当它是水平的
            if (Math.abs(t) < TILT_DEAD) t = 0f;
            tilt = t;

            if (stuckSide != 0 || dragging || flying || state != 1) {
                walking = false;
                setWalkDir(0);
                return;
            }

            if (tilt == 0f) {
                // 手回正了：别急停，让速度自己衰减下去（walking 保持 true 才会继续跑这一帧）
                if (walking && !loopOn) pump();
                return;
            }
            // 已经顶着墙、还往同一个方向压：没必要白转循环，等它歪回来再说
            if (lp.x <= minX() && tilt < 0) return;
            if (lp.x >= maxX() && tilt > 0) return;

            if (!walking) {
                walking = true;
                vx = 0;
                px = lp.x;
                if (svc != null) svc.onWalk();     // 走起来：气泡、更新提示先躲开
            }
            if (!loopOn) pump();
        }

        /** 陀螺仪推着走：一步一个积分，waking 停了就把循环收掉 */
        private void glide(float dt) {
            if (stuckSide != 0 || dragging || state != 1) { walking = false; return; }

            int mx = maxX();
            px = lp.x;

            vx += tilt * TILT_ACC * dt;
            vx *= (1f - TILT_DRAG * dt);
            if (vx > TILT_VMAX) vx = TILT_VMAX;
            else if (vx < -TILT_VMAX) vx = -TILT_VMAX;
            if (tilt == 0f && Math.abs(vx) < 40f) vx = 0f;

            px += vx * dt;

            /* 顶到左右墙就夹住，但不吸附：手一歪回来它还接着走。
               （真正「吸住」是松手贴边那种，那时 stuckSide 已经不是 0 了） */
            if (px <= minX()) {
                px = minX();
                if (vx < 0) vx = 0f;
            } else if (px >= mx) {
                px = mx;
                if (vx > 0) vx = 0f;
            }

            lp.x = Math.round(px);
            wm.updateViewLayout(this, lp);

            // 速度方向决定跑哪边：太慢就别算「在跑」，免得原地颠
            setWalkDir(vx > 70f ? 1 : (vx < -70f ? -1 : 0));

            // 既不歪了、速度也归零：收工，别让 60fps 空转
            if (tilt == 0f && vx == 0f) {
                walking = false;
                setWalkDir(0);
                save();
                if (svc != null) svc.onRest();
            }
        }

        /** 图片左右 11% 是透明留白，墙往外推这么多，身体才贴得住屏幕边 */
        private int edgePad() { return Math.round(lp.width * 0.11f); }

        private int minX() { return -edgePad(); }

        private int maxX() {
            return Math.max(0, getResources().getDisplayMetrics().widthPixels - lp.width + edgePad());
        }

        private int floorY() {
            return Math.max(0, getResources().getDisplayMetrics().heightPixels - lp.height - floorMargin);
        }

        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            if (ev.getActionMasked() == MotionEvent.ACTION_MOVE) {
                long t = ev.getEventTime();
                long dts = t - lastMoveT;
                if (dts > 0 && dts < 120) {              // 采样速度，给松手时当初速度
                    float nvx = (ev.getRawX() - lastRawX) * 1000f / dts;
                    float nvy = (ev.getRawY() - lastRawY) * 1000f / dts;
                    vx = vx * 0.55f + nvx * 0.45f;
                    vy = vy * 0.55f + nvy * 0.45f;
                }
                lastRawX = ev.getRawX();
                lastRawY = ev.getRawY();
                lastMoveT = t;

                int nx = startX + Math.round(ev.getRawX() - downX);
                int ny = startY + Math.round(ev.getRawY() - downY);
                int mx = maxX();
                int my = floorY();

                nx = Math.max(minX(), Math.min(nx, mx));
                ny = Math.max(ceilY, Math.min(ny, my));      // 顶上是天花板，别拖进状态栏

                // 快贴边的时候“吸”过去
                boolean hitLeft = nx <= snapPx;
                boolean hitRight = nx >= mx - snapPx;
                boolean hitTop = ny <= ceilY + snapPx;
                boolean hitBottom = ny >= my - snapPx;
                if (hitLeft) nx = 0;
                if (hitRight) nx = mx;
                if (hitTop) ny = ceilY;
                if (hitBottom) ny = my;

                lp.x = nx;
                lp.y = ny;
                wm.updateViewLayout(this, lp);

                boolean contact = hitLeft || hitRight || hitTop || hitBottom;
                if (contact && !bumped) {
                    bumped = true;
                    kick((hitTop || hitBottom) ? 0.55f : 0.42f);
                } else if (!contact) {
                    bumped = false;
                }
            } else if (ev.getActionMasked() == MotionEvent.ACTION_UP
                    || ev.getActionMasked() == MotionEvent.ACTION_CANCEL) {
                if (dragging) {
                    dragging = false;
                    release();
                }
            }
            return true;
        }

        /* ---------- 松手：贴边就吸住，否则交给重力 ---------- */
        private void release() {
            int mx = maxX();
            if (lp.x <= snapPx) {
                stick(-1);
            } else if (lp.x >= mx - snapPx) {
                stick(1);
            } else {
                launch();
            }
        }

        /** 吸到左右两边：短距离滑过去，然后就不动了 */
        private void stick(final int side) {
            stuckSide = side;
            walking = false;          // 吸住了就不再看陀螺仪
            setWalkDir(0);
            vx = 0;
            vy = 0;
            final int fx = lp.x, fy = lp.y;
            // 左边也要用 minX()（含 11% 透明留白补偿），否则窗口只顶到 x=0，身体离屏幕左边还差一截
            final int tx = side < 0 ? minX() : maxX();
            kick(0.75f);
            if (svc != null) svc.onStick(side);

            android.animation.ValueAnimator a = android.animation.ValueAnimator.ofFloat(0f, 1f);
            a.setDuration(170);
            a.setInterpolator(new android.view.animation.DecelerateInterpolator(1.7f));
            a.addUpdateListener(anim -> {
                float f = (float) anim.getAnimatedValue();
                lp.x = Math.round(fx + (tx - fx) * f);
                lp.y = fy;
                wm.updateViewLayout(this, lp);
            });
            a.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override
                public void onAnimationEnd(android.animation.Animator animation) {
                    save();
                    if (svc != null) svc.onRest();
                }
            });
            a.start();
        }

        private void launch() {
            px = lp.x;
            py = lp.y;
            state = 0;
            bounces = 0;
            stuckSide = 0;
            walking = false;
            setWalkDir(0);
            vx = Math.max(-MAX_V, Math.min(vx, MAX_V));
            vy = Math.max(-MAX_V, Math.min(vy, MAX_V));
            if (Math.abs(vx) < 40) vx = 0;
            if (Math.abs(vy) < 120) vy = 0;
            flying = true;
            if (DBG) Log.d("BUBUG", "launch from " + lp.x + "," + lp.y + " v=" + Math.round(vx) + "," + Math.round(vy));
            if (svc != null) svc.onFly();
            pump();
        }

        private void pump() {
            lastT = SystemClock.uptimeMillis();
            loopOn = true;
            removeCallbacks(step);
            postOnAnimation(step);
        }

        private final Runnable step = new Runnable() {
            @Override
            public void run() {
                /* 窗口已经摘掉了（服务销毁 / 换尺寸重建）：物理循环必须立刻收手，
                   否则 updateViewLayout 会抛 "not attached to window manager" 把进程搞崩 */
                if (!isAttachedToWindow()) {
                    flying = false;
                    walking = false;
                    loopOn = false;
                    return;
                }
                long now = SystemClock.uptimeMillis();
                float dt = (now - lastT) / 1000f;
                lastT = now;
                if (dt <= 0f) dt = 1f / 60f;
                if (dt > 0.034f) dt = 0.034f;           // 掉帧时别一步跨太远，否则会穿墙

                if (flying) integrate(dt);
                else if (walking) glide(dt);
                springStep(dt);

                if (flying || walking || springBusy()) {
                    postOnAnimation(this);
                } else {
                    loopOn = false;
                }
            }
        };

        private void integrate(float dt) {
            int mx = maxX();
            int fy = floorY();

            if (state == 0) {
                vy += G * dt;
                if (vy > MAX_V) vy = MAX_V;
                vx *= (1f - 0.55f * dt);                // 空气阻力，横向速度慢慢衰减
                px += vx * dt;
                py += vy * dt;
            } else {
                // 已经落地：只剩横向滑行 + 摩擦
                px += vx * dt;
                vx *= (1f - 7f * dt);
                if (Math.abs(vx) < STOP_VX) {
                    vx = 0;
                    flying = false;
                    save();
                    if (DBG) Log.d("BUBUG", "rest at " + lp.x + "," + lp.y);
                    if (svc != null) svc.onRest();
                }
            }

            // 左右墙
            if (px <= minX()) {
                px = minX();
                if (Math.abs(vx) > 700) {
                    vx = -vx * WALL_REST;
                    kick(Math.min(0.7f, Math.abs(vx) / 3200f));
                } else {
                    vx = 0;
                }
            } else if (px >= mx) {
                px = mx;
                if (Math.abs(vx) > 700) {
                    vx = -vx * WALL_REST;
                    kick(Math.min(0.7f, Math.abs(vx) / 3200f));
                } else {
                    vx = 0;
                }
            }

            // 天花板：往上扔会「咚」一下撞在顶部，闷闷地弹一点点就往下掉
            if (py <= ceilY) {
                py = ceilY;
                float hit = -vy;                       // 撞顶时 vy 是负的
                if (hit > 600) {
                    vy = hit * CEIL_REST;
                    vx *= 0.88f;
                    kick(Math.min(0.5f, hit / 6000f));
                    if (DBG) Log.d("BUBUG", "ceiling hit=" + Math.round(hit) + " down=" + Math.round(vy));
                } else if (vy < 0) {
                    vy = 0;
                }
            }

            // 地面
            if (py >= fy) {
                py = fy;
                if (state == 0) {
                    float impact = vy;
                    if (impact > 700) {
                        vy = -impact * REST;
                        vx *= 0.66f;
                        bounces++;
                        kick(Math.min(1.15f, impact / 3800f));
                        if (DBG) Log.d("BUBUG", "bounce #" + bounces + " impact=" + Math.round(impact) + " up=" + Math.round(vy));
                        if (svc != null) svc.onLand(impact);
                    } else {
                        vy = 0;
                        state = 1;
                        kick(0.22f);
                        if (DBG) Log.d("BUBUG", "touchdown y=" + Math.round(py) + " impact=" + Math.round(impact) + " bounces=" + bounces);
                        if (svc != null && bounces == 0) svc.onLand(impact);
                    }
                }
            }

            lp.x = Math.round(px);
            lp.y = Math.round(py);
            wm.updateViewLayout(this, lp);
        }

        /* ---------- 挤压回弹 ---------- */
        private void kick(float power) {
            syv -= 8.5f * power;
            sxv += 5.5f * power;
            if (!loopOn) pump();
        }

        private boolean springBusy() {
            return Math.abs(sx - 1f) > 0.002f || Math.abs(sy - 1f) > 0.002f
                    || Math.abs(sxv) > 0.02f || Math.abs(syv) > 0.02f;
        }

        private void springStep(float dt) {
            /* 动画里的 squash & stretch：空中越快拉得越长，落地那一下再压回去，
               体积大致守恒（竖向拉伸，横向就收一点） */
            float ty = 1f, tx = 1f;
            if (flying && state == 0) {
                float s = Math.min(0.075f, Math.abs(vy) / 95000f);
                ty = 1f + s;
                tx = 1f - s * 0.75f;
            }
            syv += (ty - sy) * 250f * dt - syv * 15f * dt;
            sy += syv * dt;
            sxv += (tx - sx) * 250f * dt - sxv * 15f * dt;
            sx += sxv * dt;
            sy = Math.max(0.6f, Math.min(1.2f, sy));
            sx = Math.max(0.6f, Math.min(1.2f, sx));
            setScaleX(sx);
            setScaleY(sy);
        }

        private void save() {
            getContext().getSharedPreferences("pet", Context.MODE_PRIVATE)
                    .edit().putInt("x", lp.x).putInt("y", lp.y).apply();
        }
    }

    /* ---------------- 网页桥 ---------------- */
    public class Bridge {
        /** 应援开始 / 结束（这个 WebView 自己放的，它报一声）：应援期间歪手机也不推着走 */
        @JavascriptInterface
        public void setCheering(boolean on) {
            setCheeringPublic(on);
        }

        /** 生气开始 / 结束：蓝着脸发火的时候也别被陀螺仪推着走 */
        @JavascriptInterface
        public void setAngry(boolean on) {
            setAngryPosePublic(on);
        }

        @JavascriptInterface
        public void say(final String text) {
            showBubbleNow(text);
        }

        @JavascriptInterface
        public void openSettings() {
            ui.post(() -> {
                Intent i = new Intent(PetService.this, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            });
        }

        /** 长按卜卜 0.8 秒：执行快捷功能里选中的那个。
         *  选的是「锁屏」但没授权 → 就地弹系统授权框（不把人带到设置页）。
         *  其它情况派发不了（选的应用被卸载等）→ 退回老行为，打开卜卜设置页挑一个。 */
        @JavascriptInterface
        public void runQuick() {
            ui.post(() -> {
                boolean ok = QuickLaunch.run(PetService.this);
                if (ok) return;

                /* 选的是锁屏却没锁成：九成是设备管理没授权。
                   以前这时候会去开设置页、靠 onCreate 里的延时弹框补救 ——
                   可设置页本来就在后台时不会重建，框根本弹不出来，
                   长按看起来就变成「选的是锁屏，结果打开了卜卜」。
                   现在直接从悬浮窗弹系统授权框，一句话说明白。 */
                if (QuickLaunch.KIND_LOCK.equals(QuickLaunch.kind(PetService.this))) {
                    if (QuickLaunch.lockReady(PetService.this)) {
                        // 授权过的还锁不上：刚更新完那几秒系统那边偶发抽风，立刻再试一次
                        if (QuickLaunch.run(PetService.this)) return;
                        showBubbleNow("锁屏没成功，再长按一下试试");
                    } else if (QuickLaunch.askLockAdminFromOverlay(PetService.this)) {
                        showBubbleNow("给我开个设备管理，长按就能锁屏");
                    } else {
                        showBubbleNow("锁屏要先在系统里给我授权，去设置看看");
                        Intent i = new Intent(PetService.this, MainActivity.class);
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        i.putExtra("askLockQuick", true);
                        startActivity(i);
                    }
                    return;
                }

                Intent i = new Intent(PetService.this, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            });
        }

        /** 生气时抖动：一次性波形铺满约 6 秒（抖 10 下），repeat=-1 不循环。
         *  VIVO 等国产 ROM 会把「悬浮窗 + 循环震动」判成骚扰直接静默，导致蓝卜卜不震。 */
        @JavascriptInterface
        public void vibrateStart() {
            ui.post(() -> {
                if (vibrator == null) return;
                // 生气约 6 秒：每 600ms 抖 45ms，共 10 下，正好铺满生气动画
                long[] pattern = {
                        0, 45, 555, 45, 555, 45, 555, 45, 555, 45, 555,
                        45, 555, 45, 555, 45, 555, 45, 555, 45
                };
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(android.os.VibrationEffect.createWaveform(pattern, -1));
                    } else {
                        vibrator.vibrate(pattern, -1);
                    }
                } catch (Exception e) {
                    // 波形失败（极个别 ROM 不支持 createWaveform），兜底到单次短震
                    safeVibrate(40, 120);
                }
            });
        }

        @JavascriptInterface
        public void vibrateStop() {
            ui.post(() -> { if (vibrator != null) vibrator.cancel(); });
        }

        @JavascriptInterface
        public void sayNow() {
            ui.post(() -> {
                if (web != null) web.evaluateJavascript("window.cmdSay && window.cmdSay()", null);
            });
        }

        @JavascriptInterface
        public void angerNow() {
            ui.post(() -> {
                if (web != null) web.evaluateJavascript("window.cmdAngry && window.cmdAngry()", null);
            });
        }

        @JavascriptInterface
        public String getReminders() {
            return getSharedPreferences("pet", MODE_PRIVATE).getString("reminders", "[]");
        }

        @JavascriptInterface
        public void closePet() {
            ui.post(() -> {
                getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("running", false).apply();
                stopSelf();
            });
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        UpdateChecker.removeListener(updateTipListener);
        INSTANCE = null;
        try { if (sensorMgr != null) sensorMgr.unregisterListener(tiltListener); } catch (Exception ignored) { }
        sensorOn = false;
        if (screenOnReceiver != null) {
            try { unregisterReceiver(screenOnReceiver); } catch (Exception ignored) { }
            screenOnReceiver = null;
        }
        if (vibrator != null) vibrator.cancel();
        getSharedPreferences("pet", MODE_PRIVATE).edit().putBoolean("running", false).apply();
        if (host != null) {
            host.shutdown();
            try { wm.removeView(host); } catch (Exception ignored) { }
            host = null;
        }
        if (bubble != null) {
            try { wm.removeView(bubble); } catch (Exception ignored) { }
            bubble = null;
        }
        if (tip != null) {
            try { wm.removeView(tip); } catch (Exception ignored) { }
            tip = null;
        }
        if (weatherBubble != null) {
            try { wm.removeView(weatherBubble); } catch (Exception ignored) { }
            weatherBubble = null;
        }
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
