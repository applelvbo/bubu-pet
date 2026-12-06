# wttr.in / WorldWeatherOnline 天气码 → 中文映射表

数据源：wttr.in 返回的 `weatherCode`（数值码，主键）+ `weatherDesc`（英文，兜底）。
码表基准：WorldWeatherOnline `wwoConditionCodes.txt`（49 个标准码）+ wttr.in 中国扩展的 149（霾）。

## 完整映射（weatherCode → 中文 + emoji）

| code | 英文原文 | 中文 | emoji |
|------|----------|------|-------|
| 113 | Clear / Sunny | 晴 | ☀️ |
| 116 | Partly Cloudy | 多云 | ⛅ |
| 119 | Cloudy | 阴 | ☁️ |
| 122 | Overcast | 阴 | ☁️ |
| 143 | Mist | 薄雾 | 🌫️ |
| 176 | Patchy rain nearby | 局部阵雨 | 🌦️ |
| 179 | Patchy snow nearby | 局部阵雪 | 🌨️ |
| 182 | Patchy sleet nearby | 局部雨夹雪 | 🌧️ |
| 185 | Patchy freezing drizzle nearby | 局部冻毛毛雨 | 🌧️ |
| 200 | Thundery outbreaks in nearby | 附近雷暴 | ⛈️ |
| 227 | Blowing snow | 风吹雪 | 🌨️ |
| 230 | Blizzard | 暴风雪 | ❄️ |
| 248 | Fog | 雾 | 🌫️ |
| 260 | Freezing fog | 冻雾 | 🌫️ |
| 263 | Patchy light drizzle | 局部小毛毛雨 | 🌦️ |
| 266 | Light drizzle | 小毛毛雨 | 🌦️ |
| 281 | Freezing drizzle | 冻毛毛雨 | 🌧️ |
| 284 | Heavy freezing drizzle | 强冻毛毛雨 | 🌧️ |
| 293 | Patchy light rain | 局部小雨 | 🌦️ |
| 296 | Light rain | 小雨 | 🌦️ |
| 299 | Moderate rain at times | 间歇中雨 | 🌧️ |
| 302 | Moderate rain | 中雨 | 🌧️ |
| 305 | Heavy rain at times | 间歇大雨 | 🌧️ |
| 308 | Heavy rain | 大雨 | 🌧️ |
| 311 | Light freezing rain | 小冻雨 | 🌧️ |
| 314 | Moderate or heavy freezing rain | 中到强冻雨 | 🌧️ |
| 317 | Light sleet | 小雨夹雪 | 🌧️ |
| 320 | Moderate or heavy sleet | 中到强雨夹雪 | 🌧️ |
| 323 | Patchy light snow | 局部小雪 | 🌨️ |
| 326 | Light snow | 小雪 | 🌨️ |
| 329 | Patchy moderate snow | 局部中雪 | ❄️ |
| 332 | Moderate snow | 中雪 | ❄️ |
| 335 | Patchy heavy snow | 局部大雪 | ❄️ |
| 338 | Heavy snow | 大雪 | ❄️ |
| 350 | Ice pellets | 冰粒 | 🌧️ |
| 353 | Light rain shower | 小阵雨 | 🌦️ |
| 356 | Moderate or heavy rain shower | 中到强阵雨 | 🌧️ |
| 359 | Torrential rain shower | 暴雨 | 🌧️ |
| 362 | Light sleet showers | 小雨夹雪阵 | 🌧️ |
| 365 | Moderate or heavy sleet showers | 中到强雨夹雪阵 | 🌧️ |
| 368 | Light snow showers | 小阵雪 | 🌨️ |
| 371 | Moderate or heavy snow showers | 中到强阵雪 | ❄️ |
| 374 | Light showers of ice pellets | 小冰粒阵 | 🌧️ |
| 377 | Moderate or heavy showers of ice pellets | 中到强冰粒阵 | 🌧️ |
| 386 | Patchy light rain in area with thunder | 局部雷阵雨 | ⛈️ |
| 389 | Moderate or heavy rain in area with thunder | 雷阵雨 | ⛈️ |
| 392 | Patchy light snow in area with thunder | 局部雷阵雪 | ⛈️ |
| 395 | Moderate or heavy snow in area with thunder | 雷阵雪 | ⛈️ |
| 149 | Smoky haze（wttr.in 中国扩展码） | 霾 | 🌫️ |

## 使用说明

1. **主键用 `weatherCode`（数值码）**，最可靠、不随语言变化。
2. `weatherDesc` 英文只作兜底（当 code 不在表里时，尝试英文子串匹配）。
3. 温度用 `temp_C`（摄氏），体感用 `FeelsLikeC`。
4. 城市名**不用** wttr.in 返回的 `areaName`（中国城市名对不上），改用 IP 定位（ip-api.com）返回的 `city`。
