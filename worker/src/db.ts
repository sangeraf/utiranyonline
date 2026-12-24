import {
  generateRandomToken,
  hashPassword,
  normalizeUsername,
  sha256Hex,
  validatePassword,
  validateProfilePicture,
  verifyPassword,
} from './password.ts';
import type {
  AuthUser,
  CommentItem,
  DayLikesState,
  DayNotificationInfo,
  DaySocial,
  Env,
  GoogleUserInfo,
  LikeUser,
  ManagedUser,
  UserInfo,
  ViewUser,
} from './types.ts';

interface UserRow {
  id: number;
  email: string;
  username?: string | null;
  password_hash?: string | null;
  google_sub?: string | null;
  google_email?: string | null;
  name: string;
  picture: string | null;
  is_allowed: number;
  is_admin: number;
  access_requested_at: string | null;
  notify_new_posts: number;
  notify_comment_replies: number;
  notify_all_comments: number;
  notify_access_requests?: number;
  created_at: string;
  last_login_at: string | null;
}

interface LikeJoinRow {
  id: number;
  name: string;
  email: string;
  picture: string | null;
}

interface CommentJoinRow {
  id: number;
  day_id: string;
  user_id: number;
  user_name: string;
  user_email: string;
  user_picture: string | null;
  body: string;
  reply_to_id: number | null;
  reply_to_body: string | null;
  reply_to_user_name: string | null;
  reply_to_user_email: string | null;
  created_at: string;
  updated_at: string | null;
}

interface ViewJoinRow {
  id: number;
  name: string;
  email: string;
  picture: string | null;
  is_admin: number;
  first_seen_at: string;
  last_seen_at: string;
}

let userColumnsReady = false;
let replyColumnReady = false;
let notificationsTableReady = false;
let pushTableReady = false;
let passwordResetTableReady = false;

async function ensureUserColumns(db: D1Database): Promise<void> {
  if (userColumnsReady) return;
  const info = await db.prepare('PRAGMA table_info(users)').all<{ name: string }>();
  const cols = new Set((info.results || []).map((c) => c.name));
  if (!cols.has('is_admin')) {
    await db.prepare('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0').run();
  }
  if (!cols.has('access_requested_at')) {
    await db.prepare('ALTER TABLE users ADD COLUMN access_requested_at TEXT').run();
  }
  if (!cols.has('notify_new_posts')) {
    await db.prepare('ALTER TABLE users ADD COLUMN notify_new_posts INTEGER NOT NULL DEFAULT 0').run();
  }
  if (!cols.has('notify_comment_replies')) {
    await db
      .prepare('ALTER TABLE users ADD COLUMN notify_comment_replies INTEGER NOT NULL DEFAULT 0')
      .run();
  }
  if (!cols.has('notify_all_comments')) {
    await db
      .prepare('ALTER TABLE users ADD COLUMN notify_all_comments INTEGER NOT NULL DEFAULT 0')
      .run();
  }
  if (!cols.has('notify_access_requests')) {
    await db
      .prepare('ALTER TABLE users ADD COLUMN notify_access_requests INTEGER NOT NULL DEFAULT 1')
      .run();
  }
  if (!cols.has('username')) {
    await db.prepare('ALTER TABLE users ADD COLUMN username TEXT').run();
  }
  if (!cols.has('password_hash')) {
    await db.prepare('ALTER TABLE users ADD COLUMN password_hash TEXT').run();
  }
  if (!cols.has('google_sub')) {
    await db.prepare('ALTER TABLE users ADD COLUMN google_sub TEXT').run();
  }
  if (!cols.has('google_email')) {
    await db.prepare('ALTER TABLE users ADD COLUMN google_email TEXT').run();
  }
  await db
    .prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username) WHERE username IS NOT NULL'
    )
    .run();
  await db
    .prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL'
    )
    .run();
  userColumnsReady = true;
}

async function ensurePasswordResetTable(db: D1Database): Promise<void> {
  if (passwordResetTableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    )
    .run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens(user_id)'
    )
    .run();
  passwordResetTableReady = true;
}

async function ensureNotificationsTable(db: D1Database): Promise<void> {
  if (notificationsTableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS day_notifications (
        day_id TEXT PRIMARY KEY,
        published_at TEXT NOT NULL,
        published_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        fb_post_id TEXT,
        emails_sent INTEGER NOT NULL DEFAULT 0
      )`
    )
    .run();
  notificationsTableReady = true;
}

async function ensureReplyColumn(db: D1Database): Promise<void> {
  if (replyColumnReady) return;
  const info = await db.prepare('PRAGMA table_info(day_comments)').all<{ name: string }>();
  const hasCol = (info.results || []).some((c) => c.name === 'reply_to_id');
  if (!hasCol) {
    await db
      .prepare(
        'ALTER TABLE day_comments ADD COLUMN reply_to_id INTEGER REFERENCES day_comments(id) ON DELETE SET NULL'
      )
      .run();
  }
  replyColumnReady = true;
}

export const MAX_COMMENT_LENGTH = 2000;

export function getAdminEmailSet(env: Pick<Env, 'ADMIN_EMAILS'>): Set<string> {
  const set = new Set<string>();
  for (const raw of (env.ADMIN_EMAILS || '').split(',')) {
    const email = raw.trim().toLowerCase();
    if (email && email.includes('@')) set.add(email);
  }
  return set;
}

export function isAdminEmail(email: string, env: Pick<Env, 'ADMIN_EMAILS'>): boolean {
  return getAdminEmailSet(env).has(email.trim().toLowerCase());
}

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }
  return email;
}

export function validateCommentBody(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COMMENT_LENGTH) {
    return null;
  }
  return trimmed;
}

function displayName(name: string, email: string): string {
  return name.trim() || email;
}

function toAuthUser(row: UserRow, superAdmins: Set<string>, fallback?: UserInfo): AuthUser {
  const email = row.email.toLowerCase();
  const isSuperAdmin = superAdmins.has(email);
  const hasPassword = Boolean(row.password_hash);
  const hasGoogle = Boolean(row.google_sub) || !hasPassword;
  const googleEmail = row.google_email || (!hasPassword ? email : null);
  return {
    id: row.id,
    email,
    username: row.username ?? null,
    name: displayName(row.name || fallback?.name || '', email),
    picture: row.picture ?? fallback?.picture,
    hasPassword,
    hasGoogle,
    googleEmail,
    isAdmin: isSuperAdmin || row.is_admin === 1,
    isSuperAdmin,
    notifyNewPosts: row.notify_new_posts === 1,
    notifyCommentReplies: row.notify_comment_replies === 1,
    notifyAllComments: row.notify_all_comments === 1,
    notifyAccessRequests: row.notify_access_requests !== 0,
  };
}

function toManagedUser(row: UserRow, superAdmins: Set<string>): ManagedUser {
  const email = row.email.toLowerCase();
  const isSuperAdmin = superAdmins.has(email);
  const isAdmin = isSuperAdmin || row.is_admin === 1;
  return {
    id: row.id,
    email,
    username: row.username ?? null,
    name: row.name,
    picture: row.picture,
    isAllowed: isSuperAdmin ? true : row.is_allowed === 1,
    isAdmin,
    isSuperAdmin,
    accessRequestedAt: row.access_requested_at ?? null,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

export async function ensureUserOnLogin(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  googleUser: UserInfo & { googleSub?: string }
): Promise<AuthUser | null> {
  await ensureUserColumns(db);
  const email = googleUser.email.trim().toLowerCase();
  const googleSub = googleUser.googleSub?.trim() || null;
  const superAdminByGoogleEmail = isAdminEmail(email, env);
  const now = new Date().toISOString();

  let existing: UserRow | null = null;
  if (googleSub) {
    existing = await db
      .prepare('SELECT * FROM users WHERE google_sub = ?')
      .bind(googleSub)
      .first<UserRow>();
  }
  if (!existing) {
    existing = await db
      .prepare('SELECT * FROM users WHERE email = ?')
      .bind(email)
      .first<UserRow>();
  }

  if (!existing) {
    if (!superAdminByGoogleEmail) {
      return null;
    }
    const inserted = await db
      .prepare(
        `INSERT INTO users (email, google_sub, google_email, name, picture, is_allowed, is_admin, access_requested_at, notify_new_posts, notify_comment_replies, notify_all_comments, notify_access_requests, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, NULL, 1, 1, 1, 1, ?, ?)
         RETURNING *`
      )
      .bind(email, googleSub, email, googleUser.name, googleUser.picture ?? null, now, now)
      .first<UserRow>();
    if (!inserted) {
      throw new Error('Nem sikerült létrehozni az admin felhasználót.');
    }
    return toAuthUser(inserted, getAdminEmailSet(env));
  }

  const superAdmin = superAdminByGoogleEmail || isAdminEmail(existing.email, env);
  if (!superAdmin && existing.is_allowed !== 1) {
    return null;
  }

  const nextName = existing.name?.trim() ? existing.name : googleUser.name;
  const nextPicture = existing.picture ?? googleUser.picture ?? null;
  const nextGoogleSub = googleSub || existing.google_sub || null;
  const nextGoogleEmail = email;

  const updated = await db
    .prepare(
      `UPDATE users
       SET name = ?, picture = ?, google_sub = ?, google_email = ?, is_allowed = ?, is_admin = ?, access_requested_at = NULL, last_login_at = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(
      nextName,
      nextPicture,
      nextGoogleSub,
      nextGoogleEmail,
      superAdmin ? 1 : existing.is_allowed,
      superAdmin ? 1 : existing.is_admin,
      now,
      existing.id
    )
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env), googleUser);
}

export async function hasPendingAccessRequest(
  db: D1Database,
  rawEmail: string
): Promise<boolean> {
  await ensureUserColumns(db);
  const email = rawEmail.trim().toLowerCase();
  const row = await db
    .prepare(
      'SELECT 1 AS found FROM users WHERE email = ? AND is_allowed = 0 AND access_requested_at IS NOT NULL'
    )
    .bind(email)
    .first<{ found: number }>();
  return Boolean(row);
}

export async function createAccessRequest(
  db: D1Database,
  info: UserInfo & { googleSub?: string }
): Promise<boolean> {
  await ensureUserColumns(db);
  const email = info.email.trim().toLowerCase();
  const googleSub = info.googleSub?.trim() || null;
  const now = new Date().toISOString();

  const existing = await db
    .prepare('SELECT id, is_allowed, access_requested_at FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: number; is_allowed: number; access_requested_at: string | null }>();

  if (existing) {
    if (existing.is_allowed === 1) return false;
    const wasAlreadyPending = Boolean(existing.access_requested_at);
    await db
      .prepare(
        'UPDATE users SET name = ?, picture = ?, google_sub = COALESCE(?, google_sub), google_email = COALESCE(?, google_email), access_requested_at = ? WHERE id = ?'
      )
      .bind(info.name, info.picture ?? null, googleSub, email, now, existing.id)
      .run();
    return !wasAlreadyPending;
  }

  await db
    .prepare(
      `INSERT INTO users (email, google_sub, google_email, name, picture, is_allowed, is_admin, access_requested_at, notify_new_posts, notify_comment_replies, notify_all_comments, notify_access_requests, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, 1, 1, 1, 1, ?, NULL)`
    )
    .bind(email, googleSub, email, info.name, info.picture ?? null, now, now)
    .run();
  return true;
}

export async function countPendingRequests(db: D1Database): Promise<number> {
  await ensureUserColumns(db);
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM users WHERE is_allowed = 0 AND access_requested_at IS NOT NULL'
    )
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function getAuthorizedUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  claims: UserInfo & { userId?: number }
): Promise<AuthUser | null> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);

  let row: UserRow | null = null;
  if (typeof claims.userId === 'number' && Number.isInteger(claims.userId) && claims.userId > 0) {
    row = await db.prepare('SELECT * FROM users WHERE id = ?').bind(claims.userId).first<UserRow>();
  }
  if (!row) {
    const email = claims.email.trim().toLowerCase();
    row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  }

  if (!row) {
    const superAdmin = superAdmins.has(claims.email.trim().toLowerCase());
    if (!superAdmin) return null;
    return ensureUserOnLogin(db, env, claims);
  }

  const superAdmin = superAdmins.has(row.email.toLowerCase());
  if (!superAdmin && row.is_allowed !== 1) {
    return null;
  }

  return toAuthUser(row, superAdmins, claims);
}

export async function listManagedUsers(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>
): Promise<ManagedUser[]> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);
  const res = await db
    .prepare('SELECT * FROM users ORDER BY created_at DESC, id DESC')
    .all<UserRow>();
  return (res.results || []).map((row) => toManagedUser(row, superAdmins));
}

export async function addManagedUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  rawEmail: string
): Promise<ManagedUser> {
  await ensureUserColumns(db);
  const email = normalizeEmail(rawEmail);
  if (!email) {
    throw new Error('Érvénytelen e-mail cím.');
  }
  const superAdmins = getAdminEmailSet(env);
  const now = new Date().toISOString();

  const existing = await db
    .prepare('SELECT * FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>();

  if (existing) {
    const updated = await db
      .prepare('UPDATE users SET is_allowed = 1, access_requested_at = NULL WHERE id = ? RETURNING *')
      .bind(existing.id)
      .first<UserRow>();
    return toManagedUser(updated || existing, superAdmins);
  }

  const inserted = await db
    .prepare(
      `INSERT INTO users (email, name, picture, is_allowed, is_admin, access_requested_at, notify_new_posts, notify_comment_replies, notify_all_comments, created_at, last_login_at)
       VALUES (?, '', NULL, 1, 0, NULL, 1, 1, 1, ?, NULL)
       RETURNING *`
    )
    .bind(email, now)
    .first<UserRow>();

  if (!inserted) {
    throw new Error('Nem sikerült hozzáadni a felhasználót.');
  }
  return toManagedUser(inserted, superAdmins);
}

export async function updateManagedUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  userId: number,
  patch: { isAllowed?: boolean; isAdmin?: boolean; dismissRequest?: boolean }
): Promise<ManagedUser | null> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!existing) return null;

  const superAdmins = getAdminEmailSet(env);
  const targetIsSuperAdmin = superAdmins.has(existing.email.toLowerCase());
  const targetIsAdmin = targetIsSuperAdmin || existing.is_admin === 1;

  if (typeof patch.isAdmin === 'boolean') {
    if (!actor.isSuperAdmin) {
      throw new Error('Csak a főadminisztrátor módosíthatja az admin jogosultságot.');
    }
    if (targetIsSuperAdmin && !patch.isAdmin) {
      throw new Error('Főadminisztrátor admin jogosultsága nem vonható vissza.');
    }
  }

  if (typeof patch.isAllowed === 'boolean') {
    if (targetIsSuperAdmin && !patch.isAllowed) {
      throw new Error('Főadminisztrátor nem tiltható le.');
    }
    if (targetIsAdmin && !actor.isSuperAdmin && !patch.isAllowed) {
      throw new Error('Csak a főadminisztrátor tilthat le adminisztrátort.');
    }
  }

  const nextAllowed =
    typeof patch.isAllowed === 'boolean' ? (patch.isAllowed ? 1 : 0) : existing.is_allowed;
  const nextAdmin =
    typeof patch.isAdmin === 'boolean' ? (patch.isAdmin ? 1 : 0) : existing.is_admin;
  const nextRequestedAt =
    patch.dismissRequest || patch.isAllowed === true ? null : existing.access_requested_at;

  const updated = await db
    .prepare(
      'UPDATE users SET is_allowed = ?, is_admin = ?, access_requested_at = ? WHERE id = ? RETURNING *'
    )
    .bind(nextAllowed, nextAdmin, nextRequestedAt, userId)
    .first<UserRow>();

  return toManagedUser(updated || existing, superAdmins);
}

export async function deleteSelfAccount(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser
): Promise<void> {
  await ensureUserColumns(db);
  await ensureReplyColumn(db);
  await ensureNotificationsTable(db);
  await ensurePushTable(db);
  await ensurePasswordResetTable(db);

  if (actor.isSuperAdmin || isAdminEmail(actor.email, env)) {
    throw new Error('Főadminisztrátor fiókja nem törölhető.');
  }

  await db.batch([
    db
      .prepare(
        'UPDATE day_comments SET reply_to_id = NULL WHERE reply_to_id IN (SELECT id FROM day_comments WHERE user_id = ?)'
      )
      .bind(actor.id),
    db.prepare('DELETE FROM day_comments WHERE user_id = ?').bind(actor.id),
    db.prepare('DELETE FROM day_likes WHERE user_id = ?').bind(actor.id),
    db.prepare('DELETE FROM day_views WHERE user_id = ?').bind(actor.id),
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(actor.id),
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').bind(actor.id),
    db
      .prepare('UPDATE day_notifications SET published_by = NULL WHERE published_by = ?')
      .bind(actor.id),
    db.prepare('DELETE FROM users WHERE id = ?').bind(actor.id),
  ]);
}

export async function deleteManagedUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  userId: number
): Promise<boolean> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!existing) return false;

  const targetIsSuperAdmin = isAdminEmail(existing.email, env);
  if (targetIsSuperAdmin) {
    throw new Error('Főadminisztrátor nem törölhető.');
  }
  if (existing.is_admin === 1 && !actor.isSuperAdmin) {
    throw new Error('Csak a főadminisztrátor törölhet adminisztrátort.');
  }

  await db.prepare('DELETE FROM users WHERE id = ?').bind(userId).run();
  return true;
}

export async function recordDayView(
  db: D1Database,
  dayId: string,
  user: AuthUser
): Promise<void> {
  if (user.isAdmin) return;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO day_views (day_id, user_id, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(day_id, user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`
    )
    .bind(dayId, user.id, now, now)
    .run();
}

export async function getDayLikes(
  db: D1Database,
  dayId: string,
  currentUserId: number
): Promise<DayLikesState> {
  const res = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.picture
       FROM day_likes l
       JOIN users u ON u.id = l.user_id
       WHERE l.day_id = ?
       ORDER BY l.created_at ASC`
    )
    .bind(dayId)
    .all<LikeJoinRow>();

  const users: LikeUser[] = (res.results || []).map((r) => ({
    id: r.id,
    name: displayName(r.name, r.email),
    picture: r.picture,
  }));

  return {
    count: users.length,
    likedByMe: users.some((u) => u.id === currentUserId),
    users,
  };
}

export async function toggleDayLike(
  db: D1Database,
  dayId: string,
  userId: number
): Promise<DayLikesState> {
  const existing = await db
    .prepare('SELECT 1 AS found FROM day_likes WHERE day_id = ? AND user_id = ?')
    .bind(dayId, userId)
    .first<{ found: number }>();

  if (existing) {
    await db
      .prepare('DELETE FROM day_likes WHERE day_id = ? AND user_id = ?')
      .bind(dayId, userId)
      .run();
  } else {
    const now = new Date().toISOString();
    await db
      .prepare('INSERT INTO day_likes (day_id, user_id, created_at) VALUES (?, ?, ?)')
      .bind(dayId, userId, now)
      .run();
  }

  return getDayLikes(db, dayId, userId);
}

function toCommentItem(row: CommentJoinRow, currentUser: AuthUser): CommentItem {
  const replyTo =
    row.reply_to_id !== null && row.reply_to_body !== null
      ? {
          id: row.reply_to_id,
          userName: displayName(row.reply_to_user_name || '', row.reply_to_user_email || ''),
          body: row.reply_to_body,
        }
      : null;

  return {
    id: row.id,
    dayId: row.day_id,
    userId: row.user_id,
    userName: displayName(row.user_name, row.user_email),
    userPicture: row.user_picture,
    body: row.body,
    replyTo,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canEdit: row.user_id === currentUser.id,
    canDelete: row.user_id === currentUser.id || currentUser.isAdmin,
  };
}

const COMMENT_SELECT_SQL = `
  SELECT c.id, c.day_id, c.user_id, c.body, c.reply_to_id, c.created_at, c.updated_at,
         u.name AS user_name, u.email AS user_email, u.picture AS user_picture,
         p.body AS reply_to_body, pu.name AS reply_to_user_name, pu.email AS reply_to_user_email
  FROM day_comments c
  JOIN users u ON u.id = c.user_id
  LEFT JOIN day_comments p ON p.id = c.reply_to_id
  LEFT JOIN users pu ON pu.id = p.user_id
`;

export async function getDayComments(
  db: D1Database,
  dayId: string,
  currentUser: AuthUser
): Promise<CommentItem[]> {
  await ensureReplyColumn(db);
  const res = await db
    .prepare(`${COMMENT_SELECT_SQL} WHERE c.day_id = ? ORDER BY c.created_at ASC, c.id ASC`)
    .bind(dayId)
    .all<CommentJoinRow>();

  return (res.results || []).map((row) => toCommentItem(row, currentUser));
}

export async function createDayComment(
  db: D1Database,
  dayId: string,
  currentUser: AuthUser,
  rawBody: string,
  replyToId?: number | null
): Promise<CommentItem> {
  await ensureReplyColumn(db);
  const body = validateCommentBody(rawBody);
  if (!body) {
    throw new Error(`A hozzászólás 1 és ${MAX_COMMENT_LENGTH} karakter között lehet.`);
  }

  let validReplyToId: number | null = null;
  if (typeof replyToId === 'number' && Number.isInteger(replyToId) && replyToId > 0) {
    const parent = await db
      .prepare('SELECT id FROM day_comments WHERE id = ? AND day_id = ?')
      .bind(replyToId, dayId)
      .first<{ id: number }>();
    if (!parent) {
      throw new Error('A megválaszolt hozzászólás nem található.');
    }
    validReplyToId = parent.id;
  }

  const now = new Date().toISOString();
  const inserted = await db
    .prepare(
      `INSERT INTO day_comments (day_id, user_id, body, reply_to_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL)
       RETURNING id`
    )
    .bind(dayId, currentUser.id, body, validReplyToId, now)
    .first<{ id: number }>();

  if (!inserted) {
    throw new Error('Nem sikerült menteni a hozzászólást.');
  }

  const row = await db
    .prepare(`${COMMENT_SELECT_SQL} WHERE c.id = ?`)
    .bind(inserted.id)
    .first<CommentJoinRow>();

  if (!row) {
    throw new Error('Nem sikerült betölteni a mentett hozzászólást.');
  }

  return toCommentItem(row, currentUser);
}

export async function updateDayComment(
  db: D1Database,
  dayId: string,
  commentId: number,
  currentUser: AuthUser,
  rawBody: string
): Promise<CommentItem | null> {
  await ensureReplyColumn(db);
  const body = validateCommentBody(rawBody);
  if (!body) {
    throw new Error(`A hozzászólás 1 és ${MAX_COMMENT_LENGTH} karakter között lehet.`);
  }

  const existing = await db
    .prepare('SELECT id, user_id FROM day_comments WHERE id = ? AND day_id = ?')
    .bind(commentId, dayId)
    .first<{ id: number; user_id: number }>();

  if (!existing) return null;
  if (existing.user_id !== currentUser.id) {
    throw new Error('Csak a saját hozzászólásodat szerkesztheted.');
  }

  const now = new Date().toISOString();
  await db
    .prepare('UPDATE day_comments SET body = ?, updated_at = ? WHERE id = ?')
    .bind(body, now, commentId)
    .run();

  const row = await db
    .prepare(`${COMMENT_SELECT_SQL} WHERE c.id = ?`)
    .bind(commentId)
    .first<CommentJoinRow>();

  return row ? toCommentItem(row, currentUser) : null;
}

export async function deleteDayComment(
  db: D1Database,
  dayId: string,
  commentId: number,
  currentUser: AuthUser
): Promise<'deleted' | 'not_found' | 'forbidden'> {
  const existing = await db
    .prepare('SELECT id, user_id FROM day_comments WHERE id = ? AND day_id = ?')
    .bind(commentId, dayId)
    .first<{ id: number; user_id: number }>();

  if (!existing) return 'not_found';
  if (existing.user_id !== currentUser.id && !currentUser.isAdmin) {
    return 'forbidden';
  }

  await db.prepare('DELETE FROM day_comments WHERE id = ?').bind(commentId).run();
  return 'deleted';
}

export async function getDayViews(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  dayId: string
): Promise<ViewUser[]> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);
  const res = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.picture, u.is_admin, v.first_seen_at, v.last_seen_at
       FROM day_views v
       JOIN users u ON u.id = v.user_id
       WHERE v.day_id = ?
       ORDER BY v.last_seen_at DESC`
    )
    .bind(dayId)
    .all<ViewJoinRow>();

  return (res.results || [])
    .filter((r) => !superAdmins.has(r.email.toLowerCase()) && r.is_admin !== 1)
    .map((r) => ({
      id: r.id,
      name: displayName(r.name, r.email),
      email: r.email,
      picture: r.picture,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
    }));
}

export async function getUserSeenDayIds(db: D1Database, userId: number): Promise<Set<string>> {
  const res = await db
    .prepare('SELECT day_id FROM day_views WHERE user_id = ?')
    .bind(userId)
    .all<{ day_id: string }>();
  return new Set((res.results || []).map((r) => r.day_id));
}

export async function getUserComments(
  db: D1Database,
  userId: number
): Promise<
  Array<{
    id: number;
    dayId: string;
    body: string;
    replyTo: { id: number; userName: string; body: string } | null;
    createdAt: string;
    updatedAt: string | null;
  }>
> {
  await ensureReplyColumn(db);
  const res = await db
    .prepare(`${COMMENT_SELECT_SQL} WHERE c.user_id = ? ORDER BY c.created_at DESC, c.id DESC`)
    .bind(userId)
    .all<CommentJoinRow>();

  return (res.results || []).map((row) => ({
    id: row.id,
    dayId: row.day_id,
    body: row.body,
    replyTo:
      row.reply_to_id !== null && row.reply_to_body !== null
        ? {
            id: row.reply_to_id,
            userName: displayName(row.reply_to_user_name || '', row.reply_to_user_email || ''),
            body: row.reply_to_body,
          }
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function updateUserNotificationPrefs(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  prefs: {
    notifyNewPosts?: boolean;
    notifyCommentReplies?: boolean;
    notifyAllComments?: boolean;
    notifyAccessRequests?: boolean;
  }
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(actor.id)
    .first<UserRow>();
  if (!existing) {
    throw new Error('A felhasználó nem található.');
  }

  const nextNewPosts =
    typeof prefs.notifyNewPosts === 'boolean'
      ? prefs.notifyNewPosts
        ? 1
        : 0
      : existing.notify_new_posts;
  const nextReplies =
    typeof prefs.notifyCommentReplies === 'boolean'
      ? prefs.notifyCommentReplies
        ? 1
        : 0
      : existing.notify_comment_replies;
  const nextAllComments =
    actor.isAdmin && typeof prefs.notifyAllComments === 'boolean'
      ? prefs.notifyAllComments
        ? 1
        : 0
      : existing.notify_all_comments;
  const existingAccessReq = existing.notify_access_requests === 0 ? 0 : 1;
  const nextAccessRequests =
    actor.isAdmin && typeof prefs.notifyAccessRequests === 'boolean'
      ? prefs.notifyAccessRequests
        ? 1
        : 0
      : existingAccessReq;

  const updated = await db
    .prepare(
      `UPDATE users
       SET notify_new_posts = ?, notify_comment_replies = ?, notify_all_comments = ?, notify_access_requests = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(nextNewPosts, nextReplies, nextAllComments, nextAccessRequests, actor.id)
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env));
}

export async function getDayNotification(
  db: D1Database,
  dayId: string
): Promise<DayNotificationInfo | null> {
  await ensureNotificationsTable(db);
  const row = await db
    .prepare('SELECT published_at, fb_post_id, emails_sent FROM day_notifications WHERE day_id = ?')
    .bind(dayId)
    .first<{ published_at: string; fb_post_id: string | null; emails_sent: number }>();
  if (!row) return null;
  return {
    publishedAt: row.published_at,
    fbPostId: row.fb_post_id,
    emailsSent: Number(row.emails_sent || 0),
  };
}

export async function recordDayNotification(
  db: D1Database,
  dayId: string,
  publishedBy: number | null,
  fbPostId: string | null,
  emailsSent: number
): Promise<DayNotificationInfo> {
  await ensureNotificationsTable(db);
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO day_notifications (day_id, published_at, published_by, fb_post_id, emails_sent)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(day_id) DO UPDATE SET
         published_at = excluded.published_at,
         published_by = excluded.published_by,
         fb_post_id = COALESCE(excluded.fb_post_id, day_notifications.fb_post_id),
         emails_sent = excluded.emails_sent`
    )
    .bind(dayId, now, publishedBy, fbPostId, emailsSent)
    .run();
  return { publishedAt: now, fbPostId, emailsSent };
}

export async function getNewPostSubscriberEmails(db: D1Database): Promise<string[]> {
  await ensureUserColumns(db);
  const res = await db
    .prepare('SELECT email FROM users WHERE is_allowed = 1 AND notify_new_posts = 1')
    .all<{ email: string }>();
  return (res.results || [])
    .map((r) => r.email.trim().toLowerCase())
    .filter((e) => Boolean(e));
}

export async function getCommentReplyRecipient(
  db: D1Database,
  parentCommentId: number,
  excludeUserId: number
): Promise<{ email: string; body: string } | null> {
  await ensureUserColumns(db);
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.is_allowed, u.notify_comment_replies, c.body
       FROM day_comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.id = ?`
    )
    .bind(parentCommentId)
    .first<{
      id: number;
      email: string;
      is_allowed: number;
      notify_comment_replies: number;
      body: string;
    }>();

  if (!row) return null;
  if (row.id === excludeUserId) return null;
  if (row.is_allowed !== 1 || row.notify_comment_replies !== 1) return null;
  const email = row.email.trim().toLowerCase();
  if (!email) return null;
  return { email, body: row.body };
}

export async function getAdminCommentSubscriberEmails(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  excludeUserId: number
): Promise<string[]> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);
  const res = await db
    .prepare('SELECT id, email, is_allowed, is_admin, notify_all_comments FROM users WHERE notify_all_comments = 1')
    .all<{
      id: number;
      email: string;
      is_allowed: number;
      is_admin: number;
      notify_all_comments: number;
    }>();

  return (res.results || [])
    .filter((r) => {
      if (r.id === excludeUserId) return false;
      const email = r.email.trim().toLowerCase();
      if (!email) return false;
      const isSuper = superAdmins.has(email);
      const isAdmin = isSuper || (r.is_admin === 1 && r.is_allowed === 1);
      return isAdmin;
    })
    .map((r) => r.email.trim().toLowerCase());
}

export async function getAllAdminEmails(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>
): Promise<string[]> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);
  const emails = new Set<string>(superAdmins);
  const res = await db
    .prepare('SELECT email, is_allowed, is_admin, notify_access_requests FROM users')
    .all<{
      email: string;
      is_allowed: number;
      is_admin: number;
      notify_access_requests: number;
    }>();
  for (const row of res.results || []) {
    const email = row.email.trim().toLowerCase();
    if (!email) continue;
    const isSuper = superAdmins.has(email);
    const isAdmin = isSuper || (row.is_admin === 1 && row.is_allowed === 1);
    if (!isAdmin) continue;
    if (row.notify_access_requests === 0) {
      emails.delete(email);
    } else {
      emails.add(email);
    }
  }
  return Array.from(emails);
}

export async function getDaySocial(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  dayId: string,
  currentUser: AuthUser
): Promise<DaySocial> {
  await recordDayView(db, dayId, currentUser);
  const [likes, comments, views, notification] = await Promise.all([
    getDayLikes(db, dayId, currentUser.id),
    getDayComments(db, dayId, currentUser),
    currentUser.isAdmin ? getDayViews(db, env, dayId) : Promise.resolve(null),
    currentUser.isAdmin ? getDayNotification(db, dayId) : Promise.resolve(undefined),
  ]);
  return { likes, comments, views, ...(currentUser.isAdmin ? { notification } : {}) };
}

async function ensurePushTable(db: D1Database): Promise<void> {
  if (pushTableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    )
    .run();
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id)'
    )
    .run();
  pushTableReady = true;
}

export interface StoredPushSubscription {
  id: number;
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function upsertPushSubscription(
  db: D1Database,
  userId: number,
  endpoint: string,
  p256dh: string,
  auth: string,
  userAgent: string | null
): Promise<void> {
  await ensurePushTable(db);
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         updated_at = excluded.updated_at`
    )
    .bind(userId, endpoint, p256dh, auth, userAgent, now, now)
    .run();
}

export async function deletePushSubscription(
  db: D1Database,
  userId: number,
  endpoint: string
): Promise<void> {
  await ensurePushTable(db);
  await db
    .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .bind(userId, endpoint)
    .run();
}

export async function deletePushSubscriptionsByEndpoints(
  db: D1Database,
  endpoints: string[]
): Promise<void> {
  if (endpoints.length === 0) return;
  await ensurePushTable(db);
  for (const endpoint of endpoints) {
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  }
}

export async function getUserPushSubscriptions(
  db: D1Database,
  userId: number
): Promise<StoredPushSubscription[]> {
  await ensurePushTable(db);
  const res = await db
    .prepare(
      'SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC'
    )
    .bind(userId)
    .all<{ id: number; user_id: number; endpoint: string; p256dh: string; auth: string }>();
  return (res.results || []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
  }));
}

export async function getAllAllowedPushSubscriptions(
  db: D1Database
): Promise<StoredPushSubscription[]> {
  await ensurePushTable(db);
  await ensureUserColumns(db);
  const res = await db
    .prepare(
      `SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth
       FROM push_subscriptions p
       JOIN users u ON u.id = p.user_id
       WHERE u.is_allowed = 1`
    )
    .all<{ id: number; user_id: number; endpoint: string; p256dh: string; auth: string }>();
  return (res.results || []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
  }));
}

// --- Password auth, profile editing, Google linking, and password reset ---

export class AuthActionError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function registerWithPassword(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  input: {
    email: string;
    username: string;
    name: string;
    password: string;
    picture?: string | null;
  }
): Promise<{
  email: string;
  name: string;
  username: string;
  isNewPendingRequest: boolean;
  approvedUser: AuthUser | null;
}> {
  await ensureUserColumns(db);

  const email = normalizeEmail(input.email || '');
  if (!email) {
    throw new AuthActionError('Érvénytelen e-mail cím.', 400);
  }
  const username = normalizeUsername(input.username || '');
  if (!username) {
    throw new AuthActionError(
      'A felhasználónév 3–30 karakter lehet, és csak kisbetűket, számokat, pontot, aláhúzást vagy kötőjelet tartalmazhat.',
      400
    );
  }
  const name = (input.name || '').trim();
  if (!name || name.length > 100) {
    throw new AuthActionError('A megjelenített név 1 és 100 karakter között lehet.', 400);
  }
  const pwErr = validatePassword(input.password || '');
  if (pwErr) {
    throw new AuthActionError(pwErr, 400);
  }
  const picCheck = validateProfilePicture(input.picture);
  if (!picCheck.valid) {
    throw new AuthActionError(picCheck.error || 'Érvénytelen profilkép.', 400);
  }

  const existingByEmail = await db
    .prepare('SELECT * FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>();
  const existingByUsername = await db
    .prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id: number }>();

  if (existingByUsername && (!existingByEmail || existingByUsername.id !== existingByEmail.id)) {
    throw new AuthActionError('Ez a felhasználónév már foglalt.', 409);
  }

  const passwordHash = await hashPassword(input.password);
  const now = new Date().toISOString();
  const superAdmin = isAdminEmail(email, env);
  const superAdmins = getAdminEmailSet(env);

  if (existingByEmail) {
    if (existingByEmail.is_allowed === 1) {
      throw new AuthActionError(
        'Ezzel az e-mail címmel már létezik jóváhagyott fiók. Jelentkezz be vagy kérj új jelszót!',
        409
      );
    }
    if (existingByEmail.password_hash) {
      throw new AuthActionError(
        'Ezzel az e-mail címmel már folyamatban van egy regisztrációs kérelem. Az admin jóváhagyása után be tudsz lépni.',
        409
      );
    }
    const wasAlreadyPending = Boolean(existingByEmail.access_requested_at);
    const updated = await db
      .prepare(
        `UPDATE users
         SET username = ?, name = ?, picture = COALESCE(?, picture), password_hash = ?, access_requested_at = ?
         WHERE id = ?
         RETURNING *`
      )
      .bind(username, name, picCheck.value, passwordHash, now, existingByEmail.id)
      .first<UserRow>();
    return {
      email,
      name,
      username,
      isNewPendingRequest: !wasAlreadyPending,
      approvedUser: superAdmin && updated ? toAuthUser(updated, superAdmins) : null,
    };
  }

  const inserted = await db
    .prepare(
      `INSERT INTO users (email, username, password_hash, name, picture, is_allowed, is_admin, access_requested_at, notify_new_posts, notify_comment_replies, notify_all_comments, notify_access_requests, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 1, ?, ?)
       RETURNING *`
    )
    .bind(
      email,
      username,
      passwordHash,
      name,
      picCheck.value,
      superAdmin ? 1 : 0,
      superAdmin ? 1 : 0,
      superAdmin ? null : now,
      now,
      superAdmin ? now : null
    )
    .first<UserRow>();

  if (!inserted) {
    throw new AuthActionError('Nem sikerült létrehozni a regisztrációt.', 500);
  }

  return {
    email,
    name,
    username,
    isNewPendingRequest: !superAdmin,
    approvedUser: superAdmin ? toAuthUser(inserted, superAdmins) : null,
  };
}

export async function loginWithPassword(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  rawIdentifier: string,
  password: string
): Promise<
  | { ok: true; user: AuthUser }
  | { ok: false; reason: 'invalid_credentials' | 'pending_approval' | 'not_allowed' }
> {
  await ensureUserColumns(db);
  const identifier = rawIdentifier.trim().toLowerCase();
  if (!identifier || !password) {
    return { ok: false, reason: 'invalid_credentials' };
  }

  const row = await db
    .prepare('SELECT * FROM users WHERE email = ? OR username = ?')
    .bind(identifier, identifier)
    .first<UserRow>();

  if (!row || !row.password_hash) {
    return { ok: false, reason: 'invalid_credentials' };
  }

  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) {
    return { ok: false, reason: 'invalid_credentials' };
  }

  const superAdmins = getAdminEmailSet(env);
  const isSuper = superAdmins.has(row.email.toLowerCase());
  if (!isSuper && row.is_allowed !== 1) {
    return {
      ok: false,
      reason: row.access_requested_at ? 'pending_approval' : 'not_allowed',
    };
  }

  const now = new Date().toISOString();
  const updated = await db
    .prepare('UPDATE users SET last_login_at = ? WHERE id = ? RETURNING *')
    .bind(now, row.id)
    .first<UserRow>();

  return { ok: true, user: toAuthUser(updated || row, superAdmins) };
}

export async function verifyUserPasswordById(
  db: D1Database,
  userId: number,
  password: string
): Promise<boolean> {
  await ensureUserColumns(db);
  const row = await db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(userId)
    .first<{ password_hash: string | null }>();
  if (!row?.password_hash) return false;
  return verifyPassword(password, row.password_hash);
}

export async function verifyUserGoogleIdentity(
  db: D1Database,
  userId: number,
  googleUser: GoogleUserInfo
): Promise<boolean> {
  await ensureUserColumns(db);
  const row = await db
    .prepare('SELECT email, google_sub, google_email FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string; google_sub: string | null; google_email: string | null }>();
  if (!row) return false;
  if (row.google_sub) {
    return row.google_sub === googleUser.googleSub;
  }
  const verifiedEmail = googleUser.email.trim().toLowerCase();
  return (
    (row.google_email && row.google_email.trim().toLowerCase() === verifiedEmail) ||
    row.email.trim().toLowerCase() === verifiedEmail
  );
}

export async function updateUserProfile(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  patch: {
    name?: string;
    email?: string;
    username?: string | null;
    picture?: string | null;
  }
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(actor.id)
    .first<UserRow>();
  if (!existing) {
    throw new AuthActionError('A felhasználó nem található.', 404);
  }

  let nextName = existing.name;
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed || trimmed.length > 100) {
      throw new AuthActionError('A megjelenített név 1 és 100 karakter között lehet.', 400);
    }
    nextName = trimmed;
  }

  let nextEmail = existing.email.toLowerCase();
  if (patch.email !== undefined) {
    const normalized = normalizeEmail(patch.email);
    if (!normalized) {
      throw new AuthActionError('Érvénytelen e-mail cím.', 400);
    }
    if (normalized !== nextEmail) {
      if (actor.isSuperAdmin) {
        throw new AuthActionError('Főadminisztrátor e-mail címe nem módosítható.', 403);
      }
      const conflict = await db
        .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
        .bind(normalized, actor.id)
        .first<{ id: number }>();
      if (conflict) {
        throw new AuthActionError('Ez az e-mail cím már foglalt.', 409);
      }
      nextEmail = normalized;
    }
  }

  let nextUsername = existing.username ?? null;
  if (patch.username !== undefined) {
    if (patch.username === null || patch.username.trim() === '') {
      nextUsername = null;
    } else {
      const normalized = normalizeUsername(patch.username);
      if (!normalized) {
        throw new AuthActionError(
          'A felhasználónév 3–30 karakter lehet, és csak kisbetűket, számokat, pontot, aláhúzást vagy kötőjelet tartalmazhat.',
          400
        );
      }
      const conflict = await db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .bind(normalized, actor.id)
        .first<{ id: number }>();
      if (conflict) {
        throw new AuthActionError('Ez a felhasználónév már foglalt.', 409);
      }
      nextUsername = normalized;
    }
  }

  let nextPicture = existing.picture;
  if (patch.picture !== undefined) {
    const picCheck = validateProfilePicture(patch.picture);
    if (!picCheck.valid) {
      throw new AuthActionError(picCheck.error || 'Érvénytelen profilkép.', 400);
    }
    nextPicture = picCheck.value;
  }

  const updated = await db
    .prepare(
      `UPDATE users
       SET name = ?, email = ?, username = ?, picture = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(nextName, nextEmail, nextUsername, nextPicture, actor.id)
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env));
}

export async function updateUserPassword(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  currentPassword: string | undefined,
  newPassword: string
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const pwErr = validatePassword(newPassword || '');
  if (pwErr) {
    throw new AuthActionError(pwErr, 400);
  }

  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(actor.id)
    .first<UserRow>();
  if (!existing) {
    throw new AuthActionError('A felhasználó nem található.', 404);
  }

  if (existing.password_hash) {
    if (!currentPassword) {
      throw new AuthActionError('Add meg a jelenlegi jelszavadat.', 400);
    }
    const valid = await verifyPassword(currentPassword, existing.password_hash);
    if (!valid) {
      throw new AuthActionError('A jelenlegi jelszó hibás.', 403);
    }
  }

  const nextHash = await hashPassword(newPassword);
  const updated = await db
    .prepare('UPDATE users SET password_hash = ? WHERE id = ? RETURNING *')
    .bind(nextHash, actor.id)
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env));
}

export async function linkGoogleAccount(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser,
  googleUser: GoogleUserInfo
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const conflict = await db
    .prepare('SELECT id FROM users WHERE google_sub = ? AND id != ?')
    .bind(googleUser.googleSub, actor.id)
    .first<{ id: number }>();
  if (conflict) {
    throw new AuthActionError('Ez a Google-fiók már egy másik felhasználóhoz van kapcsolva.', 409);
  }

  const updated = await db
    .prepare(
      `UPDATE users
       SET google_sub = ?, google_email = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(googleUser.googleSub, googleUser.email.trim().toLowerCase(), actor.id)
    .first<UserRow>();

  if (!updated) {
    throw new AuthActionError('A felhasználó nem található.', 404);
  }
  return toAuthUser(updated, getAdminEmailSet(env));
}

export async function unlinkGoogleAccount(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  actor: AuthUser
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(actor.id)
    .first<UserRow>();
  if (!existing) {
    throw new AuthActionError('A felhasználó nem található.', 404);
  }
  if (!existing.password_hash) {
    throw new AuthActionError(
      'Előbb állíts be egy jelszót, mielőtt leválasztod a Google-fiókot, hogy továbbra is be tudj lépni.',
      400
    );
  }

  const updated = await db
    .prepare('UPDATE users SET google_sub = NULL, google_email = NULL WHERE id = ? RETURNING *')
    .bind(actor.id)
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env));
}

export async function createPasswordResetToken(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  rawIdentifier: string
): Promise<{ email: string; name: string; token: string } | null> {
  await ensureUserColumns(db);
  await ensurePasswordResetTable(db);

  const identifier = rawIdentifier.trim().toLowerCase();
  if (!identifier) return null;

  const row = await db
    .prepare('SELECT * FROM users WHERE email = ? OR username = ?')
    .bind(identifier, identifier)
    .first<UserRow>();
  if (!row) return null;

  const isSuper = isAdminEmail(row.email, env);
  if (!isSuper && row.is_allowed !== 1) {
    return null;
  }

  const token = generateRandomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString();

  await db
    .prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL')
    .bind(row.id)
    .run();
  await db
    .prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, NULL, ?)`
    )
    .bind(row.id, tokenHash, expiresAt, now.toISOString())
    .run();

  return {
    email: row.email.toLowerCase(),
    name: displayName(row.name, row.email),
    token,
  };
}

export async function resetPasswordWithToken(
  db: D1Database,
  rawToken: string,
  newPassword: string
): Promise<void> {
  await ensureUserColumns(db);
  await ensurePasswordResetTable(db);

  const token = rawToken.trim();
  if (!token) {
    throw new AuthActionError('Hiányzó visszaállító kód.', 400);
  }
  const pwErr = validatePassword(newPassword || '');
  if (pwErr) {
    throw new AuthActionError(pwErr, 400);
  }

  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      'SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = ?'
    )
    .bind(tokenHash)
    .first<{ id: number; user_id: number; expires_at: string; used_at: string | null }>();

  if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new AuthActionError('A jelszó-visszaállító link érvénytelen vagy lejárt.', 400);
  }

  const nextHash = await hashPassword(newPassword);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(nextHash, row.user_id),
    db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').bind(now, row.id),
    db
      .prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL')
      .bind(row.user_id),
  ]);
}

let driveMetaCacheTablesReady = false;

async function ensureDriveMetaCacheTables(db: D1Database): Promise<void> {
  if (driveMetaCacheTablesReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS drive_trip_meta_cache (
        trip_id TEXT PRIMARY KEY,
        meta_file_id TEXT NOT NULL,
        meta_modified_time TEXT NOT NULL,
        title TEXT,
        date TEXT,
        passengers TEXT,
        cover_name TEXT,
        is_past_trip INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS drive_day_meta_cache (
        day_id TEXT PRIMARY KEY,
        txt_file_id TEXT NOT NULL,
        txt_modified_time TEXT NOT NULL,
        title TEXT,
        date TEXT,
        cover_name TEXT,
        updated_at TEXT NOT NULL
      )`
    )
    .run();
  driveMetaCacheTablesReady = true;
}

export interface CachedTripMetaRow {
  tripId: string;
  metaFileId: string;
  metaModifiedTime: string;
  title: string | null;
  date: string | null;
  passengers: string | null;
  coverName: string | null;
  isPastTrip: boolean;
}

export async function getCachedTripMetaMap(
  db: D1Database
): Promise<Map<string, CachedTripMetaRow>> {
  await ensureDriveMetaCacheTables(db);
  const res = await db
    .prepare(
      `SELECT trip_id, meta_file_id, meta_modified_time, title, date, passengers, cover_name, is_past_trip
       FROM drive_trip_meta_cache`
    )
    .all<{
      trip_id: string;
      meta_file_id: string;
      meta_modified_time: string;
      title: string | null;
      date: string | null;
      passengers: string | null;
      cover_name: string | null;
      is_past_trip: number;
    }>();

  const map = new Map<string, CachedTripMetaRow>();
  for (const r of res.results || []) {
    map.set(r.trip_id, {
      tripId: r.trip_id,
      metaFileId: r.meta_file_id,
      metaModifiedTime: r.meta_modified_time,
      title: r.title,
      date: r.date,
      passengers: r.passengers,
      coverName: r.cover_name,
      isPastTrip: Boolean(r.is_past_trip),
    });
  }
  return map;
}

export async function upsertCachedTripMeta(
  db: D1Database,
  rows: CachedTripMetaRow[]
): Promise<void> {
  if (rows.length === 0) return;
  await ensureDriveMetaCacheTables(db);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO drive_trip_meta_cache
       (trip_id, meta_file_id, meta_modified_time, title, date, passengers, cover_name, is_past_trip, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trip_id) DO UPDATE SET
       meta_file_id = excluded.meta_file_id,
       meta_modified_time = excluded.meta_modified_time,
       title = excluded.title,
       date = excluded.date,
       passengers = excluded.passengers,
       cover_name = excluded.cover_name,
       is_past_trip = excluded.is_past_trip,
       updated_at = excluded.updated_at`
  );
  await db.batch(
    rows.map((r) =>
      stmt.bind(
        r.tripId,
        r.metaFileId,
        r.metaModifiedTime,
        r.title,
        r.date,
        r.passengers,
        r.coverName,
        r.isPastTrip ? 1 : 0,
        now
      )
    )
  );
}

export interface CachedDayMetaRow {
  dayId: string;
  txtFileId: string;
  txtModifiedTime: string;
  title: string | null;
  date: string | null;
  coverName: string | null;
}

export async function getCachedDayMetaMap(
  db: D1Database,
  dayIds?: string[]
): Promise<Map<string, CachedDayMetaRow>> {
  await ensureDriveMetaCacheTables(db);
  const map = new Map<string, CachedDayMetaRow>();

  if (dayIds && dayIds.length === 0) return map;

  const loadRows = async (subset?: string[]) => {
    const query = subset
      ? db
          .prepare(
            `SELECT day_id, txt_file_id, txt_modified_time, title, date, cover_name
             FROM drive_day_meta_cache
             WHERE day_id IN (${subset.map(() => '?').join(', ')})`
          )
          .bind(...subset)
      : db.prepare(
          `SELECT day_id, txt_file_id, txt_modified_time, title, date, cover_name
           FROM drive_day_meta_cache`
        );

    const res = await query.all<{
      day_id: string;
      txt_file_id: string;
      txt_modified_time: string;
      title: string | null;
      date: string | null;
      cover_name: string | null;
    }>();

    for (const r of res.results || []) {
      map.set(r.day_id, {
        dayId: r.day_id,
        txtFileId: r.txt_file_id,
        txtModifiedTime: r.txt_modified_time,
        title: r.title,
        date: r.date,
        coverName: r.cover_name,
      });
    }
  };

  if (!dayIds) {
    await loadRows();
  } else {
    const unique = Array.from(new Set(dayIds));
    const CHUNK = 80;
    for (let i = 0; i < unique.length; i += CHUNK) {
      await loadRows(unique.slice(i, i + CHUNK));
    }
  }

  return map;
}

export async function upsertCachedDayMeta(
  db: D1Database,
  rows: CachedDayMetaRow[]
): Promise<void> {
  if (rows.length === 0) return;
  await ensureDriveMetaCacheTables(db);
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO drive_day_meta_cache
       (day_id, txt_file_id, txt_modified_time, title, date, cover_name, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day_id) DO UPDATE SET
       txt_file_id = excluded.txt_file_id,
       txt_modified_time = excluded.txt_modified_time,
       title = excluded.title,
       date = excluded.date,
       cover_name = excluded.cover_name,
       updated_at = excluded.updated_at`
  );
  await db.batch(
    rows.map((r) =>
      stmt.bind(r.dayId, r.txtFileId, r.txtModifiedTime, r.title, r.date, r.coverName, now)
    )
  );
}
