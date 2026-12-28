-- 脱敏构造的 SQLite 下载历史快照，结构与 src/utils/history.js v1 MIGRATIONS 完全一致
PRAGMA user_version = 1;
CREATE TABLE IF NOT EXISTS history(
  key_id TEXT NOT NULL,
  key_source TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  save_path TEXT NOT NULL DEFAULT '',
  finished_at INTEGER NOT NULL DEFAULT 0,
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  data TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_history_key ON history(key_id, key_source);
CREATE INDEX IF NOT EXISTS ix_history_status ON history(status);
CREATE INDEX IF NOT EXISTS ix_history_finished ON history(finished_at);
CREATE TABLE IF NOT EXISTS assets(
  key_id TEXT NOT NULL,
  key_source TEXT NOT NULL,
  save_path TEXT NOT NULL,
  finished_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(key_id, key_source)
);
INSERT INTO history(key_id, key_source, title, artist, album, status, save_path, finished_at, data) VALUES
  ('1001','netease','晴天','周杰伦','叶惠美','done','D:\\Music\\Lanyue\\周杰伦 - 晴天.flac',1732000100000,'{"id":"1001","source":"netease","title":"晴天","artist":"周杰伦","quality":"flac"}'),
  ('1002','qq','稻香','周杰伦','魔杰座','done','D:\\Music\\Lanyue\\周杰伦 - 稻香.mp3',1732000200000,'{"id":"1002","source":"qq","title":"稻香","artist":"周杰伦","quality":"mp3"}'),
  ('2001','netease','夜空中最亮的星','逃跑计划','世界','done','D:\\Music\\Lanyue\\逃跑计划 - 夜空中最亮的星.mp3',1732000300000,'{"id":"2001","source":"netease","title":"夜空中最亮的星","artist":"逃跑计划","quality":"mp3"}'),
  ('1003','netease','起风了','买辣椒也用券','起风了','done','D:\\Music\\Lanyue\\买辣椒也用券 - 起风了.mp3',1732400400000,'{"id":"1003","source":"netease","title":"起风了","artist":"买辣椒也用券","quality":"mp3"}'),
  ('4001','netease','示例曲目 B','示例歌手','','done','D:\\Music\\Lanyue\\示例歌手 - 示例曲目 B.flac',1766000400000,'{"id":"4001","source":"netease","title":"示例曲目 B","artist":"示例歌手","quality":"flac"}');
INSERT INTO assets(key_id, key_source, save_path, finished_at) VALUES
  ('1001','netease','D:\\Music\\Lanyue\\周杰伦 - 晴天.flac',1732000100000),
  ('1002','qq','D:\\Music\\Lanyue\\周杰伦 - 稻香.mp3',1732000200000),
  ('1003','netease','D:\\Music\\Lanyue\\买辣椒也用券 - 起风了.mp3',1732400400000),
  ('4001','netease','D:\\Music\\Lanyue\\示例歌手 - 示例曲目 B.flac',1766000400000);
