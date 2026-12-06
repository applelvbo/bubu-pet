package com.bubu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

/**
 * 18:00 到点：拉一次天气 → 取明日那段文案 → 播报 → 把明天的闹钟排上。
 *
 * 注意顺序：先排下一次，再干活。哪怕下面网络失败 / 进程被回收，
 * 明天的播报也不会断掉。
 *
 * 天气有 1 小时缓存，18:00 时缓存基本都还在有效期内，这条路径不会真打接口；
 * 只有缓存过期了才联网，联网用 goAsync() 把广播生命周期撑住。
 */
public class TomorrowReportReceiver extends BroadcastReceiver {

    private static final String TAG = "BubuWeather";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        TomorrowReport.schedule(ctx);          // 先把明天排上

        if (!TomorrowReport.enabled(ctx)) {
            Log.d(TAG, "明日播报：天气开关关着，跳过");
            return;
        }
        SharedPreferences sp = ctx.getSharedPreferences("pet", Context.MODE_PRIVATE);
        String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
        if (today.equals(sp.getString("tomorrowReportDay", ""))) {
            Log.d(TAG, "明日播报：今天已经播过，跳过");
            return;
        }

        if (!WeatherFetcher.freshJson(ctx).isEmpty()) {
            deliverFromCache(ctx, sp, today);
            return;
        }

        final PendingResult pr = goAsync();
        WeatherFetcher.fetch(ctx.getApplicationContext(), w -> {
            try {
                if (w == null) {
                    Log.d(TAG, "明日播报：天气没拉到，这次跳过");
                    return;
                }
                sp.edit().putString("tomorrowReportDay", today).apply();
                TomorrowReport.deliver(ctx.getApplicationContext(), withTip(w.tLine, w.tTip));
            } catch (Exception e) {
                Log.w(TAG, "明日播报异常：" + e);
            } finally {
                try { pr.finish(); } catch (Exception ignored) { }
            }
        });
    }

    /** 第一行放数据，第二行放「该注意啥」——通知折叠时只看得到第一行，展开才看全 */
    private static String withTip(String line, String tip) {
        if (line == null || line.isEmpty()) return "";
        if (tip == null || tip.isEmpty()) return line;
        return line + "\n" + tip;
    }

    /** 缓存还新：不动网络，直接拿落盘的那份 JSON 播报 */
    private void deliverFromCache(Context ctx, SharedPreferences sp, String today) {
        try {
            JSONObject o = new JSONObject(WeatherFetcher.freshJson(ctx));
            String line = withTip(o.optString("tLine", ""), o.optString("tTip", ""));
            if (line.isEmpty()) {
                Log.d(TAG, "明日播报：缓存里没有明日数据，这次跳过");
                return;
            }
            sp.edit().putString("tomorrowReportDay", today).apply();
            TomorrowReport.deliver(ctx, line);
        } catch (Exception e) {
            Log.w(TAG, "明日播报解析缓存失败：" + e);
        }
    }
}
