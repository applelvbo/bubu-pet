-- 卜卜安装统计 · D1 表结构
-- 用法：wrangler d1 execute bubu-analytics --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS installs (
  id           TEXT    PRIMARY KEY,   -- 安装 ID：客户端首启生成的 32 位 hex，只存在本机
  first_seen   INTEGER NOT NULL,      -- 首次上报（服务器时间 ms）
  last_seen    INTEGER NOT NULL,      -- 最近一次启动
  opens        INTEGER NOT NULL DEFAULT 1,
  version      TEXT,                  -- 2.2.7
  version_code INTEGER,
  channel      TEXT,                  -- 固定 release
  brand        TEXT,                  -- HUAWEI
  model        TEXT,                  -- Mate 60 Pro
  os           TEXT,                  -- Android 14
  sdk          INTEGER,               -- 34
  width        INTEGER,               -- 1080
  height       INTEGER,               -- 2340
  lang         TEXT,
  tz           TEXT,
  country      TEXT,                  -- Cloudflare 按 IP 判的国家码
  region       TEXT,                  -- 省/州（英文）
  city         TEXT,
  colo         TEXT,                  -- 落哪个 CF 机房
  ip_hash      TEXT                   -- IP 的 SHA-256 前 12 位，只用于反刷量，可留空
);

CREATE INDEX IF NOT EXISTS idx_first_seen ON installs (first_seen);
CREATE INDEX IF NOT EXISTS idx_last_seen  ON installs (last_seen);
CREATE INDEX IF NOT EXISTS idx_country    ON installs (country);
