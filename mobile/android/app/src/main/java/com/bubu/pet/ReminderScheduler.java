package com.bubu.pet;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;

import java.util.Calendar;

/**
 * 喝水 / 动一动 / 上厕所三个提醒，交给 AlarmManager 排。
 *
 * 为什么不在网页里 setInterval：悬浮窗是 WebView，一亮屏一息屏就被系统冻住，
 * 提醒基本发不出来。AlarmManager 用 RTC_WAKEUP + setAndAllowWhileIdle，
 * Doze 里也能醒过来，息屏照样弹通知。
 *
 * 不用 setExactAndAllowWhileIdle：Android 12+ 精确闹钟要单独授权
 *（SCHEDULE_EXACT_ALARM），一个喝水提醒晚两三分钟完全能接受，不值得多问一次权限。
 *
 * ---- 只在 8:00–12:00 / 14:00–20:00 出声 ----
 * 这三件事都是白天的习惯，半夜把人叫醒比不提醒更讨厌；中午 12:00–14:00 是午休，
 * 也不打扰。判断放在两个地方：到点时先看此刻在不在窗内（ReminderReceiver），
 * 发通知前再兜一道（notifyNow）。
 * 落窗外的下一次不是「静默一次、45 分钟后再来」，而是直接跳到下一个窗口起点 ——
 * 否则整夜每隔几十分钟就把手机唤醒一次却什么都不说，纯耗电，
 * 而且 Doze 下 setAndAllowWhileIdle 的唤醒次数本来就有限额。
 */
public class ReminderScheduler {

    // 三个提醒各用一条渠道。Android 8+ 渠道的声音是建渠道时定死的，
    // 后来 setSound 一律无效 —— 三条共用一个渠道时，谁先弹谁的声音就被固化，
    // 另外两条永远发不出自己的提示音（曾经的 bug：只有喝水有声音）。
    // 所以渠道 ID 按「提醒 + 声音开关」分开：切静音就是另一条渠道，立刻生效。
    static String channelId(int idx, boolean soundOn) {
        return "bubu_remind_" + KEYS[idx] + "_v3" + (soundOn ? "" : "_mute");
    }

    /** 允许打扰的时间窗：8:00–12:00、14:00–20:00 */
    static final int HOUR_FROM = 8;
    static final int NOON_FROM = 12;   // 午休：12:00 起
    static final int NOON_TO   = 14;   // 午休：14:00 结束
    static final int HOUR_TO   = 20;

    /** 一天。8:00 起算的节拍跨天相位不变，靠这个往后挪基准 */
    static final long DAY_MS = 24 * 60 * 60_000L;

    /* 下标顺序就是三个提醒的固定次序，别乱动 */
    static final String[] KEYS   = {"water", "move", "toilet"};
    static final long[]   EVERY  = {45 * 60_000L, 60 * 60_000L, 90 * 60_000L};
    static final String[] TITLE  = {"该喝水啦", "起来动一动", "去趟洗手间吧"};
    /** 每条渠道在系统通知设置里的名字（用户要是去调音效，得能分清是哪条） */
    static final String[] CHANNEL_NAME = {"喝水提醒", "动一动提醒", "上厕所提醒"};
    /* 每个提醒的自定义提示音（res/raw，三段滴滴声 + 一句人声语音） */
    static final int[]    SOUND  = {R.raw.remind_water, R.raw.remind_move, R.raw.remind_toilet};
    static final String[][] LINES = {
            {"接一杯水吧，别等渴了才想起来 🥤", "咕噜咕噜——先喝口水～", "嗓子干了吧？去倒杯水"},
            {"坐太久啦，站起来伸个懒腰～", "脖子酸不酸？起来走两步", "该活动一下了，别一直僵着"},
            {"该去趟洗手间啦 🚻", "别憋着，去一趟吧", "差不多该去洗手间了"}
    };

    /* ---------------- 排期 ---------------- */

    /** 按设置页存的 ["water","move"] 重新排一遍：开着的重排，关掉的取消 */
    static void apply(Context ctx, String json) {
        boolean[] on = new boolean[KEYS.length];
        try {
            JSONArray a = new JSONArray(json == null || json.isEmpty() ? "[]" : json);
            for (int i = 0; i < a.length(); i++) {
                String k = a.optString(i);
                for (int j = 0; j < KEYS.length; j++) if (KEYS[j].equals(k)) on[j] = true;
            }
        } catch (Exception ignored) { }

        for (int i = 0; i < KEYS.length; i++) {
            if (on[i]) schedule(ctx, i);
            else cancel(ctx, i);
        }
    }

    /**
     * 排下一次。时刻不按「现在 + 一个周期」算，而是对齐到整节拍：
     * 每天 8:00 当零点，之后按 45 / 60 / 90 分钟整点走 ——
     * 喝水 8:45、9:30、10:15…；动一动 9:00、10:00…；上厕所 9:30、11:00…
     * 这样不管什么时候打开开关、手机重启过几次，响的时间都固定，不会越拖越偏。
     */
    static void schedule(Context ctx, int idx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        long now = System.currentTimeMillis();
        long when = nextBeat(idx, now);
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending(ctx, idx));
        Log.d("BUBUBOOT", "remind idx=" + idx + " next in "
                + ((when - now) / 60_000L) + "min");
    }

    /**
     * 下一个提醒时刻：8:00 起算的整节拍，且必须落在可打扰窗内。
     * 落在午休 / 入夜的节拍直接跳过，取下一个仍在窗内的节拍 —— 因为有 45、60、90
     * 都能整除 1440 分钟，跨天相位天然一致（明天第一个节拍还是 8:45）。
     */
    static long nextBeat(int idx, long now) {
        long step = EVERY[idx];
        long anchor = dayEight(now);                     // 今天 8:00
        long t = firstBeatAfter(anchor, step, now);
        for (int guard = 0; guard < 16 && !inWindow(t); guard++) {
            long w = nextAllowed(t);                     // 下一个窗口起点（午休后 14:00 / 明天 8:00）
            // 跨天了就把基准也往后挪，明天仍然从 8:45 开始数，而不是 8:00 整
            while (w - anchor >= DAY_MS) anchor += DAY_MS;
            t = firstBeatAfter(anchor, step, w - 1);     // w 本身若是节拍点要算进来
        }
        return t;
    }

    /** anchor 之后（严格晚于 from）的第一个节拍点；from 早于 anchor 时取锚点后的第一个 */
    private static long firstBeatAfter(long anchor, long step, long from) {
        long k = from <= anchor ? 1 : (from - anchor) / step + 1;
        return anchor + k * step;
    }

    /** 当天 8:00 整（清早时这个点还在未来，firstBeatAfter 会从它往后取第一个节拍） */
    private static long dayEight(long t) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        c.set(Calendar.HOUR_OF_DAY, HOUR_FROM);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        return c.getTimeInMillis();
    }

    /** 这一刻能不能打扰（8:00–12:00、14:00–20:00） */
    static boolean inWindow(long t) {
        int h = hourOf(t);
        return (h >= HOUR_FROM && h < NOON_FROM) || (h >= NOON_TO && h < HOUR_TO);
    }

    private static int hourOf(long t) {
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        return c.get(Calendar.HOUR_OF_DAY);
    }

    /**
     * 从 t 往后最近的可打扰时刻：
     * 清早 → 今天 8:00；午休 → 今天 14:00；入夜 → 明天 8:00；已在窗内 → 原样返回。
     */
    static long nextAllowed(long t) {
        int h = hourOf(t);
        if (h >= HOUR_FROM && h < NOON_FROM) return t;   // 上午窗
        if (h >= NOON_TO && h < HOUR_TO) return t;       // 下午窗

        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(t);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);

        int targetHour;
        if (h < HOUR_FROM) targetHour = HOUR_FROM;        // 半夜/清早 → 今天 8:00
        else if (h < NOON_TO) targetHour = NOON_TO;       // 午休中 → 今天 14:00
        else {                                            // 20:00 之后 → 明天 8:00
            targetHour = HOUR_FROM;
            c.add(Calendar.DAY_OF_MONTH, 1);
        }
        c.set(Calendar.HOUR_OF_DAY, targetHour);
        return c.getTimeInMillis();
    }

    static void cancel(Context ctx, int idx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pending(ctx, idx));
    }

    private static PendingIntent pending(Context ctx, int idx) {
        Intent i = new Intent(ctx, ReminderReceiver.class).putExtra("idx", idx);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, 200 + idx, i, flags);
    }

    /* ---------------- 发通知 ---------------- */

    static void notifyNow(Context ctx, int idx) {
        // 兜底：任何路径进来都先过时间窗，晚上绝不弹
        if (!inWindow(System.currentTimeMillis())) {
            Log.d("BUBUBOOT", "remind idx=" + idx + " 窗外，不弹通知");
            return;
        }

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        // 声音开关：用户在设置里关掉「提醒声音」后，通知只弹不响
        boolean soundOn = ctx.getSharedPreferences("pet", Context.MODE_PRIVATE)
                .getBoolean("soundOn", true);

        // 自定义提示音：指向 res/raw 里的音频（三段滴滴声 + 一句语音）
        Uri soundUri = Uri.parse("android.resource://" + ctx.getPackageName() + "/" + SOUND[idx]);
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            String cid = channelId(idx, soundOn);
            NotificationChannel ch = new NotificationChannel(
                    cid, CHANNEL_NAME[idx], soundOn ? NotificationManager.IMPORTANCE_DEFAULT
                    : NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("卜卜的" + CHANNEL_NAME[idx]);
            ch.enableVibration(true);
            if (soundOn) {
                // 渠道级声音：用户不手动改音效时，通知就播这个提醒专属的提示音
                ch.setSound(soundUri, attrs);
            } else {
                ch.setSound(null, null);   // 关声音：渠道静音
            }
            nm.createNotificationChannel(ch);
        }

        String line = LINES[idx][(int) (Math.random() * LINES[idx].length)];

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent tap = PendingIntent.getActivity(ctx, 300 + idx, open, flags);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, channelId(idx, soundOn))
                : new Notification.Builder(ctx);
        b.setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(TITLE[idx])
                .setContentText(line)
                .setStyle(new Notification.BigTextStyle().bigText(line))
                .setAutoCancel(true)
                .setContentIntent(tap);
        if (soundOn) {
            // 通知级声音兜底：即使渠道被系统重置，也确保播自定义提示音
            b.setSound(soundUri, attrs);
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            b.setPriority(soundOn ? Notification.PRIORITY_DEFAULT : Notification.PRIORITY_LOW);
            if (soundOn) b.setDefaults(Notification.DEFAULT_ALL);
        }
        nm.notify(2000 + idx, b.build());
    }
}
