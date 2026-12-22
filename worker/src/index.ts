import { parseDayText } from '../../shared/parser';
import {
  parseAllowedEmails,
  signJwt,
  verifyGoogleIdToken,
  verifyJwt,
  type SessionClaims,
} from './auth';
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
  DayDetail,
  DaySummary,
  DriveFile,
  Env,
  MediaRef,
  PhotoItem,
  TripSummary,
} from './types';

const DATA_CACHE_TTL_SECONDS = 120; // 2 minutes for Drive listings & .txt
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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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

async function getAllowedEmailSet(
  env: Env,
  drive: DriveClient,
  bypassCache: boolean,
  ctx: ExecutionContext
): Promise<Set<string>> {
  const emails = await withEdgeCache<string[]>(
    `allowlist/${env.DRIVE_ROOT_FOLDER_ID}`,
    DATA_CACHE_TTL_SECONDS,
    bypassCache,
    ctx,
    async () => {
      const set = new Set<string>();
      for (const raw of (env.ADMIN_EMAILS || '').split(',')) {
        const email = raw.trim().toLowerCase();
        if (email && email.includes('@')) set.add(email);
      }

      const rootFiles = await drive.listChildren(env.DRIVE_ROOT_FOLDER_ID, false);
      const allowFile = rootFiles.find((f) => {
        if (isFolder(f) || !isTextPostFile(f)) return false;
        const name = f.name.toLowerCase();
        return name === 'allowed_users.txt' || name === 'allowed_users';
      });
      if (allowFile) {
        const content = await drive.getFileText(allowFile);
        for (const email of parseAllowedEmails(content)) {
          set.add(email);
        }
      }
      return Array.from(set);
    }
  );
  return new Set(emails);
}

async function requireSession(request: Request, env: Env): Promise<SessionClaims | null> {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  return verifyJwt(token, env.SESSION_SECRET, 'session');
}

function resolveDayCover(
  coverName: string | null,
  sortedPhotos: DriveFile[]
): MediaRef | null {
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

async function buildTrips(drive: DriveClient, rootFolderId: string): Promise<TripSummary[]> {
  const tripFolders = (await drive.listChildren(rootFolderId, true)).sort((a, b) =>
    compareHuNatural(b.name, a.name)
  );

  const trips = await Promise.all(
    tripFolders.map(async (folder): Promise<TripSummary> => {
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

        const user = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
        const drive = await createDriveClient(env);
        const allowed = await getAllowedEmailSet(env, drive, true, ctx);

        if (!allowed.has(user.email.toLowerCase())) {
          return jsonResponse(
            { error: 'Ez a Google-fiók nincs jogosultsággal ellátva az oldal megtekintéséhez.' },
            request,
            env,
            403
          );
        }

        const [token, mediaToken] = await Promise.all([
          signJwt({ ...user, scope: 'session' }, env.SESSION_SECRET, SESSION_TTL_SECONDS),
          signJwt({ ...user, scope: 'media' }, env.SESSION_SECRET, MEDIA_TOKEN_TTL_SECONDS),
        ]);

        return jsonResponse({ token, mediaToken, user }, request, env);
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

      // All remaining endpoints require a valid session token
      const session = await requireSession(request, env);
      if (!session) {
        return jsonResponse({ error: 'Bejelentkezés szükséges.' }, request, env, 401);
      }

      const drive = await createDriveClient(env);
      const allowed = await getAllowedEmailSet(env, drive, bypassCache, ctx);
      if (!allowed.has(session.email.toLowerCase())) {
        return jsonResponse(
          { error: 'A jogosultságod visszavonásra került.' },
          request,
          env,
          403
        );
      }

      // Session info + refreshed media token
      if (path === '/api/auth/me' && request.method === 'GET') {
        const user = {
          email: session.email,
          name: session.name,
          picture: session.picture,
        };
        const mediaToken = await signJwt(
          { ...user, scope: 'media' },
          env.SESSION_SECRET,
          MEDIA_TOKEN_TTL_SECONDS
        );
        return jsonResponse({ user, mediaToken }, request, env);
      }

      // List trips
      if (path === '/api/trips' && request.method === 'GET') {
        const trips = await withEdgeCache(
          `trips/${env.DRIVE_ROOT_FOLDER_ID}`,
          DATA_CACHE_TTL_SECONDS,
          bypassCache,
          ctx,
          () => buildTrips(drive, env.DRIVE_ROOT_FOLDER_ID)
        );
        return jsonResponse({ trips }, request, env);
      }

      // Single trip with days
      const tripMatch = path.match(/^\/api\/trips\/([A-Za-z0-9_-]+)$/);
      if (tripMatch && request.method === 'GET') {
        const tripId = tripMatch[1];
        const trip = await withEdgeCache(
          `trip/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}`,
          DATA_CACHE_TTL_SECONDS,
          bypassCache,
          ctx,
          () => buildTripDetail(drive, env.DRIVE_ROOT_FOLDER_ID, tripId)
        );
        if (!trip) {
          return jsonResponse({ error: 'Az utazás nem található.' }, request, env, 404);
        }
        return jsonResponse(trip, request, env);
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
