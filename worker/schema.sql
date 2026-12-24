CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  username TEXT,
  password_hash TEXT,
  google_sub TEXT,
  google_email TEXT,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT,
  is_allowed INTEGER NOT NULL DEFAULT 1,
  is_admin INTEGER NOT NULL DEFAULT 0,
  access_requested_at TEXT,
  notify_new_posts INTEGER NOT NULL DEFAULT 1,
  notify_comment_replies INTEGER NOT NULL DEFAULT 1,
  notify_all_comments INTEGER NOT NULL DEFAULT 1,
  notify_access_requests INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username) WHERE username IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens(user_id);

CREATE TABLE IF NOT EXISTS day_likes (
  day_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (day_id, user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS day_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  reply_to_id INTEGER REFERENCES day_comments(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_day_comments_day_id ON day_comments(day_id, created_at);

CREATE TABLE IF NOT EXISTS day_views (
  day_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day_id, user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_day_views_day_id ON day_views(day_id, last_seen_at);

CREATE TABLE IF NOT EXISTS day_notifications (
  day_id TEXT PRIMARY KEY,
  published_at TEXT NOT NULL,
  published_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  fb_post_id TEXT,
  emails_sent INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS drive_trip_meta_cache (
  trip_id TEXT PRIMARY KEY,
  meta_file_id TEXT NOT NULL,
  meta_modified_time TEXT NOT NULL,
  title TEXT,
  date TEXT,
  passengers TEXT,
  cover_name TEXT,
  is_past_trip INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drive_day_meta_cache (
  day_id TEXT PRIMARY KEY,
  txt_file_id TEXT NOT NULL,
  txt_modified_time TEXT NOT NULL,
  title TEXT,
  date TEXT,
  cover_name TEXT,
  updated_at TEXT NOT NULL
);
