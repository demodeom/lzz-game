import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');
export const SESSION_DIR = path.join(DATA_DIR, 'sessions');
export const COLLECTION_DIR = path.join(DATA_DIR, 'collections');

for (const dir of [DATA_DIR, SESSION_DIR, COLLECTION_DIR]) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS console_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  refresh_time TEXT NOT NULL DEFAULT '01:00',
  refresh_mode TEXT NOT NULL DEFAULT 'fixed',
  refresh_interval_days INTEGER NOT NULL DEFAULT 1,
  random_start TEXT NOT NULL DEFAULT '00:00',
  random_end TEXT NOT NULL DEFAULT '23:59',
  last_refresh_day TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  uid TEXT,
  nickname TEXT,
  avatar TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  session_file TEXT,
  last_login_at TEXT,
  last_collect_at TEXT,
  collect_status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT,
  punish_count INTEGER NOT NULL DEFAULT 0,
  report_count INTEGER NOT NULL DEFAULT 0,
  credit_status TEXT NOT NULL DEFAULT 'idle',
  credit_score INTEGER,
  credit_mtime INTEGER,
  credit_collect_at TEXT,
  credit_error TEXT,
  credit_session_file TEXT,
  cf_status TEXT NOT NULL DEFAULT 'idle',
  cf_score INTEGER,
  cf_collect_at TEXT,
  cf_error TEXT,
  cf_session_file TEXT,
  cf_nickname TEXT,
  cf_area_name TEXT,
  next_refresh_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_accounts_user ON accounts(user_id);
`);

// 兼容旧数据库：补充定时更新设置字段
const settingsColumns = new Set(db.prepare('PRAGMA table_info(console_settings)').all().map((c) => c.name));
for (const [name, definition] of [
  ['refresh_mode', "TEXT NOT NULL DEFAULT 'fixed'"],
  ['refresh_interval_days', 'INTEGER NOT NULL DEFAULT 1'],
  ['random_start', "TEXT NOT NULL DEFAULT '00:00'"],
  ['random_end', "TEXT NOT NULL DEFAULT '23:59'"],
]) {
  if (!settingsColumns.has(name)) db.exec(`ALTER TABLE console_settings ADD COLUMN ${name} ${definition}`);
}

// 兼容旧数据库：补充腾讯游戏信用、穿越火线安全分相关字段
const accountColumns = new Set(db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name));
for (const [name, definition] of [
  ['credit_status', "TEXT NOT NULL DEFAULT 'idle'"],
  ['credit_score', 'INTEGER'],
  ['credit_mtime', 'INTEGER'],
  ['credit_collect_at', 'TEXT'],
  ['credit_error', 'TEXT'],
  ['credit_session_file', 'TEXT'],
  ['cf_status', "TEXT NOT NULL DEFAULT 'idle'"],
  ['cf_score', 'INTEGER'],
  ['cf_collect_at', 'TEXT'],
  ['cf_error', 'TEXT'],
  ['cf_session_file', 'TEXT'],
  ['cf_nickname', 'TEXT'],
  ['cf_area_name', 'TEXT'],
  ['next_refresh_at', 'TEXT'],
]) {
  if (!accountColumns.has(name)) db.exec(`ALTER TABLE accounts ADD COLUMN ${name} ${definition}`);
}

export function nowIso() {
  return new Date().toISOString();
}
