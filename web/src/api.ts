import { CONFIG } from './config';
import {
  DEMO_DAY_DETAILS,
  DEMO_IMAGES,
  DEMO_TRIP_DETAILS,
  DEMO_TRIPS,
  DEMO_USER,
} from './demoData';
import type {
  CommentItem,
  DayDetail,
  DayLikesState,
  DayNotificationInfo,
  DaySocial,
  ManagedUser,
  MediaRef,
  PublishDayResult,
  TripDetail,
  TripSummary,
  UserCommentItem,
  UserInfo,
} from './types';

const TOKEN_STORAGE_KEY = 'utirany_session_token';
const MEDIA_TOKEN_STORAGE_KEY = 'utirany_media_token';

// In-memory state for Demo Mode
const demoLikes = new Map<string, { id: number; name: string; picture: string | null }[]>([
  ['day-rome-1', [{ id: 2, name: 'Anna', picture: null }]],
]);
let demoCommentSeq = 10;
const demoComments = new Map<string, CommentItem[]>([
  [
    'day-rome-1',
    [
      {
        id: 1,
        dayId: 'day-rome-1',
        userId: 2,
        userName: 'Anna',
        userPicture: null,
        body: 'Szuper képek lettek a Colosseumról!',
        replyTo: null,
        createdAt: '2026-07-12T19:15:00.000Z',
        updatedAt: null,
        canEdit: false,
        canDelete: true,
      },
    ],
  ],
]);
let demoUserSeq = 4;
let demoUsers: ManagedUser[] = [
  {
    id: 1,
    email: DEMO_USER.email,
    name: DEMO_USER.name,
    picture: null,
    isAllowed: true,
    isAdmin: true,
    isSuperAdmin: true,
    accessRequestedAt: null,
    createdAt: '2026-07-01T10:00:00.000Z',
    lastLoginAt: new Date().toISOString(),
  },
  {
    id: 2,
    email: 'anna@example.com',
    name: 'Anna',
    picture: null,
    isAllowed: true,
    isAdmin: false,
    isSuperAdmin: false,
    accessRequestedAt: null,
    createdAt: '2026-07-02T12:00:00.000Z',
    lastLoginAt: '2026-07-12T19:10:00.000Z',
  },
  {
    id: 3,
    email: 'peter@example.com',
    name: 'Péter',
    picture: null,
    isAllowed: false,
    isAdmin: false,
    isSuperAdmin: false,
    accessRequestedAt: '2026-07-13T08:30:00.000Z',
    createdAt: '2026-07-13T08:30:00.000Z',
    lastLoginAt: null,
  },
];

export class ApiError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export function getSessionToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function getMediaToken(): string | null {
  return localStorage.getItem(MEDIA_TOKEN_STORAGE_KEY);
}

export function setTokens(token: string, mediaToken: string): void {
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
  localStorage.setItem(MEDIA_TOKEN_STORAGE_KEY, mediaToken);
}

export function clearTokens(): void {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(MEDIA_TOKEN_STORAGE_KEY);
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!CONFIG.apiBaseUrl) {
    throw new ApiError('Hiányzik a szerver címe (VITE_API_BASE_URL).', 500);
  }
  const token = getSessionToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(`${CONFIG.apiBaseUrl}${path}`, {
    ...init,
    headers,
  });

  const data = (await resp.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
  if (!resp.ok) {
    throw new ApiError(data.error || `Szerverhiba (${resp.status})`, resp.status, data);
  }
  return data as T;
}

export async function submitAccessRequest(requestToken: string): Promise<void> {
  if (CONFIG.demoMode) return;
  await apiFetch<{ ok: boolean }>('/api/auth/request-access', {
    method: 'POST',
    body: JSON.stringify({ requestToken }),
  });
}

export async function loginWithGoogleCredential(credential: string): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    setTokens('demo-token', 'demo-media-token');
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{
    token: string;
    mediaToken: string;
    user: UserInfo;
  }>('/api/auth/google', {
    method: 'POST',
    body: JSON.stringify({ credential }),
  });
  setTokens(res.token, res.mediaToken);
  return res.user;
}

export async function loginWithPassword(
  identifier: string,
  password: string
): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    setTokens('demo-token', 'demo-media-token');
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{
    token: string;
    mediaToken: string;
    user: UserInfo;
  }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  setTokens(res.token, res.mediaToken);
  return res.user;
}

export async function registerAccount(input: {
  email: string;
  username: string;
  name: string;
  password: string;
  picture?: string | null;
}): Promise<{ pending: boolean; user?: UserInfo }> {
  if (CONFIG.demoMode) {
    return { pending: true };
  }
  const res = await apiFetch<{
    ok?: boolean;
    pending?: boolean;
    approved?: boolean;
    token?: string;
    mediaToken?: string;
    user?: UserInfo;
  }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (res.approved && res.token && res.mediaToken && res.user) {
    setTokens(res.token, res.mediaToken);
    return { pending: false, user: res.user };
  }
  return { pending: true };
}

export async function requestPasswordReset(identifier: string): Promise<void> {
  if (CONFIG.demoMode) return;
  await apiFetch<{ ok: boolean }>('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ identifier }),
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  if (CONFIG.demoMode) return;
  await apiFetch<{ ok: boolean }>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, newPassword }),
  });
}

export async function updateMyProfile(patch: {
  name?: string;
  email?: string;
  username?: string | null;
  picture?: string | null;
}): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    if (patch.name !== undefined) DEMO_USER.name = patch.name;
    if (patch.email !== undefined) DEMO_USER.email = patch.email;
    if (patch.username !== undefined) DEMO_USER.username = patch.username;
    if (patch.picture !== undefined) DEMO_USER.picture = patch.picture || undefined;
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{
    token: string;
    mediaToken: string;
    user: UserInfo;
  }>('/api/me/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  setTokens(res.token, res.mediaToken);
  return res.user;
}

export async function updateMyPassword(
  newPassword: string,
  currentPassword?: string
): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    DEMO_USER.hasPassword = true;
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{ user: UserInfo }>('/api/me/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  return res.user;
}

export async function linkMyGoogleAccount(credential: string): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    DEMO_USER.hasGoogle = true;
    DEMO_USER.googleEmail = 'demo@gmail.com';
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{ user: UserInfo }>('/api/me/link-google', {
    method: 'POST',
    body: JSON.stringify({ credential }),
  });
  return res.user;
}

export async function unlinkMyGoogleAccount(): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    DEMO_USER.hasGoogle = false;
    DEMO_USER.googleEmail = null;
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{ user: UserInfo }>('/api/me/link-google', {
    method: 'DELETE',
  });
  return res.user;
}

export async function deleteMyAccount(auth: {
  credential?: string;
  password?: string;
}): Promise<void> {
  if (CONFIG.demoMode) {
    clearTokens();
    return;
  }
  await apiFetch<{ ok: boolean }>('/api/me', {
    method: 'DELETE',
    body: JSON.stringify(auth),
  });
  clearTokens();
}

export async function updateNotificationPrefs(prefs: {
  notifyNewPosts?: boolean;
  notifyCommentReplies?: boolean;
  notifyAllComments?: boolean;
  notifyAccessRequests?: boolean;
}): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    if (typeof prefs.notifyNewPosts === 'boolean') DEMO_USER.notifyNewPosts = prefs.notifyNewPosts;
    if (typeof prefs.notifyCommentReplies === 'boolean') {
      DEMO_USER.notifyCommentReplies = prefs.notifyCommentReplies;
    }
    if (typeof prefs.notifyAllComments === 'boolean') {
      DEMO_USER.notifyAllComments = prefs.notifyAllComments;
    }
    if (typeof prefs.notifyAccessRequests === 'boolean') {
      DEMO_USER.notifyAccessRequests = prefs.notifyAccessRequests;
    }
    return { ...DEMO_USER };
  }
  const res = await apiFetch<{ user: UserInfo }>('/api/me/notifications', {
    method: 'PATCH',
    body: JSON.stringify(prefs),
  });
  return res.user;
}

export async function publishDayPost(tripId: string, dayId: string): Promise<PublishDayResult> {
  if (CONFIG.demoMode) {
    const notification: DayNotificationInfo = {
      publishedAt: new Date().toISOString(),
      fbPostId: 'demo_fb_post_1',
      emailsSent: 2,
    };
    return {
      notification,
      fbPosted: true,
      fbSkipped: false,
      fbError: null,
      emailsSent: 2,
      emailsFailed: 0,
      emailConfigured: true,
    };
  }
  return apiFetch<PublishDayResult>(
    `/api/admin/trips/${encodeURIComponent(tripId)}/days/${encodeURIComponent(dayId)}/publish`,
    { method: 'POST' }
  );
}

export async function fetchCurrentUser(refresh = false): Promise<UserInfo> {
  if (CONFIG.demoMode) {
    if (!getSessionToken()) {
      throw new ApiError('Bejelentkezés szükséges.', 401);
    }
    return DEMO_USER;
  }
  const res = await apiFetch<{ user: UserInfo; mediaToken: string }>(
    `/api/auth/me${refresh ? '?refresh=1' : ''}`
  );
  const current = getSessionToken();
  if (current && res.mediaToken) {
    setTokens(current, res.mediaToken);
  }
  return res.user;
}

export async function fetchTrips(refresh = false): Promise<TripSummary[]> {
  if (CONFIG.demoMode) {
    return DEMO_TRIPS;
  }
  const res = await apiFetch<{ trips: TripSummary[] }>(
    `/api/trips${refresh ? '?refresh=1' : ''}`
  );
  return res.trips;
}

export async function fetchTripDetail(tripId: string, refresh = false): Promise<TripDetail> {
  if (CONFIG.demoMode) {
    const found = DEMO_TRIP_DETAILS[tripId];
    if (!found) throw new ApiError('Az utazás nem található.', 404);
    return found;
  }
  return apiFetch<TripDetail>(
    `/api/trips/${encodeURIComponent(tripId)}${refresh ? '?refresh=1' : ''}`
  );
}

export async function fetchDayDetail(
  tripId: string,
  dayId: string,
  refresh = false
): Promise<DayDetail> {
  if (CONFIG.demoMode) {
    const found = DEMO_DAY_DETAILS[dayId];
    if (!found) throw new ApiError('A nap nem található.', 404);
    return found;
  }
  return apiFetch<DayDetail>(
    `/api/trips/${encodeURIComponent(tripId)}/days/${encodeURIComponent(dayId)}${refresh ? '?refresh=1' : ''}`
  );
}

export async function fetchMyComments(refresh = false): Promise<UserCommentItem[]> {
  if (CONFIG.demoMode) {
    const items: UserCommentItem[] = [];
    for (const [dayId, list] of demoComments.entries()) {
      for (const c of list) {
        if (c.userId !== 1) continue;
        const day = DEMO_DAY_DETAILS[dayId];
        items.push({
          id: c.id,
          dayId,
          tripId: day?.tripId ?? null,
          tripTitle: day?.tripTitle ?? null,
          dayTitle: day?.title ?? null,
          body: c.body,
          replyTo: c.replyTo,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        });
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const res = await apiFetch<{ comments: UserCommentItem[] }>(
    `/api/me/comments${refresh ? '?refresh=1' : ''}`
  );
  return res.comments;
}

export async function fetchDaySocial(dayId: string): Promise<DaySocial> {
  if (CONFIG.demoMode) {
    const users = demoLikes.get(dayId) || [];
    return {
      likes: {
        count: users.length,
        likedByMe: users.some((u) => u.id === 1),
        users: [...users],
      },
      comments: [...(demoComments.get(dayId) || [])],
      views: [
        {
          id: 2,
          name: 'Anna',
          email: 'anna@example.com',
          picture: null,
          firstSeenAt: '2026-07-12T19:10:00.000Z',
          lastSeenAt: '2026-07-12T19:20:00.000Z',
        },
      ],
    };
  }
  return apiFetch<DaySocial>(`/api/days/${encodeURIComponent(dayId)}/social`);
}

export async function toggleDayLike(dayId: string): Promise<DayLikesState> {
  if (CONFIG.demoMode) {
    const list = [...(demoLikes.get(dayId) || [])];
    const idx = list.findIndex((u) => u.id === 1);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push({ id: 1, name: DEMO_USER.name, picture: null });
    }
    demoLikes.set(dayId, list);
    return {
      count: list.length,
      likedByMe: list.some((u) => u.id === 1),
      users: list,
    };
  }
  const res = await apiFetch<{ likes: DayLikesState }>(
    `/api/days/${encodeURIComponent(dayId)}/like`,
    { method: 'POST' }
  );
  return res.likes;
}

export async function addDayComment(
  dayId: string,
  body: string,
  replyToId: number | null = null,
  tripId?: string
): Promise<CommentItem> {
  if (CONFIG.demoMode) {
    const trimmed = body.trim();
    if (!trimmed) throw new ApiError('Üres hozzászólás.', 400);
    const existing = demoComments.get(dayId) || [];
    const parent = replyToId ? existing.find((c) => c.id === replyToId) : null;
    const item: CommentItem = {
      id: ++demoCommentSeq,
      dayId,
      userId: 1,
      userName: DEMO_USER.name,
      userPicture: null,
      body: trimmed,
      replyTo: parent
        ? { id: parent.id, userName: parent.userName, body: parent.body }
        : null,
      createdAt: new Date().toISOString(),
      updatedAt: null,
      canEdit: true,
      canDelete: true,
    };
    demoComments.set(dayId, [...existing, item]);
    return item;
  }
  const res = await apiFetch<{ comment: CommentItem }>(
    `/api/days/${encodeURIComponent(dayId)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify({ body, replyToId, tripId }),
    }
  );
  return res.comment;
}

export async function editDayComment(
  dayId: string,
  commentId: number,
  body: string
): Promise<CommentItem> {
  if (CONFIG.demoMode) {
    const list = demoComments.get(dayId) || [];
    const target = list.find((c) => c.id === commentId);
    if (!target) throw new ApiError('A hozzászólás nem található.', 404);
    target.body = body.trim();
    target.updatedAt = new Date().toISOString();
    return { ...target };
  }
  const res = await apiFetch<{ comment: CommentItem }>(
    `/api/days/${encodeURIComponent(dayId)}/comments/${commentId}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ body }),
    }
  );
  return res.comment;
}

export async function deleteDayComment(dayId: string, commentId: number): Promise<void> {
  if (CONFIG.demoMode) {
    const list = (demoComments.get(dayId) || []).filter((c) => c.id !== commentId);
    demoComments.set(dayId, list);
    return;
  }
  await apiFetch<{ ok: boolean }>(
    `/api/days/${encodeURIComponent(dayId)}/comments/${commentId}`,
    { method: 'DELETE' }
  );
}

export async function fetchAdminUsers(): Promise<ManagedUser[]> {
  if (CONFIG.demoMode) {
    return [...demoUsers];
  }
  const res = await apiFetch<{ users: ManagedUser[] }>('/api/admin/users');
  return res.users;
}

export async function addAdminUser(email: string): Promise<ManagedUser> {
  if (CONFIG.demoMode) {
    const clean = email.trim().toLowerCase();
    const existing = demoUsers.find((u) => u.email === clean);
    if (existing) {
      existing.isAllowed = true;
      existing.accessRequestedAt = null;
      return { ...existing };
    }
    const created: ManagedUser = {
      id: ++demoUserSeq,
      email: clean,
      name: '',
      picture: null,
      isAllowed: true,
      isAdmin: false,
      isSuperAdmin: false,
      accessRequestedAt: null,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    };
    demoUsers = [created, ...demoUsers];
    return created;
  }
  const res = await apiFetch<{ user: ManagedUser }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
  return res.user;
}

export async function updateAdminUser(
  userId: number,
  patch: { isAllowed?: boolean; isAdmin?: boolean; dismissRequest?: boolean }
): Promise<ManagedUser> {
  if (CONFIG.demoMode) {
    const target = demoUsers.find((u) => u.id === userId);
    if (!target) throw new ApiError('Nem található.', 404);
    if (typeof patch.isAllowed === 'boolean') {
      target.isAllowed = patch.isAllowed;
      if (patch.isAllowed) target.accessRequestedAt = null;
    }
    if (typeof patch.isAdmin === 'boolean') {
      target.isAdmin = patch.isAdmin;
    }
    if (patch.dismissRequest) {
      target.accessRequestedAt = null;
    }
    return { ...target };
  }
  const res = await apiFetch<{ user: ManagedUser }>(`/api/admin/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return res.user;
}

export async function deleteAdminUser(userId: number): Promise<void> {
  if (CONFIG.demoMode) {
    demoUsers = demoUsers.filter((u) => u.id !== userId);
    return;
  }
  await apiFetch<{ ok: boolean }>(`/api/admin/users/${userId}`, {
    method: 'DELETE',
  });
}

export function mediaUrl(ref: MediaRef, size: 'thumb' | 'full'): string {
  if (CONFIG.demoMode) {
    return DEMO_IMAGES[ref.id] || '';
  }
  const mt = getMediaToken() || '';
  const params = new URLSearchParams({
    size,
    v: ref.v,
    t: mt,
  });
  return `${CONFIG.apiBaseUrl}/api/media/${encodeURIComponent(ref.id)}?${params.toString()}`;
}

export async function fetchPushConfig(): Promise<{ enabled: boolean; publicKey: string | null }> {
  if (CONFIG.demoMode) {
    return { enabled: false, publicKey: null };
  }
  return apiFetch<{ enabled: boolean; publicKey: string | null }>('/api/push/config');
}

export async function savePushSubscription(subscription: PushSubscriptionJSON): Promise<void> {
  if (CONFIG.demoMode) return;
  await apiFetch<{ ok: boolean }>('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(subscription),
  });
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  if (CONFIG.demoMode) return;
  await apiFetch<{ ok: boolean }>('/api/push/unsubscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint }),
  });
}

export async function sendTestPushNotification(): Promise<{ sent: number }> {
  if (CONFIG.demoMode) return { sent: 1 };
  return apiFetch<{ ok: boolean; sent: number }>('/api/push/test', {
    method: 'POST',
  });
}
