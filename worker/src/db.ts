import type {
  AuthUser,
  CommentItem,
  DayLikesState,
  DayNotificationInfo,
  DaySocial,
  Env,
  FacebookUserInfo,
  LikeUser,
  ManagedUser,
  UserInfo,
  ViewUser,
} from './types.ts';

interface UserRow {
  id: number;
  email: string;
  name: string;
  picture: string | null;
  is_allowed: number;
  is_admin: number;
  access_requested_at: string | null;
  facebook_id: string | null;
  facebook_name: string | null;
  notify_new_posts: number;
  notify_comment_replies: number;
  notify_all_comments: number;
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
  if (!cols.has('facebook_id')) {
    await db.prepare('ALTER TABLE users ADD COLUMN facebook_id TEXT').run();
  }
  if (!cols.has('facebook_name')) {
    await db.prepare('ALTER TABLE users ADD COLUMN facebook_name TEXT').run();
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
  await db
    .prepare(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_facebook_id ON users(facebook_id) WHERE facebook_id IS NOT NULL'
    )
    .run();
  userColumnsReady = true;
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

export function isSyntheticFacebookEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith('@facebook.local');
}

export function makeSyntheticFacebookEmail(facebookId: string): string {
  return `fb_${facebookId}@facebook.local`;
}

function displayName(name: string, email: string): string {
  if (name.trim()) return name.trim();
  return isSyntheticFacebookEmail(email) ? 'Facebook felhasználó' : email;
}

function toAuthUser(row: UserRow, superAdmins: Set<string>, fallback?: UserInfo): AuthUser {
  const email = row.email.toLowerCase();
  const isSuperAdmin = superAdmins.has(email);
  return {
    id: row.id,
    email,
    name: displayName(row.name || fallback?.name || '', email),
    picture: row.picture ?? fallback?.picture,
    isAdmin: isSuperAdmin || row.is_admin === 1,
    isSuperAdmin,
    hasGoogle: !isSyntheticFacebookEmail(email),
    hasFacebook: Boolean(row.facebook_id),
    facebookName: row.facebook_name ?? null,
    notifyNewPosts: row.notify_new_posts === 1,
    notifyCommentReplies: row.notify_comment_replies === 1,
    notifyAllComments: row.notify_all_comments === 1,
  };
}

function toManagedUser(row: UserRow, superAdmins: Set<string>): ManagedUser {
  const email = row.email.toLowerCase();
  const isSuperAdmin = superAdmins.has(email);
  const isAdmin = isSuperAdmin || row.is_admin === 1;
  return {
    id: row.id,
    email,
    name: row.name,
    picture: row.picture,
    isAllowed: isSuperAdmin ? true : row.is_allowed === 1,
    isAdmin,
    isSuperAdmin,
    hasGoogle: !isSyntheticFacebookEmail(email),
    hasFacebook: Boolean(row.facebook_id),
    facebookName: row.facebook_name ?? null,
    accessRequestedAt: row.access_requested_at ?? null,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

export async function ensureUserOnLogin(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  googleUser: UserInfo
): Promise<AuthUser | null> {
  await ensureUserColumns(db);
  const email = googleUser.email.trim().toLowerCase();
  const superAdmin = isAdminEmail(email, env);
  const now = new Date().toISOString();

  const existing = await db
    .prepare('SELECT * FROM users WHERE email = ?')
    .bind(email)
    .first<UserRow>();

  if (!existing) {
    if (!superAdmin) {
      return null;
    }
    const inserted = await db
      .prepare(
        `INSERT INTO users (email, name, picture, is_allowed, is_admin, access_requested_at, created_at, last_login_at)
         VALUES (?, ?, ?, 1, 1, NULL, ?, ?)
         RETURNING *`
      )
      .bind(email, googleUser.name, googleUser.picture ?? null, now, now)
      .first<UserRow>();
    if (!inserted) {
      throw new Error('Nem sikerült létrehozni az admin felhasználót.');
    }
    return toAuthUser(inserted, getAdminEmailSet(env));
  }

  if (!superAdmin && existing.is_allowed !== 1) {
    return null;
  }

  const updated = await db
    .prepare(
      `UPDATE users
       SET name = ?, picture = ?, is_allowed = ?, is_admin = ?, access_requested_at = NULL, last_login_at = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(
      googleUser.name,
      googleUser.picture ?? null,
      superAdmin ? 1 : existing.is_allowed,
      superAdmin ? 1 : existing.is_admin,
      now,
      existing.id
    )
    .first<UserRow>();

  return toAuthUser(updated || existing, getAdminEmailSet(env), googleUser);
}

export async function ensureUserOnFacebookLogin(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  fbUser: FacebookUserInfo
): Promise<AuthUser | null> {
  await ensureUserColumns(db);
  const superAdmins = getAdminEmailSet(env);
  const now = new Date().toISOString();

  let existing = await db
    .prepare('SELECT * FROM users WHERE facebook_id = ?')
    .bind(fbUser.facebookId)
    .first<UserRow>();

  if (!existing && fbUser.email) {
    existing = await db
      .prepare('SELECT * FROM users WHERE email = ?')
      .bind(fbUser.email.trim().toLowerCase())
      .first<UserRow>();
  }

  if (!existing) {
    return null;
  }

  const superAdmin = superAdmins.has(existing.email.toLowerCase());
  if (!superAdmin && existing.is_allowed !== 1) {
    return null;
  }

  const nextName = existing.name.trim() ? existing.name : fbUser.name;
  const nextPicture = existing.picture || fbUser.picture || null;

  const updated = await db
    .prepare(
      `UPDATE users
       SET facebook_id = ?, facebook_name = ?, name = ?, picture = ?, access_requested_at = NULL, last_login_at = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(fbUser.facebookId, fbUser.name, nextName, nextPicture, now, existing.id)
    .first<UserRow>();

  return toAuthUser(updated || existing, superAdmins);
}

export async function hasPendingAccessRequest(
  db: D1Database,
  rawEmail: string,
  facebookId?: string
): Promise<boolean> {
  await ensureUserColumns(db);
  if (facebookId) {
    const byFb = await db
      .prepare(
        'SELECT 1 AS found FROM users WHERE facebook_id = ? AND is_allowed = 0 AND access_requested_at IS NOT NULL'
      )
      .bind(facebookId)
      .first<{ found: number }>();
    if (byFb) return true;
  }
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
  info: UserInfo & { facebookId?: string }
): Promise<void> {
  await ensureUserColumns(db);
  const email = info.email.trim().toLowerCase();
  const now = new Date().toISOString();

  let existing: { id: number; is_allowed: number } | null = null;
  if (info.facebookId) {
    existing = await db
      .prepare('SELECT id, is_allowed FROM users WHERE facebook_id = ?')
      .bind(info.facebookId)
      .first<{ id: number; is_allowed: number }>();
  }
  if (!existing) {
    existing = await db
      .prepare('SELECT id, is_allowed FROM users WHERE email = ?')
      .bind(email)
      .first<{ id: number; is_allowed: number }>();
  }

  if (existing) {
    if (existing.is_allowed === 1) return;
    await db
      .prepare(
        `UPDATE users
         SET name = ?, picture = ?, facebook_id = COALESCE(facebook_id, ?), facebook_name = COALESCE(?, facebook_name), access_requested_at = ?
         WHERE id = ?`
      )
      .bind(
        info.name,
        info.picture ?? null,
        info.facebookId ?? null,
        info.facebookId ? info.name : null,
        now,
        existing.id
      )
      .run();
    return;
  }

  await db
    .prepare(
      `INSERT INTO users (email, name, picture, is_allowed, is_admin, access_requested_at, facebook_id, facebook_name, created_at, last_login_at)
       VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?, NULL)`
    )
    .bind(
      email,
      info.name,
      info.picture ?? null,
      now,
      info.facebookId ?? null,
      info.facebookId ? info.name : null,
      now
    )
    .run();
}

export async function linkFacebookToUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  userId: number,
  fbUser: FacebookUserInfo
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const conflict = await db
    .prepare('SELECT id FROM users WHERE facebook_id = ? AND id != ?')
    .bind(fbUser.facebookId, userId)
    .first<{ id: number }>();
  if (conflict) {
    throw new Error('Ez a Facebook-fiók már egy másik felhasználóhoz van kapcsolva.');
  }

  const updated = await db
    .prepare('UPDATE users SET facebook_id = ?, facebook_name = ? WHERE id = ? RETURNING *')
    .bind(fbUser.facebookId, fbUser.name, userId)
    .first<UserRow>();
  if (!updated) {
    throw new Error('A felhasználó nem található.');
  }
  return toAuthUser(updated, getAdminEmailSet(env));
}

export async function unlinkFacebookFromUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  userId: number
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!existing) {
    throw new Error('A felhasználó nem található.');
  }
  if (isSyntheticFacebookEmail(existing.email)) {
    throw new Error('Nem választhatod le a Facebookot, amíg nincs összekapcsolt Google-fiókod.');
  }
  const updated = await db
    .prepare('UPDATE users SET facebook_id = NULL, facebook_name = NULL WHERE id = ? RETURNING *')
    .bind(userId)
    .first<UserRow>();
  return toAuthUser(updated || existing, getAdminEmailSet(env));
}

export async function linkGoogleToUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  userId: number,
  googleUser: UserInfo
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const email = googleUser.email.trim().toLowerCase();
  const conflict = await db
    .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
    .bind(email, userId)
    .first<{ id: number }>();
  if (conflict) {
    throw new Error('Ez a Google-fiók már egy másik felhasználóhoz van kapcsolva.');
  }

  const updated = await db
    .prepare(
      `UPDATE users
       SET email = ?, name = CASE WHEN TRIM(name) = '' THEN ? ELSE name END, picture = COALESCE(picture, ?)
       WHERE id = ?
       RETURNING *`
    )
    .bind(email, googleUser.name, googleUser.picture ?? null, userId)
    .first<UserRow>();
  if (!updated) {
    throw new Error('A felhasználó nem található.');
  }
  return toAuthUser(updated, getAdminEmailSet(env));
}

export async function unlinkGoogleFromUser(
  db: D1Database,
  env: Pick<Env, 'ADMIN_EMAILS'>,
  userId: number
): Promise<AuthUser> {
  await ensureUserColumns(db);
  const existing = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!existing) {
    throw new Error('A felhasználó nem található.');
  }
  const superAdmins = getAdminEmailSet(env);
  if (superAdmins.has(existing.email.toLowerCase())) {
    throw new Error('Főadminisztrátor Google-fiókja nem választható le.');
  }
  if (!existing.facebook_id) {
    throw new Error('Nem választhatod le a Google-fiókot, amíg nincs összekapcsolt Facebook-fiókod.');
  }
  const syntheticEmail = makeSyntheticFacebookEmail(existing.facebook_id);
  const updated = await db
    .prepare('UPDATE users SET email = ? WHERE id = ? RETURNING *')
    .bind(syntheticEmail, userId)
    .first<UserRow>();
  return toAuthUser(updated || existing, superAdmins);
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
      `INSERT INTO users (email, name, picture, is_allowed, is_admin, access_requested_at, created_at, last_login_at)
       VALUES (?, '', NULL, 1, 0, NULL, ?, NULL)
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

  const updated = await db
    .prepare(
      `UPDATE users
       SET notify_new_posts = ?, notify_comment_replies = ?, notify_all_comments = ?
       WHERE id = ?
       RETURNING *`
    )
    .bind(nextNewPosts, nextReplies, nextAllComments, actor.id)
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
  publishedBy: number,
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
    .filter((e) => e && !isSyntheticFacebookEmail(e));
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
  if (!email || isSyntheticFacebookEmail(email)) return null;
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
      if (!email || isSyntheticFacebookEmail(email)) return false;
      const isSuper = superAdmins.has(email);
      const isAdmin = isSuper || (r.is_admin === 1 && r.is_allowed === 1);
      return isAdmin;
    })
    .map((r) => r.email.trim().toLowerCase());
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
