# 卜卜 · 安装统计（Cloudflare Worker + D1）

一个自己搭的最小统计后端：**没有第三方 SDK，没有设备号，没有原始 IP**。
release 包启动时报一条，debug 包一条都不报。

## 已经部署好了（2026-12-02）

| 项 | 值 |
|---|---|
| 上报接口（客户端填这个） | `https://bubu-analytics.lbobo.workers.dev/v1/install` |
| 看板 | https://bubu-analytics.lbobo.workers.dev/?key=813326e32a07f3e0703a0b58 |
| 汇总 JSON | `…/api/stats?key=813326e32a07f3e0703a0b58` |
| ADMIN_KEY | `813326e32a07f3e0703a0b58` |
| Account ID | `6ae0eed66ecb7cb8423f3a218e79a5df` |
| D1 database_id | `850bb1c9-8f63-4f38-9560-75837cc6e317` |
| 区域 | APAC |

这个 key 等于看板密码，别贴到公开的地方。要换：`wrangler secret put ADMIN_KEY`。

**改完代码重新发布**（在 `mobile/tools/analytics-worker/` 目录里跑）：

```bash
npx wrangler deploy
```

第一次部署踩过的坑：**新注册的 `<子域>.workers.dev` 证书要等 5~10 分钟才生效**，期间所有请求都是 TLS `handshake failure`，不是代码问题，等着就行。



```
tools/analytics-worker/
├── worker.js        # 全部代码（上报接口 + 汇总接口 + 一个看板页）
├── schema.sql       # D1 建表
├── wrangler.toml    # CF 配置（database_id 要自己填）
└── README.md
```

## 部署（一次性，约 5 分钟）

```bash
npm i -g wrangler            # 或者 npx wrangler 每次临时拉
wrangler login                # 浏览器授权，免费账号就够

wrangler d1 create bubu-analytics
#  ↑ 输出里有一行 database_id = "xxxx-xxxx"，填进 wrangler.toml

wrangler d1 execute bubu-analytics --remote --file=./schema.sql
wrangler secret put ADMIN_KEY   # 自己起个长随机串，看数据时用

wrangler deploy
#  ↑ 得到 https://bubu-analytics.<你的子域>.workers.dev
```

本地先跑通（不花任何额度）：

```bash
echo 'ADMIN_KEY=testkey123' > .dev.vars
wrangler d1 execute bubu-analytics --local --file=./schema.sql
wrangler dev --local            # http://127.0.0.1:8787
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/install` | 客户端上报，body ≤ 2KB |
| GET | `/api/stats?key=…` | 汇总 JSON |
| GET | `/api/list?key=…` | 最近 100 条明细 |
| GET | `/?key=…` | 看板页面 |
| GET | `/healthz` | 探活 |

## 上报协议的 JSON

客户端每次启动发一次，字段全部可选，服务端会截断超长值：

```json
{
  "id": "9f2c1e8ab34d47c29e5f6a7b8c9d0e1f",
  "v":  "2.2.7",
  "vc": 36,
  "ch": "release",
  "br": "HUAWEI",
  "m":  "Mate 60 Pro",
  "os": "Android 14",
  "sdk": 34,
  "w": 1080,
  "h": 2340,
  "lang": "zh-CN",
  "tz": "Asia/Shanghai"
}
```

| 字段 | 来源 | 用途 |
|---|---|---|
| `id` | 首次启动生成的 32 位 hex，存 SharedPreferences | 主键，同一台设备只算一次安装 |
| `v` / `vc` | `BuildConfig` 或 PackageInfo | 版本分布 |
| `ch` | `"release"` | **服务端只收 release，其余返回 202 跳过** |
| `br` / `m` | `Build.MANUFACTURER` / `Build.MODEL` | 机型分布 |
| `os` / `sdk` | `Build.VERSION.RELEASE` / `SDK_INT` | 系统分布 |
| `w` / `h` | 屏幕像素 | 适配参考 |
| `lang` / `tz` | Locale / TimeZone | 参考 |

服务端自己补：`country` / `region` / `city`（Cloudflare 按 IP 判断，**不存原始 IP**，只存其 SHA-256 前 12 位用于反刷量）、`colo`、`first_seen`、`last_seen`、`opens`。

幂等：同一个 `id` 重复上报只更新 `last_seen` 并把 `opens + 1`，不会重复计算安装量。

## 手工测一条

```bash
curl -X POST https://你的域名/v1/install \
  -H 'content-type: application/json' \
  -d '{"id":"0123456789abcdef0123456789abcdef","v":"2.2.7","vc":36,"ch":"release","m":"Mate 60 Pro","br":"HUAWEI","os":"Android 14","sdk":34,"w":1080,"h":2340,"lang":"zh-CN","tz":"Asia/Shanghai"}'
# {"ok":true}
```

## 三个坑

1. **`workers.dev` 在国内不稳**。这个域名在部分网络被污染，手机上报可能直接超时。你如果有域名托管在 Cloudflare，在 Worker 的 Settings → Domains & Routes 里绑一个自己的子域（例如 `stat.你的域名.com`），国内访问正常得多。客户端上报失败要**静默吞掉**，绝不能因为这个影响启动。
2. **`request.cf` 只有真实部署才有**，`wrangler dev` 本地是模拟的（会给你 JP/Tokyo 这种假数据），别拿本地数据当真实地域。
3. Cloudflare 对大陆 IP 的城市级判断经常只到省，`city` 可能是空的，看板里会退化成只显示省名。要精确到市得自己接 IP 库，不值当。

## 额度（免费计划，个人用不完）

- Workers：10 万请求/天
- D1：500 万行读/天、10 万行写/天、5 GB 存储

按每次启动 1 个请求算，几千次启动/天完全在免费范围内。

## 隐私

- 无第三方 SDK，无 OAID / IMEI / MAC / 通讯录读取
- 不存原始 IP，只存哈希前 12 位
- debug 包不初始化，本地调试不会污染数据
- 数据只在你自己账号的 D1 里，随时可 `DELETE FROM installs` 清空
