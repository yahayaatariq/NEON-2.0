import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SCHEMA = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL COLLATE NOCASE UNIQUE,
 email TEXT NOT NULL COLLATE NOCASE UNIQUE,
 password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
 google_sub TEXT UNIQUE, password_set INTEGER NOT NULL DEFAULT 1,
 role TEXT NOT NULL DEFAULT 'USER' CHECK(role IN ('OWNER','HEAD_ADMIN','ADMIN','MODERATOR','SUPPORT','USER')),
 banned INTEGER NOT NULL DEFAULT 0, ban_reason TEXT,
 bio TEXT NOT NULL DEFAULT '', avatar_hue INTEGER NOT NULL DEFAULT 265,
 last_seen_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions(
 id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 refresh_hash TEXT NOT NULL, prev_refresh_hash TEXT, prev_refresh_until INTEGER,
 user_agent TEXT, ip TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT,
 expires_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id,revoked);
CREATE TABLE IF NOT EXISTS wallets(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0),
 lifetime_earned INTEGER NOT NULL DEFAULT 0, total_spent INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS coin_ledger(
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 amount INTEGER NOT NULL, balance_after INTEGER NOT NULL, kind TEXT NOT NULL,
 ref TEXT NOT NULL UNIQUE, idempotency_key TEXT UNIQUE, meta TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_ledger_user ON coin_ledger(user_id,id DESC);
CREATE TABLE IF NOT EXISTS quests(
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'daily', target INTEGER NOT NULL CHECK(target>0),
 reward INTEGER NOT NULL CHECK(reward>=0), active INTEGER NOT NULL DEFAULT 1,
 expires_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS quest_progress(
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 quest_id INTEGER NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
 progress INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0,
 claimed_at TEXT, PRIMARY KEY(user_id,quest_id));
CREATE TABLE IF NOT EXISTS products(
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>=0), rarity TEXT NOT NULL DEFAULT 'common',
 css TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS inventory(
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
 equipped INTEGER NOT NULL DEFAULT 0, acquired_at TEXT NOT NULL DEFAULT (datetime('now')),
 PRIMARY KEY(user_id,product_id));
CREATE TABLE IF NOT EXISTS purchases(
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
 product_id INTEGER NOT NULL REFERENCES products(id), price INTEGER NOT NULL,
 ledger_ref TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS friendships(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')),
 UNIQUE(requester_id,addressee_id), CHECK(requester_id<>addressee_id));
CREATE INDEX IF NOT EXISTS idx_friends_addr ON friendships(addressee_id,status);
CREATE TABLE IF NOT EXISTS blocks(
 blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(blocker_id,blocked_id));
CREATE TABLE IF NOT EXISTS conversations(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 user_b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_a,user_b), CHECK(user_a<user_b));
CREATE TABLE IF NOT EXISTS messages(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL, image_url TEXT, read_at TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id,id);
CREATE TABLE IF NOT EXISTS reports(
 id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL REFERENCES users(id),
 reported_user_id INTEGER REFERENCES users(id), message_id INTEGER REFERENCES messages(id),
 reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), resolved_by INTEGER REFERENCES users(id));
CREATE TABLE IF NOT EXISTS notifications(
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', data TEXT,
 read_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id,read_at,id DESC);
CREATE TABLE IF NOT EXISTS game_scores(
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 game TEXT NOT NULL, score INTEGER NOT NULL, reward INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_scores_user_game ON game_scores(user_id,game,created_at);
CREATE TABLE IF NOT EXISTS announcements(
 id INTEGER PRIMARY KEY AUTOINCREMENT, author_id INTEGER NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS audit_logs(
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER REFERENCES users(id),
 action TEXT NOT NULL, target TEXT, details TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_audit_id ON audit_logs(id DESC);
CREATE TABLE IF NOT EXISTS admin_access_requests(
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 message TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending'
   CHECK(status IN ('pending','approved','rejected')),
 reviewed_by INTEGER REFERENCES users(id), granted_role TEXT,
 created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT);
CREATE INDEX IF NOT EXISTS idx_admin_req_status ON admin_access_requests(status,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_req_one_pending
 ON admin_access_requests(user_id) WHERE status='pending';
INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(1,datetime('now'));
INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(2,datetime('now'));
INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(3,datetime('now'));
INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(4,datetime('now'));
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Migration v2 for databases created before Google sign-in existed.
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  if (userCols.length && !userCols.some(c => c.name === 'google_sub')) {
    db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)');
  }
  // Migration v3: Google-created accounts have a random unknown password;
  // password_set=0 marks them so account deletion asks for typed DELETE
  // confirmation instead of a password the user never chose.
  if (userCols.length && !userCols.some(c => c.name === 'password_set')) {
    db.exec('ALTER TABLE users ADD COLUMN password_set INTEGER NOT NULL DEFAULT 1');
  }
  // Migration v4: short grace window for the previous refresh token, so two
  // near-simultaneous refreshes (double tap / reload on a slow connection)
  // do not revoke the session the user just signed in with.
  const sessionCols = db.prepare("PRAGMA table_info(sessions)").all();
  if (sessionCols.length && !sessionCols.some(c => c.name === 'prev_refresh_hash')) {
    db.exec('ALTER TABLE sessions ADD COLUMN prev_refresh_hash TEXT');
    db.exec('ALTER TABLE sessions ADD COLUMN prev_refresh_until INTEGER');
  }
  db.exec(SCHEMA);
  const get = db.prepare('SELECT value FROM settings WHERE key=?');
  if (!get.get('jwt_secret')) {
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)')
      .run('jwt_secret', process.env.NEONSQUAD_JWT_SECRET || randomBytes(32).toString('hex'));
  }
  for (const [k, v] of [['app_name', 'Nido'], ['welcome_bonus', '250'], ['daily_reward', '100'], ['maintenance', '0']]) {
    db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k, v);
  }
  seed(db);
  return db;
}

function seed(db) {
  if (db.prepare('SELECT COUNT(*) c FROM quests').get().c === 0) {
    const q = db.prepare('INSERT INTO quests(title,description,category,target,reward) VALUES(?,?,?,?,?)');
    q.run('First Steps', 'Open the app and say hello — tap progress once.', 'daily', 1, 50);
    q.run('Social Spark', 'Make progress 3 times by chatting / adding friends.', 'social', 3, 120);
    q.run('Arcade Warm-Up', 'Play mini-games and log 5 progress.', 'gaming', 5, 200);
    q.run('Weekly Grind', 'Log 10 progress this week.', 'weekly', 10, 500);
  }
  if (db.prepare('SELECT COUNT(*) c FROM products').get().c === 0) {
    const p = db.prepare('INSERT INTO products(name,description,category,price,rarity,css) VALUES(?,?,?,?,?,?)');
    p.run('Nido Pulse Frame', 'Animated purple profile frame', 'frame', 300, 'rare', 'frame-pulse');
    p.run('Electric Grid Background', 'Blue grid profile background', 'background', 450, 'rare', 'bg-grid');
    p.run('Voltage Name', 'Electric-blue username color', 'username_color', 200, 'common', 'name-voltage');
    p.run('Squad Founder Badge', 'Exclusive founder badge', 'badge', 1000, 'legendary', 'badge-founder');
    p.run('Cyber Dragon Banner', 'Limited gaming banner', 'banner', 800, 'epic', 'banner-dragon');
    p.run('Glitch Chat Effect', 'Glitch effect on your messages', 'chat_effect', 350, 'epic', 'chat-glitch');
  }
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}
