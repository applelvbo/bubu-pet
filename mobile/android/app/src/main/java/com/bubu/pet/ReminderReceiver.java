package com.bubu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import android.util.Log;

/**
 * 闹钟到点：
 *  - 不在 8:00–12:00 / 14:00–20:00 → 一声不出，下一次自动落到下一个窗口起点（schedule 里算）；
 *  - 屏幕亮着、卜卜也在外面 → 让它念一句（气泡），不走通知，免得同一件事说两遍；
 *  - 息屏 / 锁屏 / 卜卜没在跑 → 弹系统通知。
 * 然后把下一次排上（setAndAllowWhileIdle 是一次性的，不会自己重复）。
 */
public class ReminderReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context ctx, Intent intent) {
        int idx = intent == null ? 0 : intent.getIntExtra("idx", 0);
        if (idx < 0 || idx >= ReminderScheduler.KEYS.length) idx = 0;

        if (!ReminderScheduler.inWindow(System.currentTimeMillis())) {
            // 夜里不打扰：不吭声，也不弹通知，下一次自然落到明早 8 点
            Log.d("BUBUBOOT", "remind idx=" + idx + " 窗外，静默跳过");
            ReminderScheduler.schedule(ctx, idx);
            return;
        }

        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        boolean screenOn = pm != null && pm.isInteractive();

        boolean said = false;
        if (screenOn && PetService.INSTANCE != null) {
            String line = ReminderScheduler.LINES[idx][
                    (int) (Math.random() * ReminderScheduler.LINES[idx].length)];
            PetService.INSTANCE.sayPublic(line);
            said = true;
        }

        if (!said) ReminderScheduler.notifyNow(ctx, idx);
        Log.d("BUBUBOOT", "remind idx=" + idx + " screenOn=" + screenOn + " said=" + said);

        ReminderScheduler.schedule(ctx, idx);
    }
}
