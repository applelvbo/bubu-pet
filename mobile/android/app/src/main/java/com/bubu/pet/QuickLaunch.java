package com.bubu.pet;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.text.Collator;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/* ===== 卜卜 · 长按快捷功能 =====
   按住卜卜 0.8 秒 → 打开用户选中的那一个。四类目标：
     app   某个应用（默认是「我的卜卜」自己）
     lock  锁屏 / 息屏（走设备管理，第一次要用户点一下系统授权）
     sys   手机系统设置首页
     none  什么都不做，退回老行为：打开卜卜设置页
   应用的图标一律问系统要（PackageManager.getApplicationIcon），不自己画，
   所以跟桌面上的图标长得一模一样。
*/
public final class QuickLaunch {

    public static final String KIND_APP = "app";
    public static final String KIND_LOCK = "lock";
    public static final String KIND_SYS = "sys";
    public static final String KIND_NONE = "none";

    private static final String PREF_KIND = "quickKind";
    private static final String PREF_PKG = "quickPkg";

    /** 应用清单 + 图标算一遍挺费劲（一百多个包），同进程里缓存 10 分钟 */
    private static String cachedList;
    private static long cachedAt;
    private static final long CACHE_MS = 10 * 60 * 1000L;

    private QuickLaunch() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("pet", Context.MODE_PRIVATE);
    }

    /* ---------------- 选中项 ---------------- */

    public static String kind(Context c) {
        String k = prefs(c).getString(PREF_KIND, KIND_APP);
        return TextUtils.isEmpty(k) ? KIND_APP : k;
    }

    public static String pkg(Context c) {
        String p = prefs(c).getString(PREF_PKG, "");
        return TextUtils.isEmpty(p) ? c.getPackageName() : p;
    }

    public static void set(Context c, String kind, String pkg) {
        prefs(c).edit()
                .putString(PREF_KIND, kind == null || kind.isEmpty() ? KIND_NONE : kind)
                .putString(PREF_PKG, pkg == null ? "" : pkg)
                .apply();
    }

    /** 行右侧要显示的名字 */
    public static String pickName(Context c) {
        String k = kind(c);
        if (KIND_LOCK.equals(k)) return "锁屏";
        if (KIND_SYS.equals(k)) return "系统设置";
        if (KIND_NONE.equals(k)) return "不用了";
        String p = pkg(c);
        if (p.equals(c.getPackageName())) return "我的卜卜";
        try {
            PackageManager pm = c.getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(p, 0)).toString();
        } catch (Exception e) {
            return "应用已卸载";
        }
    }

    public static String pickJson(Context c) {
        try {
            JSONObject o = new JSONObject();
            o.put("kind", kind(c));
            o.put("pkg", KIND_APP.equals(kind(c)) ? pkg(c) : "");
            o.put("name", pickName(c));
            o.put("lockReady", lockReady(c));
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /* ---------------- 执行 ---------------- */

    /**
     * 跑一次选中的动作。
     * @return true 已成功派发；false 表示应该退回老行为（打开卜卜设置页）
     */
    public static boolean run(Context c) {
        String k = kind(c);
        if (KIND_NONE.equals(k)) return false;
        if (KIND_SYS.equals(k)) return openSystemSettings(c);
        if (KIND_LOCK.equals(k)) return lockNow(c);

        String p = pkg(c);
        Intent i = c.getPackageManager().getLaunchIntentForPackage(p);
        if (i == null) return false;
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        try {
            c.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 手机自己的设置首页（不是卜卜的设置页） */
    public static boolean openSystemSettings(Context c) {
        try {
            Intent i = new Intent(Settings.ACTION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /* ---------------- 锁屏（设备管理） ---------------- */

    public static ComponentName admin(Context c) {
        return new ComponentName(c, PetDeviceAdmin.class);
    }

    public static boolean lockReady(Context c) {
        DevicePolicyManager dpm = (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE);
        return dpm != null && dpm.isAdminActive(admin(c));
    }

    private static boolean lockNow(Context c) {
        DevicePolicyManager dpm = (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE);
        if (dpm == null || !dpm.isAdminActive(admin(c))) return false;
        try {
            dpm.lockNow();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 弹系统自带的「激活设备管理」确认框。只声明了 force-lock，框里只会写「锁屏」 */
    public static void askLockAdmin(Activity a) {
        try {
            Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
            i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, admin(a));
            i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                    "只用来让卜卜长按一下就能锁屏，不涉及任何其它权限。");
            a.startActivity(i);
        } catch (Exception ignored) { }
    }

    /* ---------------- 应用清单 ---------------- */

    /** 取缓存；过期则重建。返回 {"apps":[{"pkg","name","img"}...]} */
    public static synchronized String listJson(Context c, boolean force) {
        long now = System.currentTimeMillis();
        if (!force && cachedList != null && now - cachedAt < CACHE_MS) return cachedList;

        /* 一百多个应用的图标要现画，头一次得几秒。存一份到 cache 目录，
           进程被杀、手机重启之后也能秒开；装了新应用就等它过期再刷。 */
        java.io.File f = new java.io.File(c.getCacheDir(), "quick-list.json");
        if (!force && f.isFile() && now - f.lastModified() < CACHE_MS) {
            try {
                String s = new String(java.nio.file.Files.readAllBytes(f.toPath()), "UTF-8");
                if (s.startsWith("{\"apps\"")) {
                    cachedList = s;
                    cachedAt = f.lastModified();
                    return s;
                }
            } catch (Throwable ignored) { }
        }

        cachedList = buildList(c);
        cachedAt = now;
        try {
            java.nio.file.Files.write(f.toPath(), cachedList.getBytes("UTF-8"));
        } catch (Throwable ignored) { }
        return cachedList;
    }

    /** 当前清单缓存占多少字节（给设置页显示「当前缓存 368 KB」） */
    public static long cacheSize(Context c) {
        java.io.File f = new java.io.File(c.getCacheDir(), "quick-list.json");
        return f.isFile() ? f.length() : 0;
    }

    /** 「清理缓存」：删掉清单 json（一百多个图标的 base64 都在里面），内存缓存一并作废。
     *  @return 清掉的字节数，0 表示本来就是干净的 */
    public static synchronized long clearCache(Context c) {
        cachedList = null;
        cachedAt = 0;
        java.io.File f = new java.io.File(c.getCacheDir(), "quick-list.json");
        if (!f.isFile()) return 0;
        long len = f.length();
        return f.delete() ? len : 0;
    }

    private static String buildList(Context c) {
        PackageManager pm = c.getPackageManager();
        JSONArray arr = new JSONArray();
        String self = c.getPackageName();

        List<String[]> rows = new ArrayList<>();       // [pkg, label]
        Set<String> seen = new HashSet<>();

        try {
            Intent main = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> ris = pm.queryIntentActivities(main, 0);
            for (ResolveInfo ri : ris) {
                if (ri.activityInfo == null) continue;
                String p = ri.activityInfo.packageName;
                if (p == null || p.equals(self) || seen.contains(p)) continue;
                /* 有 LAUNCHER 声明但拿不到启动意图的（部分出厂预装的空壳），跳掉，
                   否则选了它长按会没反应 */
                if (pm.getLaunchIntentForPackage(p) == null) continue;
                seen.add(p);
                String label = ri.loadLabel(pm).toString().trim();
                if (label.isEmpty()) label = p;
                rows.add(new String[]{p, label});
            }
        } catch (Exception ignored) { }

        // 按中文拼音排，跟手机桌面文件夹里的顺序差不多
        final Collator col = Collator.getInstance(Locale.CHINA);
        java.util.Collections.sort(rows, new Comparator<String[]>() {
            @Override public int compare(String[] a, String[] b) {
                int r = col.compare(a[1], b[1]);
                return r != 0 ? r : a[0].compareTo(b[0]);
            }
        });

        // 「我的卜卜」永远第一个：用户默认就选它，放最上面一眼能看到
        String selfLabel = "我的卜卜";
        try {
            selfLabel = pm.getApplicationLabel(pm.getApplicationInfo(self, 0)).toString();
        } catch (Exception ignored) { }
        addRow(pm, arr, self, selfLabel);
        for (String[] r : rows) addRow(pm, arr, r[0], r[1]);

        try {
            JSONObject root = new JSONObject();
            root.put("apps", arr);
            return root.toString();
        } catch (Exception e) {
            return "{\"apps\":[]}";
        }
    }

    private static void addRow(PackageManager pm, JSONArray arr, String pkg, String label) {
        try {
            JSONObject o = new JSONObject();
            o.put("pkg", pkg);
            o.put("name", label);
            o.put("img", iconDataUrl(pm, pkg));
            arr.put(o);
        } catch (Exception ignored) { }
    }

    /** 系统给的原图标 → 84px → base64。用 WebP 压，一百多个图标也不到 200KB */
    private static String iconDataUrl(PackageManager pm, String pkg) {
        Bitmap bmp = null;
        try {
            Drawable d = pm.getApplicationIcon(pkg);
            int size = 84;
            bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(bmp);
            d.setBounds(0, 0, size, size);
            d.draw(cv);

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            boolean ok = bmp.compress(Bitmap.CompressFormat.WEBP, 82, out);
            String mime = "webp";
            if (!ok) {
                out.reset();
                bmp.compress(Bitmap.CompressFormat.PNG, 100, out);
                mime = "png";
            }
            return "data:image/" + mime + ";base64,"
                    + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable t) {
            return "";
        } finally {
            if (bmp != null) bmp.recycle();
        }
    }

    /** 打开「本应用」详情页做兜底（应用被卸载/装到分身空间之类） */
    public static void openSelfDetails(Context c) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Exception ignored) { }
    }
}
