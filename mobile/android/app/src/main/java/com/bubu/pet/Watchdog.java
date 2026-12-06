package com.bubu.pet;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

/**
 * 兜底看门狗。
 *
 * 开机广播是被厂商「自启动管理」拦的重点对象，代码绕不过去。但这个 JobScheduler 任务
 * 会被系统持久化，重启后由系统自己重新排期，不经过「给应用发广播」这一步 ——
 * 所以它有机会在广播被拦的情况下仍然把我们叫醒一次，顺便把卜卜放回去。
 *
 * 只在「用户想让它在外面」时才动手，用户主动收起后不会被它偷偷拉起来。
 */
public class Watchdog extends JobService {

    private static final String TAG = "BUBUBOOT";
    private static final int JOB_ID = 4711;
    private static final long PERIOD = 15 * 60 * 1000L;

    /** 幂等：重复调用只会更新已有任务 */
    static void ensure(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (js == null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(ctx, Watchdog.class))
                .setPeriodic(PERIOD)
                .setPersisted(true)                 // 重启后由系统排队恢复，不依赖开机广播
                .build();
        try {
            js.schedule(job);
        } catch (Exception e) {
            Log.d(TAG, "watchdog schedule failed: " + e);
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        Context ctx = getApplicationContext();
        SharedPreferences sp = ctx.getSharedPreferences("pet", Context.MODE_PRIVATE);

        boolean want = sp.getBoolean("wanted", true) && sp.getBoolean("autostart", false);
        boolean overlay = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx);

        if (want && overlay && PetService.INSTANCE == null) {
            try {
                Intent svc = new Intent(ctx, PetService.class);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(svc);
                else ctx.startService(svc);
                sp.edit().putString("bootResult", "watchdog").apply();
                Log.d(TAG, "watchdog: pet restarted");
            } catch (Exception e) {
                Log.d(TAG, "watchdog start failed: " + e);
            }
        }
        return false;   // 一次性干完就收工，下次由周期任务再来
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
