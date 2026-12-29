-- ログインとクラウドセーブの表（仕様 docs/tasks/14-cloud-save.md の2章）。
-- 時刻は UNIX 秒。D1 は索引への書き込みも1行と数えるため、WITHOUT ROWID で主キーの分を減らす。
-- 書き換えるときは、列と索引を足す新しいファイルを作る。

CREATE TABLE accounts (
  id TEXT NOT NULL PRIMARY KEY,
  tag TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  sync_day INTEGER NOT NULL,
  sync_count INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'discord', 'github')),
  subject TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX identities_account ON identities (account_id, provider);

CREATE TABLE sessions (
  token_hash TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  verified_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX sessions_account ON sessions (account_id);

-- session_hash は確認を始めたときのログイン。ログアウトや退会で一緒に消える。ログインしていなければ NULL。
CREATE TABLE pending (
  token_hash TEXT NOT NULL PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'link')),
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  session_hash TEXT REFERENCES sessions (token_hash) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX pending_session ON pending (session_hash);
CREATE INDEX pending_identity ON pending (provider, subject);

-- body は最後に置く。一覧で概要だけを読むとき、大きな中身を読まずに済む。
CREATE TABLE saves (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  kept INTEGER NOT NULL CHECK (kept IN (0, 1)),
  population INTEGER NOT NULL,
  money INTEGER NOT NULL,
  month INTEGER NOT NULL,
  map_size INTEGER NOT NULL,
  hash TEXT NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (account_id, generation)
) STRICT, WITHOUT ROWID;

-- 復元したときにやり直すための記録。アカウントが消えても残すため、外部キーを付けない。
CREATE TABLE journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('register', 'leave', 'link', 'unlink', 'delete-save')),
  account_id TEXT NOT NULL,
  provider TEXT,
  subject TEXT,
  at INTEGER NOT NULL
) STRICT;

CREATE TABLE alerts (
  kind TEXT NOT NULL,
  level INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (kind, level)
) STRICT, WITHOUT ROWID;
