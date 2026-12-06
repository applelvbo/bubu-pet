package com.bubu.pet;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 天气数据层（全免 key，公开分发零风险）：
 *
 *   1) 定位：ip-api.com（免 key、免注册）一次拿到 城市名 + 经纬度。
 *      城市名/经纬度缓存到本地；用户手动刷新（关开一次开关）时强制重新定位，
 *      因为 IP 变了可能人已经换城市了。
 *
 *   2) 天气：wttr.in（免 key）按经纬度查，拿当前实况 + 今日最高最低温 + 日出日落。
 *
 *   3) 翻译：weatherCode 是数值码（WorldWeatherOnline 码表），本地映射成中文，
 *      不用 wttr.in 返回的英文描述（它中文坏、城市名对不上）。
 *
 *   4) 加工：由温度/温差/降水/紫外线/风生成「怎么穿」和「注意什么」。
 *
 * 一天最多请求一次天气由调用方（PetService）节流，本类只负责「定位 + 查天气 + 加工」。
 */
public final class WeatherFetcher {

    private static final ExecutorService POOL = Executors.newSingleThreadExecutor();

    private WeatherFetcher() { }

    /** 一次完整的天气结果。字段都为展示准备，直接 toJson 丢给设置页画。 */
    public static final class W {
        public String city = "";
        public String desc = "";
        public int temp, feels, min, max, humidity, uv, rain, code;
        public String wind = "";
        public String sunrise = "";
        public String sunset = "";
        public String clothes = "";
        /** 气泡里用的短款式，如「毛衣+外套」 */
        public String clothesShort = "";
        public final List<String> tips = new ArrayList<>();
        /** 气泡第二行用的短提示，如「戴口罩 · 早晚加衣」 */
        public String notice = "";
        /** 头顶气泡用的一句话：郑州市 霾 6~15℃ */
        public String text = "";
        public String updated = "";
        /** 这份数据属于哪一天（yyyy-MM-dd），设置页拿它判断数据是不是隔夜的 */
        public String day = "";

        /* ---- 明日天气：设置页一段简述 + 18:00 播报用 ---- */
        public String tDesc = "";
        public int tMin, tMax, tRain;
        public String tNotice = "";
        /** 「明天 阴 4~11℃ · 带伞 · 穿薄外套」 */
        public String tLine = "";
        /** 设置页用的整句提醒：「明天有雨，出门带把伞，路上慢点」 */
        public String tTip = "";

        public String toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", true);
                o.put("city", city);
                o.put("desc", desc);
                o.put("temp", temp);
                o.put("feels", feels);
                o.put("min", min);
                o.put("max", max);
                o.put("humidity", humidity);
                o.put("uv", uv);
                o.put("rain", rain);
                o.put("wind", wind);
                o.put("sunrise", sunrise);
                o.put("sunset", sunset);
                o.put("clothes", clothes);
                o.put("clothesShort", clothesShort);
                o.put("tips", new JSONArray(tips));
                o.put("notice", notice);
                o.put("text", text);
                o.put("updated", updated);
                o.put("day", day);
                o.put("tDesc", tDesc);
                o.put("tMin", tMin);
                o.put("tMax", tMax);
                o.put("tRain", tRain);
                o.put("tNotice", tNotice);
                o.put("tLine", tLine);
                o.put("tTip", tTip);
            } catch (Exception ignored) { }
            return o.toString();
        }

        public String shortText() {
            return text;
        }
    }

    public interface Callback {
        /** 成功回调完整天气，失败回调 null（回调在子线程） */
        void onResult(W w);
    }

    /** 拿当前城市名（IP 定位缓存的结果） */
    public static String currentCity(Context c) {
        SharedPreferences sp = c.getSharedPreferences("pet", Context.MODE_PRIVATE);
        return sp.getString("weatherCity", "");
    }

    /** 天气缓存有效期：1 小时内不重复打接口（开关来回切、设置页反复打开都不再请求） */
    public static final long CACHE_MS = 60 * 60_000L;

    /** 上次成功拉到的天气 JSON（页面秒开时先拿它画，不用等网络） */
    public static String cachedJson(Context c) {
        SharedPreferences sp = c.getSharedPreferences("pet", Context.MODE_PRIVATE);
        return sp.getString("weatherJson", "");
    }

    /** 还在一小时有效期内就返回缓存的 JSON，过期/没有就返回空串 */
    public static String freshJson(Context c) {
        SharedPreferences sp = c.getSharedPreferences("pet", Context.MODE_PRIVATE);
        String json = sp.getString("weatherJson", "");
        if (json.isEmpty()) return "";
        long at = sp.getLong("weatherAt", 0);
        if (at <= 0 || System.currentTimeMillis() - at > CACHE_MS) return "";
        return json;
    }

    /** 缓存是否还在有效期内 */
    public static boolean cacheFresh(Context c) {
        return !freshJson(c).isEmpty();
    }

    /** 缓存优先拉一次，不强制重新定位（每日首次亮屏走这条） */
    public static void fetch(Context c, Callback cb) {
        fetch(c, false, cb);
    }

    /**
     * 后台拉一次天气。
     *
     * @param forceLocate true = 忽略城市缓存，重新打 ip-api 定位（用户手动刷新时用，
     *                    因为他可能换城市了）；false = 城市缓存优先，省一次请求
     */
    public static void fetch(Context c, boolean forceLocate, Callback cb) {
        final Context app = c.getApplicationContext();
        POOL.execute(() -> {
            W w = null;
            try {
                String[] loc = resolveLocation(app, forceLocate);
                if (loc == null) {
                    android.util.Log.w("BubuWeather", "定位失败，跳过");
                    if (cb != null) cb.onResult(null);
                    return;
                }
                w = fetchWeather(loc[0], Double.parseDouble(loc[1]), Double.parseDouble(loc[2]));
                if (w != null) {
                    // 落盘：设置页秒开、气泡重挂都靠它
                    app.getSharedPreferences("pet", Context.MODE_PRIVATE).edit()
                            .putString("weatherJson", w.toJson())
                            .putString("weatherText", w.text)
                            .putString("weatherUpdated", w.updated)
                            .putLong("weatherAt", System.currentTimeMillis())
                            .apply();
                    android.util.Log.i("BubuWeather", "天气结果：" + w.text
                            + " | 穿：" + w.clothes + " | " + w.tips);
                }
            } catch (Exception e) {
                android.util.Log.w("BubuWeather", "fetch failed: " + e);
            }
            if (cb != null) cb.onResult(w);
        });
    }

    /**
     * 定位：默认读缓存（城市名 + 经纬度），force=true 或缓存空才打 ip-api。
     * ip-api.com 免费接口返回 city/lat/lon，一次搞定城市名 + 经纬度。
     */
    private static String[] resolveLocation(Context app, boolean force) {
        SharedPreferences sp = app.getSharedPreferences("pet", Context.MODE_PRIVATE);
        String city = sp.getString("weatherCity", "");
        String latS = sp.getString("weatherLat", "");
        String lonS = sp.getString("weatherLon", "");
        if (!force && !city.isEmpty() && !latS.isEmpty() && !lonS.isEmpty()) {
            return new String[]{city, latS, lonS};
        }
        try {
            String body = http("http://ip-api.com/json/?lang=zh-CN&fields=status,message,city,lat,lon");
            JSONObject o = new JSONObject(body);
            if (!"success".equals(o.optString("status"))) {
                android.util.Log.w("BubuWeather", "ip-api 失败：" + o.optString("message"));
                return null;
            }
            String c = o.optString("city", "").trim();
            double lat = o.optDouble("lat", 0);
            double lon = o.optDouble("lon", 0);
            if (c.isEmpty() || lat == 0 || lon == 0) return null;
            sp.edit()
                    .putString("weatherCity", c)
                    .putString("weatherLat", String.valueOf(lat))
                    .putString("weatherLon", String.valueOf(lon))
                    .apply();
            return new String[]{c, String.valueOf(lat), String.valueOf(lon)};
        } catch (Exception e) {
            android.util.Log.w("BubuWeather", "ip-api 异常：" + e);
            return null;
        }
    }

    /** wttr.in 按经纬度查天气（免 key），一次拿全：实况 + 今日高低温 + 日出日落 */
    private static W fetchWeather(String city, double lat, double lon) throws Exception {
        String body = http("https://wttr.in/" + lat + "," + lon + "?format=j1&lang=zh");
        JSONObject root = new JSONObject(body);

        JSONArray cond = root.optJSONArray("current_condition");
        if (cond == null || cond.length() == 0) {
            android.util.Log.w("BubuWeather", "wttr.in 无 current_condition");
            return null;
        }
        JSONObject cur = cond.optJSONObject(0);
        if (cur == null) return null;

        W w = new W();
        w.city = city;
        w.temp = (int) Math.round(optD(cur, "temp_C"));
        w.feels = (int) Math.round(optD(cur, "FeelsLikeC"));
        w.humidity = (int) Math.round(optD(cur, "humidity"));
        w.uv = (int) Math.round(optD(cur, "uvIndex"));
        w.code = cur.optInt("weatherCode", 0);
        w.desc = codeToChinese(w.code, enDesc(cur));
        if (w.desc == null || w.desc.isEmpty()) {
            android.util.Log.w("BubuWeather", "未知天气码：" + w.code + " / " + enDesc(cur));
            return null;
        }
        w.wind = windCn(cur.optString("winddir16Point", ""), (int) Math.round(optD(cur, "windspeedKmph")));

        // 今日高低温 / 日出日落 / 降水概率
        JSONArray days = root.optJSONArray("weather");
        if (days != null && days.length() > 0) {
            JSONObject d0 = days.optJSONObject(0);
            if (d0 != null) {
                w.max = (int) Math.round(optD(d0, "maxtempC"));
                w.min = (int) Math.round(optD(d0, "mintempC"));
                // 紫外线用今日峰值（夜里当前值是 0，但白天该不该防晒要看峰值）
                w.uv = Math.max(w.uv, (int) Math.round(optD(d0, "uvIndex")));
                w.rain = maxRainChance(d0);
                JSONArray ast = d0.optJSONArray("astronomy");
                if (ast != null && ast.length() > 0) {
                    JSONObject a = ast.optJSONObject(0);
                    if (a != null) {
                        w.sunrise = to24h(a.optString("sunrise", ""));
                        w.sunset = to24h(a.optString("sunset", ""));
                    }
                }
            }
        }
        // 没有今日高低温就退回实况温度，别显示 0℃ 这种假数据
        if (w.max == 0 && w.min == 0) { w.max = w.temp; w.min = w.temp; }

        parseTomorrow(w, days);

        w.clothes = clothesFor(w.max, w.min, w.temp);
        w.clothesShort = clothesShort(w.max);
        buildTips(w);
        w.updated = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.CHINA)
                .format(new java.util.Date());
        w.day = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
                .format(new java.util.Date());

        // 气泡三行：现在怎么样 / 今天多少度 / 该注意啥 + 穿什么
        StringBuilder sb = new StringBuilder(city).append(' ').append(w.desc)
                .append(' ').append(w.temp).append("℃");
        sb.append('\n').append("今天 ").append(w.min).append('~').append(w.max).append("℃")
                .append(" · 体感 ").append(w.feels).append("℃");
        sb.append('\n');
        if (!w.notice.isEmpty()) sb.append(w.notice).append(" · ");
        sb.append("穿").append(w.clothesShort);
        w.text = sb.toString();
        return w;
    }

    /**
     * 明日天气：只取「几度到几度 + 什么天 + 一句注意」。
     * 明天的描述用中午 12:00 那个时段的天气码（一天里最有代表性的一格），
     * 因为 wttr.in 的 weather[1] 本身不带一个「整日描述」字段。
     */
    private static void parseTomorrow(W w, JSONArray days) {
        if (days == null || days.length() < 2) return;
        JSONObject d1 = days.optJSONObject(1);
        if (d1 == null) return;
        w.tMax = (int) Math.round(optD(d1, "maxtempC"));
        w.tMin = (int) Math.round(optD(d1, "mintempC"));
        w.tRain = maxRainChance(d1);

        int code = 0;
        JSONArray h = d1.optJSONArray("hourly");
        if (h != null && h.length() > 0) {
            JSONObject noon = h.optJSONObject(Math.min(4, h.length() - 1));
            if (noon != null) code = noon.optInt("weatherCode", 0);
        }
        String desc = codeToChinese(code, "");
        w.tDesc = (desc == null || desc.isEmpty()) ? "多云" : desc;

        // 借用同一套规则算一句短提示：明天的天气码、明天的温度、明天的降水
        W t = new W();
        t.desc = w.tDesc;
        t.max = w.tMax;
        t.min = w.tMin;
        t.rain = w.tRain;
        t.uv = (int) Math.round(optD(d1, "uvIndex"));
        t.humidity = w.humidity;
        t.wind = w.wind;
        buildNotice(t);
        w.tNotice = t.notice;

        StringBuilder sb = new StringBuilder("明天 ").append(w.tDesc).append(' ')
                .append(w.tMin).append('~').append(w.tMax).append("℃");
        if (!w.tNotice.isEmpty()) sb.append(" · ").append(w.tNotice);
        if (w.tMin <= 0) sb.append(" · 注意防冻");
        w.tLine = sb.toString();
        w.tTip = tomorrowTip(w);
    }

    /**
     * 明天那句「人话」：不说废话，直接告诉他明天出门要注意什么。
     * 顺序按「安全 > 保暖 > 舒适」排，前面命中就不往下走了。
     */
    private static String tomorrowTip(W w) {
        String d = w.tDesc == null ? "" : w.tDesc;
        boolean snow = d.contains("雪") || d.contains("冰") || d.contains("冻");
        boolean rain = d.contains("雨") || d.contains("雷") || w.tRain >= 50;
        if (snow) return "明天有雪，路上打滑，慢点走";
        if (rain) return "明天有雨，出门带把伞，路上慢点";
        if (d.contains("霾") || d.contains("雾")) return "明天有霾，出门戴个口罩";
        if (w.tMin <= 0) return "明天零下，路面可能结冰，慢点走";
        int drop = w.max - w.tMax;
        if (drop >= 5) return "明天比今天冷 " + drop + " 度，多穿一件";
        if (w.tMax >= 33) return "明天很热，注意防暑补水";
        if (w.tMax - w.tMin >= 12) return "明天早晚温差大，带件外套";
        return "明天天气平稳，正常安排就好";
    }

    private static double optD(JSONObject o, String k) {
        return o.optDouble(k, 0);
    }

    private static String enDesc(JSONObject cur) {
        JSONArray a = cur.optJSONArray("weatherDesc");
        if (a != null && a.length() > 0) {
            JSONObject o = a.optJSONObject(0);
            if (o != null) return o.optString("value", "");
        }
        return "";
    }

    /** 今日逐时降水概率取最大，代表「今天会不会下」 */
    private static int maxRainChance(JSONObject day) {
        JSONArray h = day.optJSONArray("hourly");
        int max = 0;
        if (h == null) return max;
        for (int i = 0; i < h.length(); i++) {
            JSONObject o = h.optJSONObject(i);
            if (o == null) continue;
            max = Math.max(max, o.optInt("chanceofrain", 0));
            max = Math.max(max, o.optInt("chanceofsnow", 0));
        }
        return max;
    }

    /** 日出日落："07:17 AM" → "07:17" */
    private static String to24h(String t) {
        if (t == null) return "";
        t = t.trim();
        try {
            java.text.SimpleDateFormat in = new java.text.SimpleDateFormat("hh:mm a", java.util.Locale.US);
            java.text.SimpleDateFormat out = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.US);
            java.util.Date d = in.parse(t);
            return d == null ? t : out.format(d);
        } catch (Exception e) {
            return t;
        }
    }

    /** 风向 16 方位 → 中文 + 蒲福风级 */
    private static String windCn(String dir16, int kmph) {
        String[] p = {"N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
                "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"};
        String[] cn = {"北", "北偏东", "东北", "东偏北", "东", "东偏南", "东南", "南偏东",
                "南", "南偏西", "西南", "西偏南", "西", "西偏北", "西北", "北偏西"};
        String name = "";
        for (int i = 0; i < p.length; i++) {
            if (p[i].equalsIgnoreCase(dir16)) { name = cn[i]; break; }
        }
        int level = beaufort(kmph);
        if (name.isEmpty()) return level + "级风";
        return name + "风 " + level + "级";
    }

    private static int beaufort(int kmph) {
        int[] top = {1, 5, 11, 19, 28, 38, 49, 61, 74, 88, 102, 117};
        for (int i = 0; i < top.length; i++) {
            if (kmph < top[i]) return i;
        }
        return 12;
    }

    /** 穿什么：按今日最高温定主基调，温差大再补一句 */
    private static String clothesFor(int max, int min, int now) {
        String s;
        if (max >= 33) s = "短袖短裤，穿轻薄透气的，注意防晒";
        else if (max >= 28) s = "短袖 + 薄长裤，午后有点热";
        else if (max >= 23) s = "长袖衬衫或薄 T 恤，最舒服的温度";
        else if (max >= 18) s = "长袖 + 薄外套，脱穿都方便";
        else if (max >= 13) s = "卫衣或毛衣 + 外套";
        else if (max >= 8) s = "厚外套 / 薄羽绒，里面加件毛衣";
        else if (max >= 3) s = "棉衣或羽绒服，围巾手套备上";
        else if (max >= 0) s = "羽绒服 + 厚裤子，帽子围巾都戴上";
        else s = "厚羽绒 + 帽子围巾手套，能不出门就别出门";
        if (max - min >= 10 && min <= 15) s += "；早晚温差大，加件外套";
        return s;
    }

    /** 气泡用的短款式：只留最关键的穿着，长句留给设置页 */
    private static String clothesShort(int max) {
        if (max >= 33) return "短袖短裤";
        if (max >= 28) return "短袖";
        if (max >= 23) return "薄长袖";
        if (max >= 18) return "长袖+薄外套";
        if (max >= 13) return "毛衣+外套";
        if (max >= 8) return "厚外套";
        if (max >= 3) return "棉衣/羽绒";
        if (max >= 0) return "羽绒服+厚裤";
        return "厚羽绒";
    }

    /** 注意什么：最多三条，按重要性排（先安全，再舒适） */
    private static void buildTips(W w) {
        w.tips.clear();
        String d = w.desc == null ? "" : w.desc;
        if (d.contains("雨") || d.contains("雷")) w.tips.add("有雨，伞别忘带");
        if (d.contains("雪") || d.contains("冰")) w.tips.add("路面可能湿滑结冰，注意脚下");
        if (w.rain >= 50 && !d.contains("雨")) w.tips.add("今天降水概率 " + w.rain + "%，带把伞稳妥");
        if (d.contains("霾") || d.contains("雾")) w.tips.add("能见度差、空气不好，戴个口罩");
        if (w.uv >= 6) w.tips.add("紫外线强，涂点防晒、戴个帽子");
        if (w.max >= 33) w.tips.add("高温天，多喝水别中暑");
        if (w.min <= 0) w.tips.add("零下，注意防冻，水管电器也留意");
        if (w.humidity > 0 && w.humidity <= 30) w.tips.add("空气干燥，多喝水、涂润唇膏");
        if (w.humidity >= 85) w.tips.add("湿气重，衣服不容易干");
        if (w.wind != null && (w.wind.endsWith("5级") || w.wind.endsWith("6级")
                || w.wind.endsWith("7级") || w.wind.endsWith("8级"))) {
            w.tips.add("风有点大，骑车注意稳当");
        }
        while (w.tips.size() > 3) w.tips.remove(w.tips.size() - 1);
        if (w.tips.isEmpty()) w.tips.add("天气平稳，正常安排就好");
        buildNotice(w);
    }

    /**
     * 气泡第二行的短提示：一句能立刻照做的话，最多两条，用「·」隔开。
     * 长句子塞进 30 字宽的气泡里会折成三行，很难看，所以这里只给短语。
     */
    private static void buildNotice(W w) {
        List<String> n = new ArrayList<>();
        String d = w.desc == null ? "" : w.desc;
        if (d.contains("雨") || d.contains("雷")) n.add("带伞");
        if (d.contains("雪") || d.contains("冰")) n.add("路滑慢行");
        if (d.contains("霾") || d.contains("雾")) n.add("戴口罩");
        if (n.isEmpty() && w.rain >= 50) n.add("带伞");
        if (w.uv >= 6) n.add("防晒");
        if (w.max >= 33) n.add("防中暑");
        if (w.min <= 0) n.add("注意防冻");
        if (w.max - w.min >= 10 && w.min <= 15) n.add("早晚加衣");
        if (w.humidity > 0 && w.humidity <= 30) n.add("多喝水");
        if (w.wind != null && (w.wind.endsWith("5级") || w.wind.endsWith("6级")
                || w.wind.endsWith("7级") || w.wind.endsWith("8级"))) n.add("风大");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < Math.min(2, n.size()); i++) {
            if (i > 0) sb.append(" · ");
            sb.append(n.get(i));
        }
        w.notice = sb.toString();
    }

    /** weatherCode（WorldWeatherOnline 数值码）→ 中文。code 不认识时退回英文描述兜底。 */
    private static String codeToChinese(int code, String enDesc) {
        switch (code) {
            case 113: return "晴";
            case 116: return "多云";
            case 119: return "阴";
            case 122: return "阴";
            case 143: return "薄雾";
            case 149: return "霾";               // wttr.in 中国扩展码
            case 176: return "局部阵雨";
            case 179: return "局部阵雪";
            case 182: return "局部雨夹雪";
            case 185: return "局部冻毛毛雨";
            case 200: return "附近雷暴";
            case 227: return "风吹雪";
            case 230: return "暴风雪";
            case 248: return "雾";
            case 260: return "冻雾";
            case 263: return "局部小毛毛雨";
            case 266: return "小毛毛雨";
            case 281: return "冻毛毛雨";
            case 284: return "强冻毛毛雨";
            case 293: return "局部小雨";
            case 296: return "小雨";
            case 299: return "间歇中雨";
            case 302: return "中雨";
            case 305: return "间歇大雨";
            case 308: return "大雨";
            case 311: return "小冻雨";
            case 314: return "中到强冻雨";
            case 317: return "小雨夹雪";
            case 320: return "中到强雨夹雪";
            case 323: return "局部小雪";
            case 326: return "小雪";
            case 329: return "局部中雪";
            case 332: return "中雪";
            case 335: return "局部大雪";
            case 338: return "大雪";
            case 350: return "冰粒";
            case 353: return "小阵雨";
            case 356: return "中到强阵雨";
            case 359: return "暴雨";
            case 362: return "小雨夹雪阵";
            case 365: return "中到强雨夹雪阵";
            case 368: return "小阵雪";
            case 371: return "中到强阵雪";
            case 374: return "小冰粒阵";
            case 377: return "中到强冰粒阵";
            case 386: return "局部雷阵雨";
            case 389: return "雷阵雨";
            case 392: return "局部雷阵雪";
            case 395: return "雷阵雪";
            default:
                if (enDesc == null) return null;
                String d = enDesc.toLowerCase();
                if (d.contains("thunder")) return "雷阵雨";
                if (d.contains("snow")) return "雪";
                if (d.contains("sleet") || d.contains("ice")) return "雨夹雪";
                if (d.contains("drizzle")) return "毛毛雨";
                if (d.contains("rain")) return "雨";
                if (d.contains("haze")) return "霾";
                if (d.contains("fog") || d.contains("mist")) return "雾";
                if (d.contains("clear") || d.contains("sunny")) return "晴";
                if (d.contains("cloudy") || d.contains("overcast")) return "阴";
                return null;
        }
    }

    private static String http(String url) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(8000);
        conn.setInstanceFollowRedirects(true);
        // wttr.in 默认返回 gzip，显式声明并解压；ip-api 返回纯 JSON 不受影响
        conn.setRequestProperty("Accept-Encoding", "gzip");
        conn.setRequestProperty("User-Agent",
                "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36");
        try {
            int code = conn.getResponseCode();
            if (code / 100 != 2) throw new Exception("http " + code);
            InputStream in = conn.getInputStream();
            String enc = conn.getContentEncoding();
            if (enc != null && enc.toLowerCase().contains("gzip")) {
                in = new java.util.zip.GZIPInputStream(in);
            }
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
