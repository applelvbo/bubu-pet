package com.bubu.pet;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import java.util.Calendar;

/**
 * 每天 18:00 播报一次明天的天气。
 *
 * 为什么用 AlarmManager 而不是服务里的 Handler：18:00 手机多半在兜里息屏，
 * 进程会被 Doze 冻住，Handler 的 postDelayed 根本走不到点。
 * RTC_WAKEUP + setAndAllowWhileIdle 能在 Doze 里把设备叫醒一次。
 *
 * 18:00 正好在提醒时间窗（8:00–20:00）里面，跟喝水提醒不冲突：
 * 提醒是周期闹钟，这个是每天一次的固定时刻闹钟，互不影响。
 *
 * 播报内容只取「明天几度到几度 + 什么天 + 一句注意」，
 * 跟设置页天气卡里的「明日天气」是同一份数据。
 */
public final class TomorrowReport {

    private static final String TAG = "BubuWeather";

    /** 播报时刻：18:00 */
    static final int HOUR = 18;

    static final String CHANNEL = "bubu_tomorrow_v1";
    static final String CHANNEL_QUIET = "bubu_tomorrow_quiet_v1";

    private TomorrowReport() { }

    /** 天气开关关掉就没必要播报 */
    static boolean enabled(Context ctx) {
        return ctx.getSharedPreferences("pet", Context.MODE_PRIVATE)
                .getBoolean("weatherOn", true);
    }

    /** 排下一次（每天 18:00）；开关关着就顺手取消 */
    static void schedule(Context ctx) {
        if (!enabled(ctx)) {
            cancel(ctx);
            return;
        }
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long now = System.currentTimeMillis();
        long when = nextFire(now);
        try {
            // 能拿精确闹钟就用精确的：18:00 是「点」，差个半分钟还行，差半小时就没意义了。
            // Android 12+ 精确闹钟要单独授权，没授权就退回不精确的（最多晚一两分钟）。
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending(ctx));
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending(ctx));
            }
            Log.d(TAG, "明日播报排期 in " + ((when - now) / 60_000L) + "min");
        } catch (Exception e) {
            Log.w(TAG, "明日播报排期失败：" + e);
        }
    }

    static void cancel(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            try { am.cancel(pending(ctx)); } catch (Exception ignored) { }
        }
    }

    /** 从 now 往后最近的 18:00（今天的还没到就是今天，过了就是明天） */
    static long nextFire(long now) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(now);
        c.set(Calendar.HOUR_OF_DAY, HOUR);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        if (c.getTimeInMillis() <= now) c.add(Calendar.DAY_OF_MONTH, 1);
        return c.getTimeInMillis();
    }

    private static PendingIntent pending(Context ctx) {
        Intent i = new Intent(ctx, TomorrowReportReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, 400, i, flags);
    }

    /* ---------------- 发通知 ---------------- */

    /** 播报：卜卜在外面就让它说；否则弹通知。line 形如「明天 阴 4~11℃ · 带伞」 */
    static void deliver(Context ctx, String line) {
        if (line == null || line.isEmpty()) return;

        boolean soundOn = ctx.getSharedPreferences("pet", Context.MODE_PRIVATE)
                .getBoolean("soundOn", true);

        android.os.PowerManager pm =
                (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        boolean screenOn = pm != null && pm.isInteractive();

        // 亮着屏、卜卜也在外面：让它开口说一句（顺手的事，不算重复）
        if (screenOn && PetService.INSTANCE != null) {
            PetService.INSTANCE.sayPublic(line);
            Log.d(TAG, "明日播报：让卜卜说话");
        }

        // 通知照发：息屏时它是唯一能看到的地方，亮屏时也留个记录能回看
        NotificationManager nm =
                (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String chId = soundOn ? CHANNEL : CHANNEL_QUIET;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(chId, "明日天气",
                    soundOn ? NotificationManager.IMPORTANCE_DEFAULT
                            : NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("每天 18:00 播报明天的天气");
            ch.setShowBadge(true);
            if (soundOn) {
                ch.enableVibration(true);
            } else {
                ch.setSound(null, null);
            }
            nm.createNotificationChannel(ch);
        }

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent tap = PendingIntent.getActivity(ctx, 401, open, flags);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, chId)
                : new Notification.Builder(ctx);
        b.setSmallIcon(com.bubu.pet.R.drawable.ic_notify)
                .setContentTitle("明天出门前先看一眼")
                .setContentText(line)
                .setStyle(new Notification.BigTextStyle().bigText(line))
                .setAutoCancel(true)
                .setContentIntent(tap);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            b.setPriority(soundOn ? Notification.PRIORITY_DEFAULT : Notification.PRIORITY_LOW);
            if (soundOn) {
                b.setSound(Uri.parse("android.resource://" + ctx.getPackageName()
                        + "/" + com.bubu.pet.R.raw.remind_water));
            }
        }
        nm.notify(2100, b.build());
        Log.d(TAG, "明日播报：" + line);
    }
}
