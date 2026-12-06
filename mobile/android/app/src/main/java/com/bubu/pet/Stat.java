package com.bubu.pet;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.util.concurrent.atomic.AtomicBoolean;

import cn.thinkingdata.analytics.TDAnalytics;

/**
 * 安装 / 启动统计，走数数科技 ThinkingData（AE）Android SDK 3.6.2。
 *
 * 规矩：
 *   - 只有 release 包发（debuggable=false）。debug 包在第二行就 return，SDK 连 init 都不做，
 *     后台不会把你调试的几十次启动算成新增用户。
 *   - 设备型号、系统、运营商、屏幕、版本、语言时区由 SDK 自动采集（#device_model、
 *     #os_version、#carrier …），不用一个个填。国家 / 省份 / 城市由服务端按 #ip 解析。
 *   - 失败静默：断网、SDK 内部异常都不抛，绝不拖慢启动。init 必须在主线程（调用点都在 onCreate）。
 */
public final class Stat {

    /** AE 后台的项目 APPID */
    private static final String APP_ID = "5d759a726e724e3f8c8c6ac6c649ec4e";

    /** 云端接收端地址：必须用 AE 后台「数据上报地址」里这个项目自己的公网地址，
        文档里那个通用 global-receiver-ta.thinkingdata.cn 不认本项目的 APPID（返回 Invalid AppID）。 */
    private static final String SERVER_URL = "https://ae-receiver.thinkingai.cn";

    private static final String TAG = "BUBUSTAT";

    /** 一个进程只 init 一次：MainActivity 和 PetService 都会来敲 */
    private static final AtomicBoolean inited = new AtomicBoolean(false);

    private Stat() { }

    public static void onLaunch(Context ctx) {
        final Context app = ctx.getApplicationContext();
        if (UpdateChecker.isDebug(app)) return;                  // 调试包：一条都不发
        if (!inited.compareAndSet(false, true)) return;

        try {
            TDAnalytics.init(app, APP_ID, SERVER_URL);

            /* 安装、启动、结束。
               安装量看 ta_app_install —— 注意它只在「全新安装后首次启动」报一次，
               覆盖升级不会报（这是 SDK 的设计，不是漏了）。
               活跃 / 留存看 ta_app_start。 */
            TDAnalytics.enableAutoTrack(TDAnalytics.TDAutoTrackEventType.APP_INSTALL
                    | TDAnalytics.TDAutoTrackEventType.APP_START
                    | TDAnalytics.TDAutoTrackEventType.APP_END);

            /* 立刻 flush 是空转（ta_app_start 还在异步入库）；而默认要攒满 100 条才发，
               桌面宠物一天也就几条事件，不催一下就永远压在本地。所以 3 秒后补一次。 */
            new Handler(Looper.getMainLooper()).postDelayed(TDAnalytics::flush, 3000);

            Log.d(TAG, "init ok, id=" + TDAnalytics.getDistinctId());
        } catch (Throwable t) {
            // SDK 出任何问题都不许影响 App 启动
            Log.d(TAG, "init fail: " + t.getClass().getSimpleName() + " " + t.getMessage());
        }
    }
}
