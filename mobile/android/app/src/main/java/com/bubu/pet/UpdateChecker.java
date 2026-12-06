package com.bubu.pet;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 版本检查：拉 Gitee 上的更新清单，跟本机 versionCode 比大小。
 *
 * 两条通道分开走，各有一份清单：
 *   debug 包 → update-debug.json
 *   release 包 → update-release.json
 * 这么分是因为两种包签名/编译方式都不一样，把 debug 包推给正式版用户、或者反过来，
 * 结果都是「下载了几 MB，安装器报签名不一致 / 版本降级」，白折腾。
 *
 * 结果缓存在 SharedPreferences（按通道分开存），断网时用上次的结论。
 */
public final class UpdateChecker {

    private static final String BASE = "https://gitee.com/boblv/bubu-pet/raw/master/";
    private static final String API_BASE = "https://gitee.com/api/v5/repos/boblv/bubu-pet/contents/";
    public static final String URL_DEBUG = BASE + "update-debug.json";
    public static final String URL_RELEASE = BASE + "update-release.json";

    private static final ExecutorService POOL = Executors.newSingleThreadExecutor();
    private static final Object LOCK = new Object();
    private static boolean fetching = false;
    /** 刚跑完的那次检测有没有真连上网、真拿到清单（断网 / 服务器挂了就 false，不记账） */
    private static volatile boolean lastFresh = false;
    /** 联网失败后隔多久再试：离线时别每次打开都白等 6 秒超时 */
    private static final long RETRY_MS = 30 * 60 * 1000L;
    // 检测在飞时排队的回调 + 常驻监听者：检测完成后统一用最新结论回，避免有人拿到旧缓存
    private static final java.util.ArrayList<Callback> PENDING = new java.util.ArrayList<>();
    private static final java.util.ArrayList<Callback> LISTENERS = new java.util.ArrayList<>();

    public interface Callback {
        void onResult(String json);
    }

    private UpdateChecker() { }

    /** 看自己是不是调试包（release 包 debuggable=false，跟用什么钥匙签无关） */
    public static boolean isDebug(Context c) {
        try {
            ApplicationInfo ai = c.getApplicationInfo();
            return (ai.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        } catch (Exception e) {
            return true;                      // 拿不到就当调试包：宁可查 debug 通道，也别给正式包推错包
        }
    }

    public static String channel(Context c) {
        return isDebug(c) ? "debug" : "release";
    }

    public static String updateUrl(Context c) {
        return isDebug(c) ? URL_DEBUG : URL_RELEASE;
    }

    private static String cacheKey(Context c) {
        return "updateInfo_" + channel(c);
    }

    public static int localCode(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    public static String localName(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return pi.versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    /** 直接给设置页用：把缓存结论拼成一份完整状态，永不抛异常 */
    public static String resultJson(Context c) {
        SharedPreferences sp = c.getSharedPreferences("pet", Context.MODE_PRIVATE);
        int localCode = localCode(c);
        String localName = localName(c);
        String ch = channel(c);
        JSONObject out = new JSONObject();
        try {
            out.put("local", localName);
            out.put("localCode", localCode);
            out.put("channel", ch);
            String cached = sp.getString(cacheKey(c), "");
            JSONObject remote = cached.isEmpty() ? null : new JSONObject(cached);
            // 缓存里记的通道对不上（比如换了包的通道），当作没有缓存
            if (remote != null && !ch.equals(remote.optString("channel", ch))) remote = null;
            int code = remote == null ? 0 : remote.optInt("versionCode", 0);
            out.put("code", code);
            out.put("name", remote == null ? "" : remote.optString("versionName", ""));
            out.put("url", remote == null ? "" : remote.optString("url", ""));
            out.put("size", remote == null ? "" : remote.optString("size", ""));
            out.put("at", remote == null ? 0 : remote.optLong("at", 0));
            out.put("hasUpdate", code > localCode);
            JSONArray notes = remote == null ? null : remote.optJSONArray("notes");
            out.put("notes", notes == null ? new JSONArray() : notes);
            out.put("state", remote == null ? "unknown" : "ok");
        } catch (Exception ignored) {
            // 兜底：至少让页面知道本地版本
            try {
                out.put("local", localName);
                out.put("localCode", localCode);
                out.put("channel", ch);
                out.put("hasUpdate", false);
                out.put("state", "unknown");
            } catch (Exception ignored2) { }
        }
        return out.toString();
    }

    /** 注册常驻监听：任何一次检测完成后，都用它拿到的最新结论回调（卜卜气泡靠它刷新） */
    public static void addListener(Callback cb) {
        synchronized (LOCK) { if (cb != null && !LISTENERS.contains(cb)) LISTENERS.add(cb); }
    }

    public static void removeListener(Callback cb) {
        synchronized (LOCK) { LISTENERS.remove(cb); }
    }

    /** 后台拉一次；同一个请求在飞的时候把回调排队，等拿到新结论后一起回 */
    public static void check(Context c, Callback cb) {
        final Context app = c.getApplicationContext();
        synchronized (LOCK) {
            if (fetching) {
                // 已经有一次在飞了：排队，别拿旧缓存打发——否则页面按钮出来了、卜卜气泡却不知道有更新
                if (cb != null) PENDING.add(cb);
                return;
            }
            fetching = true;
        }
        POOL.execute(() -> {
            final String ch = channel(app);
            boolean ok = false;
            try {
                String body = fetchManifest(ch);
                JSONObject o = new JSONObject(body);
                if (o.optInt("versionCode", 0) <= 0) throw new Exception("bad json");
                String remoteCh = o.optString("channel", "");
                if (!remoteCh.isEmpty() && !ch.equals(remoteCh)) {
                    // 清单放错通道了（比如把正式包写进了 update-debug.json）——宁可不提示，也别推错包
                    throw new Exception("channel mismatch: json=" + remoteCh + " me=" + ch);
                }
                o.put("channel", ch);
                o.put("at", System.currentTimeMillis());
                app.getSharedPreferences("pet", Context.MODE_PRIVATE)
                        .edit().putString(cacheKey(app), o.toString()).apply();
                ok = true;
                android.util.Log.i("BubuUpdate", "ok channel=" + ch + " code=" + o.optInt("versionCode"));
            } catch (Exception ignored) {
                // 网络挂了就保留上次缓存，不覆盖
                android.util.Log.w("BubuUpdate", "check failed (" + ch + "): " + ignored);
            }
            lastFresh = ok;
            // 拿一次最新结论，统一回给：发起方 + 排队方 + 常驻监听者（卜卜气泡）
            final String result = resultJson(app);
            java.util.ArrayList<Callback> toCall = new java.util.ArrayList<>();
            synchronized (LOCK) {
                if (cb != null) toCall.add(cb);
                toCall.addAll(PENDING);
                PENDING.clear();
                toCall.addAll(LISTENERS);
                fetching = false;
            }
            for (Callback x : toCall) {
                try { x.onResult(result); } catch (Exception ignored) { }
            }
        });
    }

    /**
     * 取清单：先走 raw 直链，不行再走 API 的 contents 接口。
     * raw 对新提交的文件会有几分钟的 404 缓存，API 是实时的，兜一层就不会「发了版用户查不到」。
     */
    /* ---------------- 每天第一次打开时静默查一次 ---------------- */

    /** 按通道分开记：「今天查过了」跟更新缓存一样，debug / release 各算各的 */
    private static String dayKey(Context c) {
        return "updateDay_" + channel(c);
    }

    /** 上次失败后「再试」的时刻。只在真失败后写，正在查的时候不挡人（否则同一秒进来的调用方只能拿到旧缓存） */
    private static String retryKey(Context c) {
        return "updateRetryAt_" + channel(c);
    }

    private static String today() {
        return new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());
    }

    /** 今天已经查过了？ */
    public static boolean checkedToday(Context c) {
        return today().equals(c.getSharedPreferences("pet", Context.MODE_PRIVATE).getString(dayKey(c), ""));
    }

    /**
     * 隐藏功能：每天第一次打开才真去联网查一次。
     * 今天查过 → 直接把上次的结论回给你（一个字节网络请求都不发）；
     * 查失败（没网 / Gitee 抽风）→ 不记账，过半小时再试，免得离线时每次打开都白等超时。
     */
    public static void dailyCheck(Context c, Callback cb) {
        final Context app = c.getApplicationContext();
        final SharedPreferences sp = app.getSharedPreferences("pet", Context.MODE_PRIVATE);
        boolean done = checkedToday(app);
        boolean waitRetry = System.currentTimeMillis() < sp.getLong(retryKey(app), 0);

        if (done || waitRetry) {
            android.util.Log.i("BubuUpdate", "daily skip, checkedToday=" + done + " waitRetry=" + waitRetry);
            if (cb != null) {
                final String r = resultJson(app);
                POOL.execute(() -> cb.onResult(r));      // 统一走线程池，调用方不用操心线程
            }
            return;
        }

        // 正在查的话，check() 会把回调排队，等那次结果一起回——不会有人拿到旧缓存
        check(app, json -> {
            if (lastFresh) {
                sp.edit().putString(dayKey(app), today()).remove(retryKey(app)).apply();  // 查到了才记「今天查过」
            } else {
                // 没网 / Gitee 抽风：半小时后再试，免得离线时每次打开都白等 6 秒
                sp.edit().putLong(retryKey(app), System.currentTimeMillis() + RETRY_MS).apply();
            }
            android.util.Log.i("BubuUpdate", "daily done fresh=" + lastFresh);
            if (cb != null) cb.onResult(json);
        });
    }

    /** 手动点版本号：不管今天查没查都真联网，成功也顺手记成「今天查过了」 */
    public static void checkNow(Context c, Callback cb) {
        final Context app = c.getApplicationContext();
        final SharedPreferences sp = app.getSharedPreferences("pet", Context.MODE_PRIVATE);
        check(app, json -> {
            if (lastFresh) sp.edit().putString(dayKey(app), today()).remove(retryKey(app)).apply();
            if (cb != null) cb.onResult(json);
        });
    }

    /**
     * 取清单：先走 API 的 contents 接口（实时、无 CDN 缓存，发版即生效），
     * 不行再走 raw 直链兜底。
     * 之前先 raw 后 API 的顺序，会让刚发版的用户先命中 raw 的旧 CDN 缓存，
     * 结果「发了新版当场查不到」，杀进程重进才看到——体验很糟。
     */
    private static String fetchManifest(String ch) throws Exception {
        String name = "update-" + ch + ".json";
        String bust = "?t=" + System.currentTimeMillis();
        // 1) API contents：实时，无 CDN 缓存，是发版后立刻能查到新版的关键
        try {
            JSONObject d = new JSONObject(http(API_BASE + name + bust));
            String b64 = d.optString("content", "");
            if (!b64.isEmpty()) {
                return new String(android.util.Base64.decode(b64, android.util.Base64.DEFAULT), "UTF-8");
            }
        } catch (Exception e1) {
            android.util.Log.w("BubuUpdate", "API 取不到，改走 raw：" + e1);
        }
        // 2) raw 直链兜底
        return http(BASE + name + bust);
    }

    private static String http(String url) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(6000);
        conn.setReadTimeout(6000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("Cache-Control", "no-cache");
        conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36");
        try {
            int code = conn.getResponseCode();
            android.util.Log.i("BubuUpdate", "GET " + url + " -> " + code);
            if (code / 100 != 2) throw new Exception("http " + code);
            InputStream in = conn.getInputStream();
            BufferedReader r = new BufferedReader(new InputStreamReader(in, "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
            r.close();
            return sb.toString();
        } finally {
            conn.disconnect();
        }
    }
}
