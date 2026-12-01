-- 新闻 AI 情绪研判记录：云 LLM 对快讯关联标的的利好/利空判断
CREATE TABLE IF NOT EXISTS ai_news_signals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sec_id       TEXT NOT NULL,
  sec_name     TEXT NOT NULL,
  news_id      TEXT NOT NULL,
  news_title   TEXT NOT NULL,
  direction    TEXT NOT NULL CHECK (direction IN ('up','down','flat')),
  confidence   INTEGER NOT NULL DEFAULT 0,
  reason       TEXT NOT NULL DEFAULT '',
  model        TEXT NOT NULL DEFAULT '',
  triggered_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_ai_news_signals_sec ON ai_news_signals(sec_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_news_signals_news ON ai_news_signals(news_id);

-- 已分析过的新闻 id（增量去重：每 5 分钟只分析新出现的快讯，避免重复烧 token）
CREATE TABLE IF NOT EXISTS ai_news_processed (
  news_id      TEXT PRIMARY KEY,
  processed_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
