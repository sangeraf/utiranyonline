import { parseDayText } from '../../shared/parser';
import {
  signJwt,
  verifyFacebookAccessToken,
  verifyGoogleIdToken,
  verifyJwt,
  type SessionClaims,
} from './auth';
import {
  addManagedUser,
  countPendingRequests,
  createAccessRequest,
  createDayComment,
  deleteDayComment,
  deleteManagedUser,
  ensureUserOnFacebookLogin,
  ensureUserOnLogin,
  getAdminCommentSubscriberEmails,
  getAuthorizedUser,
  getCommentReplyRecipient,
  getDayNotification,
  getDaySocial,
  getNewPostSubscriberEmails,
  getUserComments,
  getUserSeenDayIds,
  hasPendingAccessRequest,
  linkFacebookToUser,
  linkGoogleToUser,
  listManagedUsers,
  makeSyntheticFacebookEmail,
  recordDayNotification,
  toggleDayLike,
  unlinkFacebookFromUser,
  unlinkGoogleFromUser,
  updateDayComment,
  updateManagedUser,
  updateUserNotificationPrefs,
} from './db';
import {
  buildAdminNewCommentEmail,
  buildCommentReplyEmail,
  buildDayPostUrl,
  buildNewPostEmail,
  postToFacebookPage,
  sendEmailsBatch,
  type EmailMessage,
} from './notifications';
import {
  compareHuNatural,
  DriveClient,
  getServiceAccountAccessToken,
  isCoverImage,
  isFolder,
  isImageFile,
  isTextPostFile,
  mediaVersion,
  sortPhotos,
} from './drive';
import type {
  AuthUser,
  DayDetail,
  DaySummary,
  DriveFile,
  Env,
  MediaRef,
  PhotoItem,
  TripSummary,
  UserCommentItem,
} from './types';

function serializeAuthUser(user: AuthUser, pendingRequestsCount: number) {
  return {
    email: user.email,
    name: user.name,
    picture: user.picture,
    isAdmin: user.isAdmin,
    isSuperAdmin: user.isSuperAdmin,
    hasGoogle: user.hasGoogle,
    hasFacebook: user.hasFacebook,
    facebookName: user.facebookName,
    notifyNewPosts: user.notifyNewPosts,
    notifyCommentReplies: user.notifyCommentReplies,
    notifyAllComments: user.notifyAllComments,
    pendingRequestsCount,
  };
}

interface CachedTripEntry extends TripSummary {
  days: Array<{ id: string; folderName: string }>;
}

const DATA_CACHE_TTL_SECONDS = 120; // 2 minutes for Drive listings & .txt/Docs
const MEDIA_CACHE_TTL_SECONDS = 86400; // 24 hours for photos (versioned by v=)
const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const MEDIA_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours

function getAllowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowed = getAllowedOrigins(env);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin && (allowed.includes(origin) || allowed.includes('*'))) {
    headers['Access-Control-Allow-Origin'] = origin;
  } else if (allowed.length > 0) {
    headers['Access-Control-Allow-Origin'] = allowed[0];
  }
  return headers;
}

function jsonResponse(
  data: unknown,
  request: Request,
  env: Env,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  });
}

function requireDb(env: Env): D1Database {
  if (!env.DB) {
    throw new Error('Hiányzik a Cloudflare D1 adatbázis (DB) kapcsolat.');
  }
  return env.DB;
}

async function createDriveClient(env: Env): Promise<DriveClient> {
  const accessToken = await getServiceAccountAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new DriveClient(accessToken);
}

async function withEdgeCache<T>(
  cacheKeyPath: string,
  ttlSeconds: number,
  bypass: boolean,
  ctx: ExecutionContext,
  compute: () => Promise<T>
): Promise<T> {
  const cache = caches.default;
  const cacheUrl = new Request(`https://utiranyonline-cache.internal/${cacheKeyPath}`);

  if (!bypass) {
    const cached = await cache.match(cacheUrl);
    if (cached) {
      return (await cached.json()) as T;
    }
  }

  const value = await compute();
  const responseToCache = new Response(JSON.stringify(value), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${ttlSeconds}`,
    },
  });
  ctx.waitUntil(cache.put(cacheUrl, responseToCache));
  return value;
}

async function requireSession(request: Request, env: Env): Promise<SessionClaims | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  return verifyJwt(token, env.SESSION_SECRET, 'session');
}

function resolveDayCover(coverName: string | null, sortedPhotos: DriveFile[]): MediaRef | null {
  if (sortedPhotos.length === 0) return null;
  if (coverName) {
    const target = coverName.trim().toLowerCase();
    const matched = sortedPhotos.find((p) => p.name.toLowerCase() === target);
    if (matched) {
      return { id: matched.id, v: mediaVersion(matched) };
    }
  }
  const first = sortedPhotos[0];
  return { id: first.id, v: mediaVersion(first) };
}

async function buildDaySummary(drive: DriveClient, dayFolder: DriveFile): Promise<DaySummary> {
  const files = await drive.listChildren(dayFolder.id, false);
  const txtFile = files.find((f) => !isFolder(f) && isTextPostFile(f));
  const photos = sortPhotos(files.filter((f) => !isFolder(f) && isImageFile(f)));

  let title = dayFolder.name;
  let date: string | null = null;
  let coverName: string | null = null;

  if (txtFile) {
    const raw = await drive.getFileText(txtFile);
    const parsed = parseDayText(raw);
    if (parsed.title) title = parsed.title;
    date = parsed.date;
    coverName = parsed.cover;
  }

  return {
    id: dayFolder.id,
    folderName: dayFolder.name,
    title,
    date,
    photoCount: photos.length,
    cover: resolveDayCover(coverName, photos),
  };
}

async function buildTrips(drive: DriveClient, rootFolderId: string): Promise<CachedTripEntry[]> {
  const tripFolders = (await drive.listChildren(rootFolderId, true)).sort((a, b) =>
    compareHuNatural(b.name, a.name)
  );

  const trips = await Promise.all(
    tripFolders.map(async (folder): Promise<CachedTripEntry> => {
      const children = await drive.listChildren(folder.id, false);
      const dayFolders = children
        .filter(isFolder)
        .sort((a, b) => compareHuNatural(a.name, b.name));
      const explicitCover = children.find((f) => !isFolder(f) && isCoverImage(f));

      let cover: MediaRef | null = explicitCover
        ? { id: explicitCover.id, v: mediaVersion(explicitCover) }
        : null;

      if (!cover && dayFolders.length > 0) {
        const firstDay = await buildDaySummary(drive, dayFolders[0]);
        cover = firstDay.cover;
      }

      return {
        id: folder.id,
        title: folder.name,
        dayCount: dayFolders.length,
        cover,
        days: dayFolders.map((d) => ({ id: d.id, folderName: d.name })),
      };
    })
  );

  return trips;
}

async function buildTripDetail(
  drive: DriveClient,
  rootFolderId: string,
  tripId: string
): Promise<{ id: string; title: string; cover: MediaRef | null; days: DaySummary[] } | null> {
  const rootFolders = await drive.listChildren(rootFolderId, true);
  const tripFolder = rootFolders.find((f) => f.id === tripId);
  if (!tripFolder) return null;

  const children = await drive.listChildren(tripFolder.id, false);
  const explicitCover = children.find((f) => !isFolder(f) && isCoverImage(f));
  const dayFolders = children
    .filter(isFolder)
    .sort((a, b) => compareHuNatural(a.name, b.name));

  const days = await Promise.all(dayFolders.map((df) => buildDaySummary(drive, df)));

  const cover: MediaRef | null = explicitCover
    ? { id: explicitCover.id, v: mediaVersion(explicitCover) }
    : days[0]?.cover ?? null;

  return {
    id: tripFolder.id,
    title: tripFolder.name,
    cover,
    days,
  };
}

async function buildDayDetail(
  drive: DriveClient,
  rootFolderId: string,
  tripId: string,
  dayId: string
): Promise<DayDetail | null> {
  const rootFolders = await drive.listChildren(rootFolderId, true);
  const tripFolder = rootFolders.find((f) => f.id === tripId);
  if (!tripFolder) return null;

  const dayFolders = (await drive.listChildren(tripFolder.id, true)).sort((a, b) =>
    compareHuNatural(a.name, b.name)
  );
  const dayIndex = dayFolders.findIndex((f) => f.id === dayId);
  if (dayIndex === -1) return null;

  const dayFolder = dayFolders[dayIndex];
  const files = await drive.listChildren(dayFolder.id, false);
  const txtFile = files.find((f) => !isFolder(f) && isTextPostFile(f));
  const sortedPhotos = sortPhotos(files.filter((f) => !isFolder(f) && isImageFile(f)));

  let title = dayFolder.name;
  let date: string | null = null;
  let coverName: string | null = null;
  let html = '';

  if (txtFile) {
    const raw = await drive.getFileText(txtFile);
    const parsed = parseDayText(raw);
    if (parsed.title) title = parsed.title;
    date = parsed.date;
    coverName = parsed.cover;
    html = parsed.html;
  }

  const photos: PhotoItem[] = sortedPhotos.map((p) => ({
    id: p.id,
    name: p.name,
    caption: p.description?.trim() || null,
    takenAt: p.imageMediaMetadata?.time || null,
    width: p.imageMediaMetadata?.width ?? null,
    height: p.imageMediaMetadata?.height ?? null,
    v: mediaVersion(p),
  }));

  const prevFolder = dayIndex > 0 ? dayFolders[dayIndex - 1] : null;
  const nextFolder = dayIndex < dayFolders.length - 1 ? dayFolders[dayIndex + 1] : null;

  return {
    id: dayFolder.id,
    tripId: tripFolder.id,
    tripTitle: tripFolder.name,
    folderName: dayFolder.name,
    title,
    date,
    html,
    cover: resolveDayCover(coverName, sortedPhotos),
    photos,
    prevDay: prevFolder ? { id: prevFolder.id, title: prevFolder.name } : null,
    nextDay: nextFolder ? { id: nextFolder.id, title: nextFolder.name } : null,
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const bypassCache = url.searchParams.get('refresh') === '1';

    try {
      // Public health check
      if (path === '/api/health' && request.method === 'GET') {
        return jsonResponse({ ok: true }, request, env);
      }

      // Google Sign-In exchange
      if (path === '/api/auth/google' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { credential?: string };
        if (!body.credential) {
          return jsonResponse({ error: 'Hiányzó Google azonosító token.' }, request, env, 400);
        }

        const googleUser = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
        const db = requireDb(env);
        const authUser = await ensureUserOnLogin(db, env, googleUser);

        if (!authUser) {
          const [alreadyRequested, requestToken] = await Promise.all([
            hasPendingAccessRequest(db, googleUser.email),
            signJwt({ ...googleUser, scope: 'access_request' }, env.SESSION_SECRET, 600),
          ]);
          return jsonResponse(
            {
              error: 'Ez a Google-fiók nincs jogosultsággal ellátva az oldal megtekintéséhez.',
              canRequestAccess: true,
              alreadyRequested,
              requestToken,
            },
            request,
            env,
            403
          );
        }

        const tokenPayload = {
          userId: authUser.id,
          email: authUser.email,
          name: authUser.name,
          picture: authUser.picture,
        };
        const [token, mediaToken, pendingRequestsCount] = await Promise.all([
          signJwt({ ...tokenPayload, scope: 'session' }, env.SESSION_SECRET, SESSION_TTL_SECONDS),
          signJwt({ ...tokenPayload, scope: 'media' }, env.SESSION_SECRET, MEDIA_TOKEN_TTL_SECONDS),
          authUser.isAdmin ? countPendingRequests(db) : Promise.resolve(0),
        ]);

        return jsonResponse(
          {
            token,
            mediaToken,
            user: serializeAuthUser(authUser, pendingRequestsCount),
          },
          request,
          env
        );
      }

      // Facebook OAuth login
      if (path === '/api/auth/facebook' && request.method === 'POST') {
        if (!env.FACEBOOK_APP_ID || !env.FACEBOOK_APP_SECRET) {
          return jsonResponse(
            { error: 'A Facebook bejelentkezés még nincs beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        const body = (await request.json().catch(() => ({}))) as { accessToken?: string };
        if (!body.accessToken) {
          return jsonResponse({ error: 'Hiányzó Facebook token.' }, request, env, 400);
        }

        let fbUser;
        try {
          fbUser = await verifyFacebookAccessToken(
            body.accessToken,
            env.FACEBOOK_APP_ID,
            env.FACEBOOK_APP_SECRET
          );
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Érvénytelen Facebook bejelentkezés.' },
            request,
            env,
            401
          );
        }

        const db = requireDb(env);
        const authUser = await ensureUserOnFacebookLogin(db, env, fbUser);
        if (!authUser) {
          const effectiveEmail = fbUser.email || makeSyntheticFacebookEmail(fbUser.facebookId);
          const [alreadyRequested, requestToken] = await Promise.all([
            hasPendingAccessRequest(db, effectiveEmail, fbUser.facebookId),
            signJwt(
              {
                email: effectiveEmail,
                name: fbUser.name,
                picture: fbUser.picture,
                facebookId: fbUser.facebookId,
                scope: 'access_request',
              },
              env.SESSION_SECRET,
              600
            ),
          ]);
          return jsonResponse(
            {
              error: 'Ez a Facebook-fiók nincs jogosultsággal ellátva az oldal megtekintéséhez.',
              canRequestAccess: true,
              alreadyRequested,
              requestToken,
            },
            request,
            env,
            403
          );
        }

        const tokenPayload = {
          userId: authUser.id,
          email: authUser.email,
          name: authUser.name,
          picture: authUser.picture,
        };
        const [token, mediaToken, pendingRequestsCount] = await Promise.all([
          signJwt({ ...tokenPayload, scope: 'session' }, env.SESSION_SECRET, SESSION_TTL_SECONDS),
          signJwt({ ...tokenPayload, scope: 'media' }, env.SESSION_SECRET, MEDIA_TOKEN_TTL_SECONDS),
          authUser.isAdmin ? countPendingRequests(db) : Promise.resolve(0),
        ]);

        return jsonResponse(
          {
            token,
            mediaToken,
            user: serializeAuthUser(authUser, pendingRequestsCount),
          },
          request,
          env
        );
      }

      // Access request submission (signed with short-lived access_request token from Google/Facebook login)
      if (path === '/api/auth/request-access' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { requestToken?: string };
        if (!body.requestToken) {
          return jsonResponse({ error: 'Hiányzó kérelmező token.' }, request, env, 400);
        }
        const claims = await verifyJwt(body.requestToken, env.SESSION_SECRET, 'access_request');
        if (!claims) {
          return jsonResponse(
            { error: 'A hozzáférési kérelem lejárt, kérlek próbálj meg újra bejelentkezni.' },
            request,
            env,
            401
          );
        }
        const db = requireDb(env);
        await createAccessRequest(db, {
          email: claims.email,
          name: claims.name,
          picture: claims.picture,
          facebookId: claims.facebookId,
        });
        return jsonResponse({ ok: true }, request, env);
      }

      // Authenticated media proxy (supports ?t=<mediaToken> for <img> tags or Bearer session token)
      const mediaMatch = path.match(/^\/api\/media\/([A-Za-z0-9_-]+)$/);
      if (mediaMatch && request.method === 'GET') {
        const fileId = mediaMatch[1];
        const queryToken = url.searchParams.get('t');
        let authed = false;
        if (queryToken) {
          authed = (await verifyJwt(queryToken, env.SESSION_SECRET, 'media')) !== null;
        }
        if (!authed) {
          authed = (await requireSession(request, env)) !== null;
        }
        if (!authed) {
          return jsonResponse({ error: 'Bejelentkezés szükséges.' }, request, env, 401);
        }

        const size = url.searchParams.get('size') === 'thumb' ? 'thumb' : 'full';
        const v = url.searchParams.get('v') || '1';
        const cache = caches.default;
        const cacheReq = new Request(
          `https://utiranyonline-cache.internal/media/${fileId}/${size}/${encodeURIComponent(v)}`
        );

        const cachedMedia = await cache.match(cacheReq);
        if (cachedMedia) {
          const headers = new Headers(cachedMedia.headers);
          for (const [k, val] of Object.entries(corsHeaders(request, env))) {
            headers.set(k, val);
          }
          return new Response(cachedMedia.body, { status: cachedMedia.status, headers });
        }

        const drive = await createDriveClient(env);
        const upstream = await drive.fetchMedia(fileId, size);
        if (!upstream.ok) {
          return jsonResponse({ error: 'A kép nem található.' }, request, env, upstream.status);
        }

        const contentType = upstream.headers.get('Content-Type') || 'image/jpeg';
        const bodyBytes = await upstream.arrayBuffer();

        const cacheResp = new Response(bodyBytes, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': `public, max-age=${MEDIA_CACHE_TTL_SECONDS}`,
          },
        });
        ctx.waitUntil(cache.put(cacheReq, cacheResp));

        return new Response(bodyBytes, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': `private, max-age=${MEDIA_CACHE_TTL_SECONDS}`,
            ...corsHeaders(request, env),
          },
        });
      }

      // All remaining endpoints require a valid session token + authorized D1 user
      const session = await requireSession(request, env);
      if (!session) {
        return jsonResponse({ error: 'Bejelentkezés szükséges.' }, request, env, 401);
      }

      const db = requireDb(env);
      const authUser = await getAuthorizedUser(db, env, session);
      if (!authUser) {
        return jsonResponse(
          { error: 'A jogosultságod visszavonásra került.' },
          request,
          env,
          403
        );
      }

      // Session info + refreshed media token
      if (path === '/api/auth/me' && request.method === 'GET') {
        const [mediaToken, pendingRequestsCount] = await Promise.all([
          signJwt(
            {
              userId: authUser.id,
              email: authUser.email,
              name: authUser.name,
              picture: authUser.picture,
              scope: 'media',
            },
            env.SESSION_SECRET,
            MEDIA_TOKEN_TTL_SECONDS
          ),
          authUser.isAdmin ? countPendingRequests(db) : Promise.resolve(0),
        ]);
        return jsonResponse(
          {
            user: serializeAuthUser(authUser, pendingRequestsCount),
            mediaToken,
          },
          request,
          env
        );
      }

      // Notification preferences update
      if (path === '/api/me/notifications' && request.method === 'PATCH') {
        const body = (await request.json().catch(() => ({}))) as {
          notifyNewPosts?: boolean;
          notifyCommentReplies?: boolean;
          notifyAllComments?: boolean;
        };
        const updated = await updateUserNotificationPrefs(db, env, authUser, body);
        const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
        return jsonResponse(
          { user: serializeAuthUser(updated, pendingRequestsCount) },
          request,
          env
        );
      }

      // --- Account linking endpoints (Google <-> Facebook) ---
      if (path === '/api/me/link/facebook' && request.method === 'POST') {
        if (!env.FACEBOOK_APP_ID || !env.FACEBOOK_APP_SECRET) {
          return jsonResponse(
            { error: 'A Facebook bejelentkezés még nincs beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        const body = (await request.json().catch(() => ({}))) as { accessToken?: string };
        if (!body.accessToken) {
          return jsonResponse({ error: 'Hiányzó Facebook token.' }, request, env, 400);
        }
        try {
          const fbUser = await verifyFacebookAccessToken(
            body.accessToken,
            env.FACEBOOK_APP_ID,
            env.FACEBOOK_APP_SECRET
          );
          const updated = await linkFacebookToUser(db, env, authUser.id, fbUser);
          const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
          return jsonResponse(
            { user: serializeAuthUser(updated, pendingRequestsCount) },
            request,
            env
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Sikertelen összekapcsolás.';
          const status = msg.includes('másik felhasználóhoz') ? 409 : 400;
          return jsonResponse({ error: msg }, request, env, status);
        }
      }

      if (path === '/api/me/link/facebook' && request.method === 'DELETE') {
        try {
          const updated = await unlinkFacebookFromUser(db, env, authUser.id);
          const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
          return jsonResponse(
            { user: serializeAuthUser(updated, pendingRequestsCount) },
            request,
            env
          );
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Sikertelen leválasztás.' },
            request,
            env,
            400
          );
        }
      }

      if (path === '/api/me/link/google' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { credential?: string };
        if (!body.credential) {
          return jsonResponse({ error: 'Hiányzó Google azonosító.' }, request, env, 400);
        }
        try {
          const googleUser = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
          const updated = await linkGoogleToUser(db, env, authUser.id, googleUser);
          const tokenPayload = {
            userId: updated.id,
            email: updated.email,
            name: updated.name,
            picture: updated.picture,
          };
          const [token, mediaToken, pendingRequestsCount] = await Promise.all([
            signJwt({ ...tokenPayload, scope: 'session' }, env.SESSION_SECRET, SESSION_TTL_SECONDS),
            signJwt(
              { ...tokenPayload, scope: 'media' },
              env.SESSION_SECRET,
              MEDIA_TOKEN_TTL_SECONDS
            ),
            updated.isAdmin ? countPendingRequests(db) : Promise.resolve(0),
          ]);
          return jsonResponse(
            {
              token,
              mediaToken,
              user: serializeAuthUser(updated, pendingRequestsCount),
            },
            request,
            env
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Sikertelen összekapcsolás.';
          const status = msg.includes('másik felhasználóhoz') ? 409 : 400;
          return jsonResponse({ error: msg }, request, env, status);
        }
      }

      if (path === '/api/me/link/google' && request.method === 'DELETE') {
        try {
          const updated = await unlinkGoogleFromUser(db, env, authUser.id);
          const tokenPayload = {
            userId: updated.id,
            email: updated.email,
            name: updated.name,
            picture: updated.picture,
          };
          const [token, mediaToken, pendingRequestsCount] = await Promise.all([
            signJwt({ ...tokenPayload, scope: 'session' }, env.SESSION_SECRET, SESSION_TTL_SECONDS),
            signJwt(
              { ...tokenPayload, scope: 'media' },
              env.SESSION_SECRET,
              MEDIA_TOKEN_TTL_SECONDS
            ),
            updated.isAdmin ? countPendingRequests(db) : Promise.resolve(0),
          ]);
          return jsonResponse(
            {
              token,
              mediaToken,
              user: serializeAuthUser(updated, pendingRequestsCount),
            },
            request,
            env
          );
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Sikertelen leválasztás.' },
            request,
            env,
            400
          );
        }
      }

      // --- Social endpoints (D1, always live) ---

      // GET /api/days/:dayId/social
      const socialMatch = path.match(/^\/api\/days\/([A-Za-z0-9_-]+)\/social$/);
      if (socialMatch && request.method === 'GET') {
        const dayId = socialMatch[1];
        const social = await getDaySocial(db, env, dayId, authUser);
        return jsonResponse(social, request, env);
      }

      // POST /api/days/:dayId/like
      const likeMatch = path.match(/^\/api\/days\/([A-Za-z0-9_-]+)\/like$/);
      if (likeMatch && request.method === 'POST') {
        const dayId = likeMatch[1];
        const likes = await toggleDayLike(db, dayId, authUser.id);
        return jsonResponse({ likes }, request, env);
      }

      // POST /api/days/:dayId/comments
      const commentsMatch = path.match(/^\/api\/days\/([A-Za-z0-9_-]+)\/comments$/);
      if (commentsMatch && request.method === 'POST') {
        const dayId = commentsMatch[1];
        const body = (await request.json().catch(() => ({}))) as {
          body?: string;
          replyToId?: number | null;
          tripId?: string;
        };
        try {
          const comment = await createDayComment(
            db,
            dayId,
            authUser,
            body.body || '',
            body.replyToId ?? null
          );

          // Dispatch reply + admin email notifications asynchronously
          if (env.EMAIL_WEBHOOK_URL?.trim()) {
            const tripIdHint = typeof body.tripId === 'string' ? body.tripId.trim() : '';
            ctx.waitUntil(
              (async () => {
                try {
                  const [replyRecipient, adminEmails] = await Promise.all([
                    comment.replyTo
                      ? getCommentReplyRecipient(db, comment.replyTo.id, authUser.id)
                      : Promise.resolve(null),
                    getAdminCommentSubscriberEmails(db, env, authUser.id),
                  ]);

                  if (!replyRecipient && adminEmails.length === 0) return;

                  let resolvedTripId = tripIdHint;
                  let tripTitle: string | null = null;
                  let dayTitle = 'Bejegyzés';

                  try {
                    const drive = await createDriveClient(env);
                    if (!resolvedTripId) {
                      const cachedTrips = await withEdgeCache(
                        `trips-v2/${env.DRIVE_ROOT_FOLDER_ID}`,
                        DATA_CACHE_TTL_SECONDS,
                        false,
                        ctx,
                        () => buildTrips(drive, env.DRIVE_ROOT_FOLDER_ID)
                      );
                      for (const t of cachedTrips) {
                        const found = t.days.find((d) => d.id === dayId);
                        if (found) {
                          resolvedTripId = t.id;
                          tripTitle = t.title;
                          dayTitle = found.folderName;
                          break;
                        }
                      }
                    }
                    if (resolvedTripId) {
                      const detail = await withEdgeCache(
                        `day/${env.DRIVE_ROOT_FOLDER_ID}/${resolvedTripId}/${dayId}`,
                        DATA_CACHE_TTL_SECONDS,
                        false,
                        ctx,
                        () => buildDayDetail(drive, env.DRIVE_ROOT_FOLDER_ID, resolvedTripId, dayId)
                      );
                      if (detail) {
                        tripTitle = detail.tripTitle;
                        dayTitle = detail.title;
                      }
                    }
                  } catch (err) {
                    console.error('Failed to resolve day title for comment notification:', err);
                  }

                  const postUrl = resolvedTripId
                    ? buildDayPostUrl(env, resolvedTripId, dayId, comment.id)
                    : buildDayPostUrl(env, '', dayId, comment.id);

                  const messages: EmailMessage[] = [];
                  const sentTo = new Set<string>();

                  if (replyRecipient) {
                    sentTo.add(replyRecipient.email);
                    messages.push(
                      buildCommentReplyEmail({
                        to: replyRecipient.email,
                        authorName: comment.userName,
                        tripTitle,
                        dayTitle,
                        originalBody: replyRecipient.body,
                        replyBody: comment.body,
                        url: postUrl,
                      })
                    );
                  }

                  for (const adminEmail of adminEmails) {
                    if (sentTo.has(adminEmail)) continue;
                    sentTo.add(adminEmail);
                    messages.push(
                      buildAdminNewCommentEmail({
                        to: adminEmail,
                        authorName: comment.userName,
                        tripTitle,
                        dayTitle,
                        commentBody: comment.body,
                        url: postUrl,
                      })
                    );
                  }

                  if (messages.length > 0) {
                    await sendEmailsBatch(env, messages);
                  }
                } catch (err) {
                  console.error('Comment notification error:', err);
                }
              })()
            );
          }

          return jsonResponse({ comment }, request, env, 201);
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Érvénytelen hozzászólás.' },
            request,
            env,
            400
          );
        }
      }

      // PATCH / DELETE /api/days/:dayId/comments/:commentId
      const singleCommentMatch = path.match(
        /^\/api\/days\/([A-Za-z0-9_-]+)\/comments\/(\d+)$/
      );
      if (singleCommentMatch) {
        const dayId = singleCommentMatch[1];
        const commentId = Number(singleCommentMatch[2]);

        if (request.method === 'PATCH') {
          const body = (await request.json().catch(() => ({}))) as { body?: string };
          try {
            const updated = await updateDayComment(db, dayId, commentId, authUser, body.body || '');
            if (!updated) {
              return jsonResponse({ error: 'A hozzászólás nem található.' }, request, env, 404);
            }
            return jsonResponse({ comment: updated }, request, env);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Sikertelen szerkesztés.';
            const status = msg.includes('saját') ? 403 : 400;
            return jsonResponse({ error: msg }, request, env, status);
          }
        }

        if (request.method === 'DELETE') {
          const outcome = await deleteDayComment(db, dayId, commentId, authUser);
          if (outcome === 'not_found') {
            return jsonResponse({ error: 'A hozzászólás nem található.' }, request, env, 404);
          }
          if (outcome === 'forbidden') {
            return jsonResponse(
              { error: 'Nincs jogosultságod törölni ezt a hozzászólást.' },
              request,
              env,
              403
            );
          }
          return jsonResponse({ ok: true }, request, env);
        }
      }

      // --- Admin user management & publishing endpoints ---
      if (path.startsWith('/api/admin/')) {
        if (!authUser.isAdmin) {
          return jsonResponse({ error: 'Csak adminisztrátorok számára elérhető.' }, request, env, 403);
        }

        // POST /api/admin/trips/:tripId/days/:dayId/publish
        const publishMatch = path.match(
          /^\/api\/admin\/trips\/([A-Za-z0-9_-]+)\/days\/([A-Za-z0-9_-]+)\/publish$/
        );
        if (publishMatch && request.method === 'POST') {
          const [, tripId, dayId] = publishMatch;
          const existing = await getDayNotification(db, dayId);
          if (existing) {
            return jsonResponse(
              { error: 'Erről a bejegyzésről már ki lett küldve az értesítés.' },
              request,
              env,
              409
            );
          }

          const drive = await createDriveClient(env);
          const day = await withEdgeCache(
            `day/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}/${dayId}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildDayDetail(drive, env.DRIVE_ROOT_FOLDER_ID, tripId, dayId)
          );
          if (!day) {
            return jsonResponse({ error: 'A nap nem található.' }, request, env, 404);
          }

          const postUrl = buildDayPostUrl(env, tripId, dayId);
          const fbMessage = `Új bejegyzés az Útirány Online naplóban!\n${day.tripTitle} — ${day.title}${
            day.date ? ` (${day.date})` : ''
          }`;

          const [fbResult, subscriberEmails] = await Promise.all([
            postToFacebookPage(env, fbMessage, postUrl),
            getNewPostSubscriberEmails(db),
          ]);

          const emailMessages = subscriberEmails.map((to) =>
            buildNewPostEmail({
              to,
              tripTitle: day.tripTitle,
              dayTitle: day.title,
              dayDate: day.date,
              url: postUrl,
            })
          );
          const emailStats = await sendEmailsBatch(env, emailMessages);

          const notification = await recordDayNotification(
            db,
            dayId,
            authUser.id,
            fbResult.postId,
            emailStats.sent
          );

          return jsonResponse(
            {
              notification,
              fbPosted: fbResult.posted,
              fbSkipped: fbResult.skipped,
              fbError: fbResult.error ?? null,
              emailsSent: emailStats.sent,
              emailsFailed: emailStats.failed,
              emailConfigured: Boolean(env.EMAIL_WEBHOOK_URL?.trim()),
            },
            request,
            env
          );
        }

        if (path === '/api/admin/users' && request.method === 'GET') {
          const users = await listManagedUsers(db, env);
          return jsonResponse({ users }, request, env);
        }

        if (path === '/api/admin/users' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as { email?: string };
          try {
            const user = await addManagedUser(db, env, body.email || '');
            return jsonResponse({ user }, request, env, 201);
          } catch (err) {
            return jsonResponse(
              { error: err instanceof Error ? err.message : 'Érvénytelen e-mail cím.' },
              request,
              env,
              400
            );
          }
        }

        const adminUserMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
        if (adminUserMatch) {
          const targetId = Number(adminUserMatch[1]);

          if (request.method === 'PATCH') {
            const body = (await request.json().catch(() => ({}))) as {
              isAllowed?: boolean;
              isAdmin?: boolean;
              dismissRequest?: boolean;
            };
            if (
              typeof body.isAllowed !== 'boolean' &&
              typeof body.isAdmin !== 'boolean' &&
              body.dismissRequest !== true
            ) {
              return jsonResponse({ error: 'Hiányzó módosítandó mező.' }, request, env, 400);
            }
            try {
              const user = await updateManagedUser(db, env, authUser, targetId, body);
              if (!user) {
                return jsonResponse({ error: 'A felhasználó nem található.' }, request, env, 404);
              }
              return jsonResponse({ user }, request, env);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Sikertelen módosítás.';
              const status = msg.includes('főadminisztrátor') ? 403 : 400;
              return jsonResponse({ error: msg }, request, env, status);
            }
          }

          if (request.method === 'DELETE') {
            try {
              const deleted = await deleteManagedUser(db, env, authUser, targetId);
              if (!deleted) {
                return jsonResponse({ error: 'A felhasználó nem található.' }, request, env, 404);
              }
              return jsonResponse({ ok: true }, request, env);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'Sikertelen törlés.';
              const status = msg.includes('főadminisztrátor') ? 403 : 400;
              return jsonResponse({ error: msg }, request, env, status);
            }
          }
        }

        return jsonResponse({ error: 'Nem található admin végpont.' }, request, env, 404);
      }

      // --- Google Drive read-only endpoints ---
      const drive = await createDriveClient(env);

      // Current user's own comments with trip/day context
      if (path === '/api/me/comments' && request.method === 'GET') {
        const [rawComments, cachedTrips] = await Promise.all([
          getUserComments(db, authUser.id),
          withEdgeCache(
            `trips-v2/${env.DRIVE_ROOT_FOLDER_ID}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTrips(drive, env.DRIVE_ROOT_FOLDER_ID)
          ),
        ]);

        const dayLookup = new Map<
          string,
          { tripId: string; tripTitle: string; dayTitle: string }
        >();
        for (const t of cachedTrips) {
          for (const d of t.days) {
            dayLookup.set(d.id, {
              tripId: t.id,
              tripTitle: t.title,
              dayTitle: d.folderName,
            });
          }
        }

        // Enrich with parsed day titles for trips referenced by the user's comments
        const relevantTripIds = new Set<string>();
        for (const c of rawComments) {
          const info = dayLookup.get(c.dayId);
          if (info) relevantTripIds.add(info.tripId);
        }

        await Promise.all(
          Array.from(relevantTripIds).map(async (tripId) => {
            const detail = await withEdgeCache(
              `trip/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}`,
              DATA_CACHE_TTL_SECONDS,
              bypassCache,
              ctx,
              () => buildTripDetail(drive, env.DRIVE_ROOT_FOLDER_ID, tripId)
            );
            if (!detail) return;
            for (const d of detail.days) {
              dayLookup.set(d.id, {
                tripId: detail.id,
                tripTitle: detail.title,
                dayTitle: d.title,
              });
            }
          })
        );

        const comments: UserCommentItem[] = rawComments.map((c) => {
          const loc = dayLookup.get(c.dayId);
          return {
            id: c.id,
            dayId: c.dayId,
            tripId: loc?.tripId ?? null,
            tripTitle: loc?.tripTitle ?? null,
            dayTitle: loc?.dayTitle ?? null,
            body: c.body,
            replyTo: c.replyTo,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
          };
        });

        return jsonResponse({ comments }, request, env);
      }

      // List trips
      if (path === '/api/trips' && request.method === 'GET') {
        const [cachedTrips, seenDayIds] = await Promise.all([
          withEdgeCache(
            `trips-v2/${env.DRIVE_ROOT_FOLDER_ID}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTrips(drive, env.DRIVE_ROOT_FOLDER_ID)
          ),
          authUser.isAdmin ? Promise.resolve(new Set<string>()) : getUserSeenDayIds(db, authUser.id),
        ]);

        const trips: TripSummary[] = cachedTrips.map(({ days, ...trip }) => ({
          ...trip,
          seen:
            !authUser.isAdmin &&
            days.length > 0 &&
            days.every((d) => seenDayIds.has(d.id)),
        }));

        return jsonResponse({ trips }, request, env);
      }

      // Single trip with days
      const tripMatch = path.match(/^\/api\/trips\/([A-Za-z0-9_-]+)$/);
      if (tripMatch && request.method === 'GET') {
        const tripId = tripMatch[1];
        const [trip, seenDayIds] = await Promise.all([
          withEdgeCache(
            `trip/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTripDetail(drive, env.DRIVE_ROOT_FOLDER_ID, tripId)
          ),
          authUser.isAdmin ? Promise.resolve(new Set<string>()) : getUserSeenDayIds(db, authUser.id),
        ]);
        if (!trip) {
          return jsonResponse({ error: 'Az utazás nem található.' }, request, env, 404);
        }
        return jsonResponse(
          {
            ...trip,
            days: trip.days.map((d) => ({
              ...d,
              seen: !authUser.isAdmin && seenDayIds.has(d.id),
            })),
          },
          request,
          env
        );
      }

      // Single day with parsed text + photos
      const dayMatch = path.match(/^\/api\/trips\/([A-Za-z0-9_-]+)\/days\/([A-Za-z0-9_-]+)$/);
      if (dayMatch && request.method === 'GET') {
        const [, tripId, dayId] = dayMatch;
        const day = await withEdgeCache(
          `day/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}/${dayId}`,
          DATA_CACHE_TTL_SECONDS,
          bypassCache,
          ctx,
          () => buildDayDetail(drive, env.DRIVE_ROOT_FOLDER_ID, tripId, dayId)
        );
        if (!day) {
          return jsonResponse({ error: 'A nap nem található.' }, request, env, 404);
        }
        return jsonResponse(day, request, env);
      }

      return jsonResponse({ error: 'Nem található végpont.' }, request, env, 404);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ismeretlen szerverhiba';
      console.error('Worker error:', err);
      return jsonResponse({ error: message }, request, env, 500);
    }
  },
};
