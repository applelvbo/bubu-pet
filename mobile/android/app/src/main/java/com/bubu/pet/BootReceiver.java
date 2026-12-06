package com.bubu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

/**
 * 开机自启：开了开关就把卜卜放出来；顺便把提醒闹钟重新排上。
 *
 * 这里额外记了一笔「这次开机到底收没收到广播」（BOOT_COUNT + 时间 + 结果），
 * 设置页据此能直接说清是系统拦了广播，还是收到了但启动失败 ——
 * 不然「没自启」永远只能靠猜。
 */
public class BootReceiver extends BroadcastReceiver {

    private static final String TAG = "BUBUBOOT";

    static final String A_QUICK_1 = "android.intent.action.QUICKBOOT_POWERON";
    static final String A_QUICK_2 = "com.htc.intent.action.QUICKBOOT_POWERON";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String act = intent == null ? null : intent.getAction();
        if (act == null) return;
        Log.d(TAG, "boot broadcast: " + act);

        SharedPreferences sp = ctx.getSharedPreferences("pet", Context.MODE_PRIVATE);

        boolean replaced = Intent.ACTION_MY_PACKAGE_REPLACED.equals(act);
        boolean isBoot = Intent.ACTION_BOOT_COMPLETED.equals(act)
                || A_QUICK_1.equals(act) || A_QUICK_2.equals(act);

        /* 「这次开机有没有收到广播」只认开机类 action。装新版本也会走到这里，
           但那是 MY_PACKAGE_REPLACED，拿它当证据会把诊断结论带歪。 */
        if (isBoot) {
            sp.edit()
                    .putString("bootAction", act)
                    .putLong("bootSeenAt", System.currentTimeMillis())
                    .putInt("bootSeenCount", bootCount(ctx))
                    .apply();
        }

        /* 设备重启后 AlarmManager 里的闹钟全部丢失，必须重排，否则提醒就哑了 */
        try {
            ReminderScheduler.apply(ctx, sp.getString("reminders", "[]"));
        } catch (Exception e) {
            Log.d(TAG, "reschedule failed: " + e);
        }

        /* 18:00 的明日天气播报也是一次性闹钟，重启后同样要重排 */
        try {
            TomorrowReport.schedule(ctx);
        } catch (Exception e) {
            Log.d(TAG, "tomorrow report schedule failed: " + e);
        }

        /* 每次开机/换包都把兜底任务挂上：广播被拦时它还能当第二条路 */
        Watchdog.ensure(ctx);

        if (!isBoot && !replaced) return;

        /* 换包场景看的是「你本来就想要它在外面」，而不是开机开关 */
        boolean want = replaced ? sp.getBoolean("wanted", true) : sp.getBoolean("autostart", false);
        if (!want) {
            mark(sp, "off");
            Log.d(TAG, "not wanted, skip");
            return;
        }
        if (PetService.INSTANCE != null) {
            mark(sp, "running");
            Log.d(TAG, "already running");
            return;                       // 万一自己已经在跑，别叠第二只
        }

        /* 不再因为「悬浮窗权限查不到」就提前放弃：刚开机那几秒 canDrawOverlays 偶尔
           会返回 false，白丢一次自启。权限交给 PetService 自己判，缺了它会提示。 */
        try {
            Intent svc = new Intent(ctx, PetService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(svc);
            else ctx.startService(svc);
            mark(sp, "ok");
            Log.d(TAG, "pet started");
        } catch (Throwable e) {
            mark(sp, "fail:" + e.getClass().getSimpleName());
            Log.d(TAG, "start failed: " + e);
        }
    }

    private static void mark(SharedPreferences sp, String result) {
        sp.edit().putString("bootResult", result).apply();
    }

    static int bootCount(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return -1;
        try {
            return Settings.Global.getInt(ctx.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
        } catch (Exception e) {
            return -1;
        }
    }
}
