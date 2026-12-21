-- Идемпотентная схема для локального SQLite и Turso (libSQL)
CREATE TABLE IF NOT EXISTS transactions (
  id         INTEGER PRIMARY KEY,
  type       TEXT    NOT NULL CHECK (type IN ('income', 'expense')),
  category   TEXT    NOT NULL,
  amount     REAL    NOT NULL CHECK (amount > 0),
  date       TEXT    NOT NULL,
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
