-- 指标选股：与自选完全独立的第二列表，按 5 分钟 K 线的 MACD/KDJ 金叉死叉提醒
CREATE TABLE IF NOT EXISTS screen_watchlist (
  sec_id         TEXT PRIMARY KEY,
  code           TEXT NOT NULL,
  name           TEXT NOT NULL,
  market_type    INTEGER NOT NULL,
  sort_order     INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  alerts_enabled INTEGER NOT NULL DEFAULT 1
);

-- 已触发的金叉死叉信号（面板展示最近信号 + 防重复依据）
CREATE TABLE IF NOT EXISTS screen_signals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sec_id       TEXT NOT NULL,
  sec_name     TEXT NOT NULL,
  signal       TEXT NOT NULL CHECK (signal IN ('macdGolden','macdDeath','kdjGolden','kdjDeath')),
  bar_time     TEXT NOT NULL,
  price        REAL,
  triggered_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_screen_signals_sec
  ON screen_signals(sec_id, id DESC);
