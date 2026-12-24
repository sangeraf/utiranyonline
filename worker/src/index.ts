import { parseDayText, parseTripText, type ParsedTripMeta } from '../../shared/parser';
import {
  signJwt,
  verifyGoogleIdToken,
  verifyJwt,
  type SessionClaims,
} from './auth';
import {
  addManagedUser,
  AuthActionError,
  countPendingRequests,
  createAccessRequest,
  createDayComment,
  createPasswordResetToken,
  deleteDayComment,
  deleteManagedUser,
  deletePushSubscription,
  deletePushSubscriptionsByEndpoints,
  deleteSelfAccount,
  ensureUserOnLogin,
  getAdminCommentSubscriberEmails,
  getAllAdminEmails,
  getAllAllowedPushSubscriptions,
  getAuthorizedUser,
  getCachedDayMetaMap,
  getCachedTripMetaMap,
  getCommentReplyRecipient,
  getDayNotification,
  getDaySocial,
  getNewPostSubscriberEmails,
  getUserComments,
  getUserPushSubscriptions,
  getUserSeenDayIds,
  hasPendingAccessRequest,
  linkGoogleAccount,
  listManagedUsers,
  loginWithPassword,
  recordDayNotification,
  registerWithPassword,
  resetPasswordWithToken,
  toggleDayLike,
  unlinkGoogleAccount,
  updateDayComment,
  updateManagedUser,
  updateUserNotificationPrefs,
  updateUserPassword,
  updateUserProfile,
  upsertCachedDayMeta,
  upsertCachedTripMeta,
  upsertPushSubscription,
  verifyUserGoogleIdentity,
  verifyUserPasswordById,
  type CachedDayMetaRow,
  type CachedTripMetaRow,
} from './db';
import {
  buildAccountUrl,
  buildAdminNewCommentEmail,
  buildAdminPendingRegistrationEmail,
  buildAdminUsersUrl,
  buildCommentReplyEmail,
  buildDayPostUrl,
  buildNewPostEmail,
  buildPasswordResetEmail,
  buildPasswordResetUrl,
  getSiteBaseUrl,
  postToFacebookPage,
  sendEmailsBatch,
  sendEmailViaWebhook,
  type EmailMessage,
} from './notifications';
import { isWebPushConfigured, sendWebPushBatch } from './webpush';
import {
  compareHuNatural,
  DriveClient,
  getServiceAccountAccessToken,
  isCoverImage,
  isFolder,
  isImageFile,
  isMediaFile,
  isTextPostFile,
  isVideoFile,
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
    username: user.username,
    name: user.name,
    picture: user.picture,
    hasPassword: user.hasPassword,
    hasGoogle: user.hasGoogle,
    googleEmail: user.googleEmail,
    isAdmin: user.isAdmin,
    isSuperAdmin: user.isSuperAdmin,
    notifyNewPosts: user.notifyNewPosts,
    notifyCommentReplies: user.notifyCommentReplies,
    notifyAllComments: user.notifyAllComments,
    notifyAccessRequests: user.notifyAccessRequests,
    pendingRequestsCount,
  };
}

async function issueAuthResponsePayload(authUser: AuthUser, db: D1Database, env: Env) {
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
  return {
    token,
    mediaToken,
    user: serializeAuthUser(authUser, pendingRequestsCount),
  };
}

function scheduleAdminPendingRegistrationEmails(
  db: D1Database,
  env: Env,
  ctx: ExecutionContext,
  requesterName: string,
  requesterEmail: string
) {
  if (!env.EMAIL_WEBHOOK_URL?.trim()) return;
  ctx.waitUntil(
    (async () => {
      try {
        const adminEmails = await getAllAdminEmails(db, env);
        if (adminEmails.length === 0) return;
        const adminUrl = buildAdminUsersUrl(env);
        const accountUrl = buildAccountUrl(env);
        const messages = adminEmails.map((to) =>
          buildAdminPendingRegistrationEmail({
            to,
            requesterName,
            requesterEmail,
            adminUrl,
            accountUrl,
          })
        );
        await sendEmailsBatch(env, messages);
      } catch (err) {
        console.error('Pending registration admin notification error:', err);
      }
    })()
  );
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
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length',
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
  const mediaFiles = sortPhotos(files.filter((f) => !isFolder(f) && isMediaFile(f)));
  const imageFiles = mediaFiles.filter(isImageFile);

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
    photoCount: mediaFiles.length,
    cover: resolveDayCover(coverName, imageFiles.length > 0 ? imageFiles : mediaFiles),
  };
}

const MAX_FRESH_META_FETCHES = 25;

const EMPTY_TRIP_META: ParsedTripMeta = {
  title: null,
  date: null,
  passengers: null,
  cover: null,
  isPastTrip: false,
};

function tripMetaFromCacheRow(row: CachedTripMetaRow): ParsedTripMeta {
  return {
    title: row.title,
    date: row.date,
    passengers: row.passengers,
    cover: row.coverName,
    isPastTrip: row.isPastTrip,
  };
}

async function readTripMetaCached(
  drive: DriveClient,
  db: D1Database,
  tripId: string,
  tripChildren: DriveFile[],
  cachedMap?: Map<string, CachedTripMetaRow>
): Promise<ParsedTripMeta> {
  const txtFile = tripChildren.find((f) => !isFolder(f) && isTextPostFile(f));
  if (!txtFile) return EMPTY_TRIP_META;

  const modTime = txtFile.modifiedTime || txtFile.md5Checksum || '1';
  const existing = cachedMap?.get(tripId);
  if (existing && existing.metaFileId === txtFile.id && existing.metaModifiedTime === modTime) {
    return tripMetaFromCacheRow(existing);
  }

  try {
    const raw = await drive.getFileText(txtFile);
    const parsed = parseTripText(raw);
    await upsertCachedTripMeta(db, [
      {
        tripId,
        metaFileId: txtFile.id,
        metaModifiedTime: modTime,
        title: parsed.title,
        date: parsed.date,
        passengers: parsed.passengers,
        coverName: parsed.cover,
        isPastTrip: parsed.isPastTrip,
      },
    ]);
    return parsed;
  } catch {
    return existing ? tripMetaFromCacheRow(existing) : EMPTY_TRIP_META;
  }
}

function parseCoverTarget(coverName: string): { normalized: string; basename: string } | null {
  const normalized = coverName.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (!normalized) return null;
  const basename = normalized.includes('/') ? normalized.split('/').pop() || normalized : normalized;
  return { normalized, basename };
}

function matchCoverInFiles(
  coverName: string,
  tripChildren: DriveFile[],
  dayFolders: DriveFile[],
  dayFilesMap: Map<string, DriveFile[]>
): MediaRef | null {
  const parsed = parseCoverTarget(coverName);
  if (!parsed) return null;
  const { normalized, basename } = parsed;

  const directMatch = tripChildren.find(
    (f) => !isFolder(f) && isMediaFile(f) && f.name.trim().toLowerCase() === basename
  );
  if (directMatch) {
    return { id: directMatch.id, v: mediaVersion(directMatch) };
  }

  if (dayFolders.length === 0) return null;

  if (normalized.includes('/')) {
    for (const folder of dayFolders) {
      const files = dayFilesMap.get(folder.id) || [];
      const folderPrefix = `${folder.name.trim().toLowerCase()}/`;
      for (const f of files) {
        if (isFolder(f) || !isMediaFile(f)) continue;
        if (`${folderPrefix}${f.name.trim().toLowerCase()}` === normalized) {
          return { id: f.id, v: mediaVersion(f) };
        }
      }
    }
  }

  for (const folder of dayFolders) {
    const files = dayFilesMap.get(folder.id) || [];
    const match = files.find(
      (f) => !isFolder(f) && isMediaFile(f) && f.name.trim().toLowerCase() === basename
    );
    if (match) {
      return { id: match.id, v: mediaVersion(match) };
    }
  }

  return null;
}

function matchCoverFromNamedResults(
  coverName: string,
  dayFolders: DriveFile[],
  namedFiles: DriveFile[]
): MediaRef | null {
  const parsed = parseCoverTarget(coverName);
  if (!parsed || dayFolders.length === 0 || namedFiles.length === 0) return null;
  const { normalized, basename } = parsed;

  const folderById = new Map<string, DriveFile>();
  for (const df of dayFolders) {
    folderById.set(df.id, df);
  }

  if (normalized.includes('/')) {
    for (const f of namedFiles) {
      if (!isMediaFile(f) || f.name.trim().toLowerCase() !== basename) continue;
      for (const pid of f.parents || []) {
        const folder = folderById.get(pid);
        if (folder && `${folder.name.trim().toLowerCase()}/${basename}` === normalized) {
          return { id: f.id, v: mediaVersion(f) };
        }
      }
    }
  }

  for (const f of namedFiles) {
    if (!isMediaFile(f) || f.name.trim().toLowerCase() !== basename) continue;
    for (const pid of f.parents || []) {
      if (folderById.has(pid)) {
        return { id: f.id, v: mediaVersion(f) };
      }
    }
  }

  return null;
}

async function buildTrips(
  drive: DriveClient,
  db: D1Database,
  rootFolderId: string
): Promise<CachedTripEntry[]> {
  const [tripFoldersRaw, cachedMetaMap] = await Promise.all([
    drive.listChildren(rootFolderId, true),
    getCachedTripMetaMap(db),
  ]);
  const tripFolders = tripFoldersRaw.sort((a, b) => compareHuNatural(b.name, a.name));
  if (tripFolders.length === 0) return [];

  // Batched Drive call(s) for all trip folders' direct children (40 trips per call -> 3 calls for 100 trips)
  const tripChildrenMap = await drive.listChildrenOfParents(tripFolders.map((f) => f.id));

  // Resolve trip metadata: hit D1 cache for unchanged docs, fetch at most MAX_FRESH_META_FETCHES per request
  const tripMetas: ParsedTripMeta[] = new Array(tripFolders.length).fill(EMPTY_TRIP_META);
  const toFetch: Array<{ index: number; tripId: string; txtFile: DriveFile; modTime: string }> = [];

  for (let i = 0; i < tripFolders.length; i++) {
    const folder = tripFolders[i];
    const children = tripChildrenMap.get(folder.id) || [];
    const txtFile = children.find((f) => !isFolder(f) && isTextPostFile(f));
    if (!txtFile) continue;

    const modTime = txtFile.modifiedTime || txtFile.md5Checksum || '1';
    const cached = cachedMetaMap.get(folder.id);
    if (cached && cached.metaFileId === txtFile.id && cached.metaModifiedTime === modTime) {
      tripMetas[i] = tripMetaFromCacheRow(cached);
    } else if (toFetch.length < MAX_FRESH_META_FETCHES) {
      toFetch.push({ index: i, tripId: folder.id, txtFile, modTime });
    } else if (cached) {
      tripMetas[i] = tripMetaFromCacheRow(cached);
    }
  }

  if (toFetch.length > 0) {
    const rowsToSave: CachedTripMetaRow[] = [];
    await Promise.all(
      toFetch.map(async ({ index, tripId, txtFile, modTime }) => {
        try {
          const raw = await drive.getFileText(txtFile);
          const parsed = parseTripText(raw);
          tripMetas[index] = parsed;
          rowsToSave.push({
            tripId,
            metaFileId: txtFile.id,
            metaModifiedTime: modTime,
            title: parsed.title,
            date: parsed.date,
            passengers: parsed.passengers,
            coverName: parsed.cover,
            isPastTrip: parsed.isPastTrip,
          });
        } catch {
          // Keep EMPTY_TRIP_META fallback
        }
      })
    );
    if (rowsToSave.length > 0) {
      await upsertCachedTripMeta(db, rowsToSave);
    }
  }

  // Collect custom `Borító:` basenames (for fast `name = '...'` Drive lookup) & fallback first-day IDs
  const coverBasenamesToFind: string[] = [];
  const fallbackFirstDayIds: string[] = [];

  const prepared = tripFolders.map((folder, i) => {
    const children = tripChildrenMap.get(folder.id) || [];
    const dayFolders = children
      .filter(isFolder)
      .sort((a, b) => compareHuNatural(a.name, b.name));
    const tripMeta = tripMetas[i];
    const explicitCover = children.find((f) => !isFolder(f) && isCoverImage(f));

    let directCover: MediaRef | null = null;
    if (tripMeta.cover) {
      directCover = matchCoverInFiles(tripMeta.cover, children, [], new Map());
      if (!directCover && dayFolders.length > 0) {
        const parsed = parseCoverTarget(tripMeta.cover);
        if (parsed) {
          coverBasenamesToFind.push(parsed.basename);
        }
      }
    }
    if (!directCover && !explicitCover && dayFolders.length > 0) {
      fallbackFirstDayIds.push(dayFolders[0].id);
    }

    return { folder, children, dayFolders, tripMeta, explicitCover, directCover };
  });

  // Run `name = '...'` cover lookup (1-4 calls for 100 trips) & fallback first-day listing in parallel
  const [namedCoverFiles, firstDayFilesMap] = await Promise.all([
    coverBasenamesToFind.length > 0
      ? drive.findFilesByNames(coverBasenamesToFind)
      : Promise.resolve([] as DriveFile[]),
    fallbackFirstDayIds.length > 0
      ? drive.listChildrenOfParents(fallbackFirstDayIds, { excludeFolders: true })
      : Promise.resolve(new Map<string, DriveFile[]>()),
  ]);

  return prepared.map(({ folder, dayFolders, tripMeta, explicitCover, directCover }) => {
    let cover: MediaRef | null = directCover;
    if (!cover && tripMeta.cover) {
      cover = matchCoverFromNamedResults(tripMeta.cover, dayFolders, namedCoverFiles);
    }
    if (!cover && explicitCover) {
      cover = { id: explicitCover.id, v: mediaVersion(explicitCover) };
    }
    if (!cover && dayFolders.length > 0) {
      const firstFiles = firstDayFilesMap.get(dayFolders[0].id) || [];
      const mediaFiles = sortPhotos(firstFiles.filter((f) => !isFolder(f) && isMediaFile(f)));
      const imageFiles = mediaFiles.filter(isImageFile);
      cover = resolveDayCover(null, imageFiles.length > 0 ? imageFiles : mediaFiles);
    }

    return {
      id: folder.id,
      title: tripMeta.title || folder.name,
      date: tripMeta.date,
      passengers: tripMeta.passengers,
      isPastTrip: tripMeta.isPastTrip,
      dayCount: dayFolders.length,
      cover,
      days: dayFolders.map((d) => ({ id: d.id, folderName: d.name })),
    };
  });
}

async function getVerifiedTripFolder(
  drive: DriveClient,
  rootFolderId: string,
  tripId: string
): Promise<DriveFile | null> {
  try {
    const meta = await drive.getFileMeta(tripId);
    if (!isFolder(meta)) return null;
    if (meta.parents && meta.parents.includes(rootFolderId)) {
      return meta;
    }
  } catch {
    return null;
  }
  return null;
}

async function buildTripDetail(
  drive: DriveClient,
  db: D1Database,
  rootFolderId: string,
  tripId: string
): Promise<{
  id: string;
  title: string;
  date: string | null;
  passengers: string | null;
  isPastTrip: boolean;
  cover: MediaRef | null;
  days: DaySummary[];
} | null> {
  const [tripFolder, cachedTripMetaMap] = await Promise.all([
    getVerifiedTripFolder(drive, rootFolderId, tripId),
    getCachedTripMetaMap(db),
  ]);
  if (!tripFolder) return null;

  const children = await drive.listChildren(tripFolder.id, false);
  const tripMeta = await readTripMetaCached(drive, db, tripFolder.id, children, cachedTripMetaMap);
  const explicitCover = children.find((f) => !isFolder(f) && isCoverImage(f));
  const dayFolders = children
    .filter(isFolder)
    .sort((a, b) => compareHuNatural(a.name, b.name));

  // 1 batched Drive call for all day subfolders in this trip + 1 D1 query for cached day metadata
  const dayIds = dayFolders.map((df) => df.id);
  const [dayFilesMap, cachedDayMetaMap] = await Promise.all([
    drive.listChildrenOfParents(dayIds, { excludeFolders: true }),
    getCachedDayMetaMap(db, dayIds),
  ]);

  const toFetchDays: Array<{ index: number; dayId: string; txtFile: DriveFile; modTime: string }> =
    [];
  const dayMetaResolved: Array<{
    title: string | null;
    date: string | null;
    coverName: string | null;
  }> = new Array(dayFolders.length).fill(null).map(() => ({
    title: null,
    date: null,
    coverName: null,
  }));

  for (let i = 0; i < dayFolders.length; i++) {
    const df = dayFolders[i];
    const files = dayFilesMap.get(df.id) || [];
    const txtFile = files.find((f) => !isFolder(f) && isTextPostFile(f));
    if (!txtFile) continue;

    const modTime = txtFile.modifiedTime || txtFile.md5Checksum || '1';
    const cached = cachedDayMetaMap.get(df.id);
    if (cached && cached.txtFileId === txtFile.id && cached.txtModifiedTime === modTime) {
      dayMetaResolved[i] = {
        title: cached.title,
        date: cached.date,
        coverName: cached.coverName,
      };
    } else if (toFetchDays.length < MAX_FRESH_META_FETCHES) {
      toFetchDays.push({ index: i, dayId: df.id, txtFile, modTime });
    } else if (cached) {
      dayMetaResolved[i] = {
        title: cached.title,
        date: cached.date,
        coverName: cached.coverName,
      };
    }
  }

  if (toFetchDays.length > 0) {
    const rowsToSave: CachedDayMetaRow[] = [];
    await Promise.all(
      toFetchDays.map(async ({ index, dayId, txtFile, modTime }) => {
        try {
          const raw = await drive.getFileText(txtFile);
          const parsed = parseDayText(raw);
          dayMetaResolved[index] = {
            title: parsed.title,
            date: parsed.date,
            coverName: parsed.cover,
          };
          rowsToSave.push({
            dayId,
            txtFileId: txtFile.id,
            txtModifiedTime: modTime,
            title: parsed.title,
            date: parsed.date,
            coverName: parsed.cover,
          });
        } catch {
          // Keep folder name fallback
        }
      })
    );
    if (rowsToSave.length > 0) {
      await upsertCachedDayMeta(db, rowsToSave);
    }
  }

  const days: DaySummary[] = dayFolders.map((df, i) => {
    const files = dayFilesMap.get(df.id) || [];
    const mediaFiles = sortPhotos(files.filter((f) => !isFolder(f) && isMediaFile(f)));
    const imageFiles = mediaFiles.filter(isImageFile);
    const meta = dayMetaResolved[i];

    return {
      id: df.id,
      folderName: df.name,
      title: meta.title || df.name,
      date: meta.date,
      photoCount: mediaFiles.length,
      cover: resolveDayCover(meta.coverName, imageFiles.length > 0 ? imageFiles : mediaFiles),
    };
  });

  let cover: MediaRef | null = null;
  if (tripMeta.cover) {
    cover = matchCoverInFiles(tripMeta.cover, children, dayFolders, dayFilesMap);
  }
  if (!cover && explicitCover) {
    cover = { id: explicitCover.id, v: mediaVersion(explicitCover) };
  }
  if (!cover) {
    cover = days[0]?.cover ?? null;
  }

  return {
    id: tripFolder.id,
    title: tripMeta.title || tripFolder.name,
    date: tripMeta.date,
    passengers: tripMeta.passengers,
    isPastTrip: tripMeta.isPastTrip,
    cover,
    days,
  };
}

async function buildDayDetail(
  drive: DriveClient,
  db: D1Database,
  rootFolderId: string,
  tripId: string,
  dayId: string
): Promise<DayDetail | null> {
  const [tripFolder, cachedTripMetaMap] = await Promise.all([
    getVerifiedTripFolder(drive, rootFolderId, tripId),
    getCachedTripMetaMap(db),
  ]);
  if (!tripFolder) return null;

  const tripChildren = await drive.listChildren(tripFolder.id, false);
  const tripMeta = await readTripMetaCached(drive, db, tripFolder.id, tripChildren, cachedTripMetaMap);
  const dayFolders = tripChildren
    .filter(isFolder)
    .sort((a, b) => compareHuNatural(a.name, b.name));
  const dayIndex = dayFolders.findIndex((f) => f.id === dayId);
  if (dayIndex === -1) return null;

  const dayFolder = dayFolders[dayIndex];
  const files = await drive.listChildren(dayFolder.id, false);
  const txtFile = files.find((f) => !isFolder(f) && isTextPostFile(f));
  const sortedMedia = sortPhotos(files.filter((f) => !isFolder(f) && isMediaFile(f)));
  const imageFiles = sortedMedia.filter(isImageFile);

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

  const photos: PhotoItem[] = sortedMedia.map((p) => {
    const video = isVideoFile(p);
    const durationNum = p.videoMediaMetadata?.durationMillis
      ? Number(p.videoMediaMetadata.durationMillis)
      : null;
    const rawW = video
      ? (p.videoMediaMetadata?.width ?? null)
      : (p.imageMediaMetadata?.width ?? null);
    const rawH = video
      ? (p.videoMediaMetadata?.height ?? null)
      : (p.imageMediaMetadata?.height ?? null);
    const rot = video ? 0 : (p.imageMediaMetadata?.rotation ?? 0);
    const swapped = rot === 1 || rot === 3;
    return {
      id: p.id,
      name: p.name,
      type: video ? 'video' : 'image',
      durationMs: durationNum !== null && Number.isFinite(durationNum) ? durationNum : null,
      caption: p.description?.trim() || null,
      takenAt: p.imageMediaMetadata?.time || null,
      width: swapped ? rawH : rawW,
      height: swapped ? rawW : rawH,
      v: mediaVersion(p),
    };
  });

  const prevFolder = dayIndex > 0 ? dayFolders[dayIndex - 1] : null;
  const nextFolder = dayIndex < dayFolders.length - 1 ? dayFolders[dayIndex + 1] : null;

  const resolveAdjacentDay = async (folder: DriveFile | null) => {
    if (!folder) return null;
    try {
      const adjFiles = await drive.listChildren(folder.id, false);
      const adjTxt = adjFiles.find((f) => !isFolder(f) && isTextPostFile(f));
      if (adjTxt) {
        const raw = await drive.getFileText(adjTxt);
        const parsed = parseDayText(raw);
        return {
          id: folder.id,
          title: parsed.title || folder.name,
          date: parsed.date || null,
        };
      }
    } catch {
      // Fall back to folder name if reading adjacent post text fails.
    }
    return { id: folder.id, title: folder.name, date: null };
  };

  const [prevDay, nextDay] = await Promise.all([
    resolveAdjacentDay(prevFolder),
    resolveAdjacentDay(nextFolder),
  ]);

  return {
    id: dayFolder.id,
    tripId: tripFolder.id,
    tripTitle: tripMeta.title || tripFolder.name,
    tripIsPast: tripMeta.isPastTrip,
    folderName: dayFolder.name,
    title,
    date,
    html,
    cover: resolveDayCover(coverName, imageFiles.length > 0 ? imageFiles : sortedMedia),
    photos,
    prevDay,
    nextDay,
  };
}

function verifyAddonSecret(request: Request, env: Env): boolean {
  const expected = env.ADDON_API_SECRET?.trim();
  if (!expected) return false;
  const auth = request.headers.get('Authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const headerSecret = request.headers.get('X-Addon-Secret')?.trim() || '';
  const provided = bearer || headerSecret;
  if (!provided || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}

async function executeDayPublish(
  db: D1Database,
  env: Env,
  ctx: ExecutionContext,
  tripId: string,
  dayId: string,
  publishedBy: number | null,
  bypassCache: boolean
): Promise<
  | { status: 409 | 404 | 403; error: string }
  | {
      status: 200;
      payload: {
        notification: Awaited<ReturnType<typeof recordDayNotification>>;
        fbPosted: boolean;
        fbSkipped: boolean;
        fbError: string | null;
        emailsSent: number;
        emailsFailed: number;
        emailConfigured: boolean;
        pushSent: number;
        pushFailed: number;
        pushConfigured: boolean;
      };
    }
> {
  const existing = await getDayNotification(db, dayId);
  if (existing) {
    return { status: 409, error: 'Erről a bejegyzésről már ki lett küldve az értesítés.' };
  }

  const drive = await createDriveClient(env);
  const day = await withEdgeCache(
    `day-v2/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}/${dayId}`,
    DATA_CACHE_TTL_SECONDS,
    bypassCache,
    ctx,
    () => buildDayDetail(drive, db, env.DRIVE_ROOT_FOLDER_ID, tripId, dayId)
  );
  if (!day) {
    return { status: 404, error: 'A nap nem található.' };
  }
  if (day.tripIsPast) {
    return { status: 403, error: 'Múltbeli utazás bejegyzéseiről nem küldhető értesítés.' };
  }

  const postUrl = buildDayPostUrl(env, tripId, dayId);
  const fbMessage = `Új bejegyzés az Útirány Online naplóban!\n${day.tripTitle} — ${day.title}${
    day.date ? ` (${day.date})` : ''
  }`;

  const [fbResult, subscriberEmails, pushSubs] = await Promise.all([
    postToFacebookPage(env, fbMessage, postUrl),
    getNewPostSubscriberEmails(db),
    isWebPushConfigured(env) ? getAllAllowedPushSubscriptions(db) : Promise.resolve([]),
  ]);

  const accountUrl = buildAccountUrl(env);
  const emailMessages = subscriberEmails.map((to) =>
    buildNewPostEmail({
      to,
      tripTitle: day.tripTitle,
      dayTitle: day.title,
      dayDate: day.date,
      url: postUrl,
      accountUrl,
    })
  );
  const iconUrl = `${getSiteBaseUrl(env)}icon-192.png`;
  const [emailStats, pushStats] = await Promise.all([
    sendEmailsBatch(env, emailMessages),
    sendWebPushBatch(env, pushSubs, {
      title: `Új bejegyzés: ${day.tripTitle}`,
      body: `${day.title}${day.date ? ` (${day.date})` : ''}`,
      url: postUrl,
      icon: iconUrl,
      tag: `post-${dayId}`,
    }),
  ]);

  if (pushStats.expiredEndpoints.length > 0) {
    ctx.waitUntil(deletePushSubscriptionsByEndpoints(db, pushStats.expiredEndpoints));
  }

  const notification = await recordDayNotification(
    db,
    dayId,
    publishedBy,
    fbResult.postId,
    emailStats.sent
  );

  return {
    status: 200,
    payload: {
      notification,
      fbPosted: fbResult.posted,
      fbSkipped: fbResult.skipped,
      fbError: fbResult.error ?? null,
      emailsSent: emailStats.sent,
      emailsFailed: emailStats.failed,
      emailConfigured: Boolean(env.EMAIL_WEBHOOK_URL?.trim()),
      pushSent: pushStats.sent,
      pushFailed: pushStats.failed,
      pushConfigured: isWebPushConfigured(env),
    },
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

      // Google Drive Workspace Add-on endpoints (authenticated via ADDON_API_SECRET)
      if (path.startsWith('/api/addon/')) {
        if (!env.ADDON_API_SECRET?.trim()) {
          return jsonResponse(
            { error: 'Az ADDON_API_SECRET nincs beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        if (!verifyAddonSecret(request, env)) {
          return jsonResponse({ error: 'Érvénytelen Add-on kulcs.' }, request, env, 401);
        }
        const db = requireDb(env);

        const statusMatch = path.match(/^\/api\/addon\/days\/([A-Za-z0-9_-]+)\/status$/);
        if (statusMatch && request.method === 'GET') {
          const notification = await getDayNotification(db, statusMatch[1]);
          return jsonResponse(
            { published: Boolean(notification), notification },
            request,
            env
          );
        }

        const addonPublishMatch = path.match(
          /^\/api\/addon\/trips\/([A-Za-z0-9_-]+)\/days\/([A-Za-z0-9_-]+)\/publish$/
        );
        if (addonPublishMatch && request.method === 'POST') {
          const [, tripId, dayId] = addonPublishMatch;
          const result = await executeDayPublish(db, env, ctx, tripId, dayId, null, true);
          if (result.status !== 200) {
            return jsonResponse({ error: result.error }, request, env, result.status);
          }
          return jsonResponse(result.payload, request, env);
        }

        return jsonResponse({ error: 'Nem található.' }, request, env, 404);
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

        const payload = await issueAuthResponsePayload(authUser, db, env);
        return jsonResponse(payload, request, env);
      }

      // Non-Google registration (email, username, display name, password, optional picture)
      if (path === '/api/auth/register' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          email?: string;
          username?: string;
          name?: string;
          password?: string;
          picture?: string | null;
        };
        const db = requireDb(env);
        try {
          const result = await registerWithPassword(db, env, {
            email: body.email || '',
            username: body.username || '',
            name: body.name || '',
            password: body.password || '',
            picture: body.picture,
          });
          if (result.isNewPendingRequest) {
            scheduleAdminPendingRegistrationEmails(db, env, ctx, result.name, result.email);
          }
          if (result.approvedUser) {
            const payload = await issueAuthResponsePayload(result.approvedUser, db, env);
            return jsonResponse({ ...payload, approved: true }, request, env, 201);
          }
          return jsonResponse({ ok: true, pending: true }, request, env, 201);
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Password login (email or username + password)
      if (path === '/api/auth/login' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          identifier?: string;
          password?: string;
        };
        const db = requireDb(env);
        const result = await loginWithPassword(
          db,
          env,
          body.identifier || '',
          body.password || ''
        );
        if (!result.ok) {
          if (result.reason === 'pending_approval') {
            return jsonResponse(
              {
                error:
                  'A regisztrációd még admin jóváhagyásra vár. Amint elfogadják, be tudsz lépni.',
              },
              request,
              env,
              403
            );
          }
          if (result.reason === 'not_allowed') {
            return jsonResponse(
              { error: 'Ez a fiók jelenleg nincs engedélyezve az oldal megtekintéséhez.' },
              request,
              env,
              403
            );
          }
          return jsonResponse(
            { error: 'Hibás e-mail cím / felhasználónév vagy jelszó.' },
            request,
            env,
            401
          );
        }
        const payload = await issueAuthResponsePayload(result.user, db, env);
        return jsonResponse(payload, request, env);
      }

      // Forgot password (sends 1-hour reset link via email webhook; always returns generic ok)
      if (path === '/api/auth/forgot-password' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { identifier?: string };
        const identifier = (body.identifier || '').trim();
        if (!identifier) {
          return jsonResponse(
            { error: 'Add meg az e-mail címedet vagy felhasználónevedet.' },
            request,
            env,
            400
          );
        }
        if (!env.EMAIL_WEBHOOK_URL?.trim()) {
          return jsonResponse(
            { error: 'Az e-mail küldés jelenleg nincs beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        const db = requireDb(env);
        const reset = await createPasswordResetToken(db, env, identifier);
        if (reset) {
          const resetUrl = buildPasswordResetUrl(env, reset.token);
          const accountUrl = buildAccountUrl(env);
          const msg = buildPasswordResetEmail({
            to: reset.email,
            userName: reset.name,
            resetUrl,
            accountUrl,
          });
          ctx.waitUntil(sendEmailViaWebhook(env, msg));
        }
        return jsonResponse({ ok: true }, request, env);
      }

      // Reset password using 1-hour token
      if (path === '/api/auth/reset-password' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          token?: string;
          newPassword?: string;
        };
        const db = requireDb(env);
        try {
          await resetPasswordWithToken(db, body.token || '', body.newPassword || '');
          return jsonResponse({ ok: true }, request, env);
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Access request submission (signed with short-lived access_request token from Google login)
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
        const isNewRequest = await createAccessRequest(db, {
          email: claims.email,
          name: claims.name,
          picture: claims.picture,
          googleSub: claims.googleSub,
        });
        if (isNewRequest) {
          scheduleAdminPendingRegistrationEmails(db, env, ctx, claims.name, claims.email);
        }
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
        const rangeHeader = size === 'full' ? request.headers.get('Range') : null;
        const cache = caches.default;
        const cacheReq = new Request(
          `https://utiranyonline-cache.internal/media/${fileId}/${size}/${encodeURIComponent(v)}`
        );

        if (!rangeHeader) {
          const cachedMedia = await cache.match(cacheReq);
          if (cachedMedia) {
            const headers = new Headers(cachedMedia.headers);
            for (const [k, val] of Object.entries(corsHeaders(request, env))) {
              headers.set(k, val);
            }
            return new Response(cachedMedia.body, { status: cachedMedia.status, headers });
          }
        }

        const drive = await createDriveClient(env);
        const upstream = await drive.fetchMedia(fileId, size, rangeHeader);
        if (!upstream.ok && upstream.status !== 206) {
          return jsonResponse({ error: 'A médiafájl nem található.' }, request, env, upstream.status);
        }

        const contentType = upstream.headers.get('Content-Type') || 'application/octet-stream';
        const isStreamingMedia = Boolean(rangeHeader) || contentType.startsWith('video/');

        if (isStreamingMedia) {
          const headers = new Headers({
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Cache-Control': `private, max-age=${MEDIA_CACHE_TTL_SECONDS}`,
            ...corsHeaders(request, env),
          });
          const contentLength = upstream.headers.get('Content-Length');
          const contentRange = upstream.headers.get('Content-Range');
          if (contentLength) headers.set('Content-Length', contentLength);
          if (contentRange) headers.set('Content-Range', contentRange);
          return new Response(upstream.body, {
            status: upstream.status,
            headers,
          });
        }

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

      // Profile update (name, email, username, picture) — available to all users
      if (path === '/api/me/profile' && request.method === 'PATCH') {
        const body = (await request.json().catch(() => ({}))) as {
          name?: string;
          email?: string;
          username?: string | null;
          picture?: string | null;
        };
        try {
          const updated = await updateUserProfile(db, env, authUser, body);
          const payload = await issueAuthResponsePayload(updated, db, env);
          return jsonResponse(payload, request, env);
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Set or change password
      if (path === '/api/me/password' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          currentPassword?: string;
          newPassword?: string;
        };
        try {
          const updated = await updateUserPassword(
            db,
            env,
            authUser,
            body.currentPassword,
            body.newPassword || ''
          );
          const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
          return jsonResponse(
            { user: serializeAuthUser(updated, pendingRequestsCount) },
            request,
            env
          );
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Link Google account to current user (google_sub stored separately from account email)
      if (path === '/api/me/link-google' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { credential?: string };
        if (!body.credential) {
          return jsonResponse({ error: 'Hiányzó Google azonosító token.' }, request, env, 400);
        }
        let googleUser;
        try {
          googleUser = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
        } catch {
          return jsonResponse(
            { error: 'Érvénytelen vagy lejárt Google hitelesítés. Próbáld újra.' },
            request,
            env,
            401
          );
        }
        try {
          const updated = await linkGoogleAccount(db, env, authUser, googleUser);
          const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
          return jsonResponse(
            { user: serializeAuthUser(updated, pendingRequestsCount) },
            request,
            env
          );
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Unlink Google account (only allowed if user has a password set)
      if (path === '/api/me/link-google' && request.method === 'DELETE') {
        try {
          const updated = await unlinkGoogleAccount(db, env, authUser);
          const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
          return jsonResponse(
            { user: serializeAuthUser(updated, pendingRequestsCount) },
            request,
            env
          );
        } catch (err) {
          if (err instanceof AuthActionError) {
            return jsonResponse({ error: err.message }, request, env, err.status);
          }
          throw err;
        }
      }

      // Notification preferences update
      if (path === '/api/me/notifications' && request.method === 'PATCH') {
        const body = (await request.json().catch(() => ({}))) as {
          notifyNewPosts?: boolean;
          notifyCommentReplies?: boolean;
          notifyAllComments?: boolean;
          notifyAccessRequests?: boolean;
        };
        const updated = await updateUserNotificationPrefs(db, env, authUser, body);
        const pendingRequestsCount = updated.isAdmin ? await countPendingRequests(db) : 0;
        return jsonResponse(
          { user: serializeAuthUser(updated, pendingRequestsCount) },
          request,
          env
        );
      }

      // Web Push configuration (VAPID public key)
      if (path === '/api/push/config' && request.method === 'GET') {
        const enabled = isWebPushConfigured(env);
        return jsonResponse(
          {
            enabled,
            publicKey: enabled ? (env.VAPID_PUBLIC_KEY || '').trim() : null,
          },
          request,
          env
        );
      }

      // Save Web Push subscription for current user
      if (path === '/api/push/subscribe' && request.method === 'POST') {
        if (!isWebPushConfigured(env)) {
          return jsonResponse(
            { error: 'A telefonos értesítések még nincsenek beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        const body = (await request.json().catch(() => ({}))) as {
          endpoint?: string;
          keys?: { p256dh?: string; auth?: string };
        };
        const endpoint = (body.endpoint || '').trim();
        const p256dh = (body.keys?.p256dh || '').trim();
        const auth = (body.keys?.auth || '').trim();
        if (!endpoint || !endpoint.startsWith('https://') || !p256dh || !auth) {
          return jsonResponse(
            { error: 'Érvénytelen értesítési feliratkozás.' },
            request,
            env,
            400
          );
        }
        const userAgent = request.headers.get('User-Agent')?.slice(0, 250) || null;
        await upsertPushSubscription(db, authUser.id, endpoint, p256dh, auth, userAgent);
        return jsonResponse({ ok: true }, request, env);
      }

      // Remove Web Push subscription for current user
      if (path === '/api/push/unsubscribe' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { endpoint?: string };
        const endpoint = (body.endpoint || '').trim();
        if (endpoint) {
          await deletePushSubscription(db, authUser.id, endpoint);
        }
        return jsonResponse({ ok: true }, request, env);
      }

      // Send a test push notification to current user's subscribed devices
      if (path === '/api/push/test' && request.method === 'POST') {
        if (!isWebPushConfigured(env)) {
          return jsonResponse(
            { error: 'A telefonos értesítések még nincsenek beállítva a szerveren.' },
            request,
            env,
            503
          );
        }
        const subs = await getUserPushSubscriptions(db, authUser.id);
        if (subs.length === 0) {
          return jsonResponse(
            { error: 'Nincs aktív telefonos értesítési feliratkozás ezen a fiókon.' },
            request,
            env,
            400
          );
        }
        const baseUrl = getSiteBaseUrl(env);
        const stats = await sendWebPushBatch(env, subs, {
          title: 'Útirány Online — Teszt értesítés',
          body: 'Nagyszerű! Működnek a telefonos értesítések az új bejegyzésekről.',
          url: baseUrl,
          icon: `${baseUrl}icon-192.png`,
          tag: 'utirany-test',
        });
        if (stats.expiredEndpoints.length > 0) {
          await deletePushSubscriptionsByEndpoints(db, stats.expiredEndpoints);
        }
        if (stats.sent === 0) {
          return jsonResponse(
            { error: 'Nem sikerült elküldeni a teszt értesítést. Próbáld újra bekapcsolni.' },
            request,
            env,
            502
          );
        }
        return jsonResponse({ ok: true, sent: stats.sent }, request, env);
      }

      // Self-service account deletion (requires fresh Google re-auth or current password; forbidden for superadmin)
      if (path === '/api/me' && request.method === 'DELETE') {
        if (authUser.isSuperAdmin) {
          return jsonResponse(
            { error: 'Főadminisztrátor fiókja nem törölhető.' },
            request,
            env,
            403
          );
        }
        const body = (await request.json().catch(() => ({}))) as {
          credential?: string;
          password?: string;
        };
        if (body.password) {
          const valid = await verifyUserPasswordById(db, authUser.id, body.password);
          if (!valid) {
            return jsonResponse({ error: 'A megadott jelszó hibás.' }, request, env, 403);
          }
        } else if (body.credential) {
          let verified;
          try {
            verified = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
          } catch {
            return jsonResponse(
              { error: 'Érvénytelen vagy lejárt Google hitelesítés. Próbáld újra.' },
              request,
              env,
              401
            );
          }
          const matches = await verifyUserGoogleIdentity(db, authUser.id, verified);
          if (!matches) {
            return jsonResponse(
              { error: 'Kérlek a fiókodhoz kapcsolt Google-fiókkal hitelesíts!' },
              request,
              env,
              403
            );
          }
        } else {
          return jsonResponse(
            { error: 'A fiók törléséhez jelszavas vagy Google újrahitelesítés szükséges.' },
            request,
            env,
            400
          );
        }
        await deleteSelfAccount(db, env, authUser);
        return jsonResponse({ ok: true }, request, env);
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
                        `trips-v3/${env.DRIVE_ROOT_FOLDER_ID}`,
                        DATA_CACHE_TTL_SECONDS,
                        false,
                        ctx,
                        () => buildTrips(drive, db, env.DRIVE_ROOT_FOLDER_ID)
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
                        `day-v2/${env.DRIVE_ROOT_FOLDER_ID}/${resolvedTripId}/${dayId}`,
                        DATA_CACHE_TTL_SECONDS,
                        false,
                        ctx,
                        () => buildDayDetail(drive, db, env.DRIVE_ROOT_FOLDER_ID, resolvedTripId, dayId)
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

                  const accountUrl = buildAccountUrl(env);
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
                        accountUrl,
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
                        accountUrl,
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
          const result = await executeDayPublish(
            db,
            env,
            ctx,
            tripId,
            dayId,
            authUser.id,
            bypassCache
          );
          if (result.status !== 200) {
            return jsonResponse({ error: result.error }, request, env, result.status);
          }
          return jsonResponse(result.payload, request, env);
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
            `trips-v3/${env.DRIVE_ROOT_FOLDER_ID}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTrips(drive, db, env.DRIVE_ROOT_FOLDER_ID)
          ),
        ]);

        const commentedDayIds = Array.from(new Set(rawComments.map((c) => c.dayId)));
        const cachedDayMeta = await getCachedDayMetaMap(db, commentedDayIds);

        const dayLookup = new Map<
          string,
          { tripId: string; tripTitle: string; dayTitle: string }
        >();
        for (const t of cachedTrips) {
          for (const d of t.days) {
            dayLookup.set(d.id, {
              tripId: t.id,
              tripTitle: t.title,
              dayTitle: cachedDayMeta.get(d.id)?.title || d.folderName,
            });
          }
        }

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
            `trips-v3/${env.DRIVE_ROOT_FOLDER_ID}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTrips(drive, db, env.DRIVE_ROOT_FOLDER_ID)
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
            `trip-v2/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}`,
            DATA_CACHE_TTL_SECONDS,
            bypassCache,
            ctx,
            () => buildTripDetail(drive, db, env.DRIVE_ROOT_FOLDER_ID, tripId)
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
          `day-v2/${env.DRIVE_ROOT_FOLDER_ID}/${tripId}/${dayId}`,
          DATA_CACHE_TTL_SECONDS,
          bypassCache,
          ctx,
          () => buildDayDetail(drive, db, env.DRIVE_ROOT_FOLDER_ID, tripId, dayId)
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
