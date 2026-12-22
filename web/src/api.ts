import { CONFIG } from './config';
import {
  DEMO_DAY_DETAILS,
  DEMO_IMAGES,
  DEMO_TRIP_DETAILS,
  DEMO_TRIPS,
  DEMO_USER,
} from './demoData';
import type { DayDetail, MediaRef, TripDetail, TripSummary, UserInfo } from './types';

const TOKEN_STORAGE_KEY = 'utirany_session_token';
const MEDIA_TOKEN_STORAGE_KEY = 'utirany_media_token';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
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

  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T;
  if (!resp.ok) {
    throw new ApiError(data.error || `Szerverhiba (${resp.status})`, resp.status);
  }
  return data;
}

export async function loginWithGoogleCredential(
  credential: string
): Promise<{ user: UserInfo }> {
  if (CONFIG.demoMode) {
    setTokens('demo-token', 'demo-media-token');
    return { user: DEMO_USER };
  }
  const res = await apiFetch<{ token: string; mediaToken: string; user: UserInfo }>(
    '/api/auth/google',
    {
      method: 'POST',
      body: JSON.stringify({ credential }),
    }
  );
  setTokens(res.token, res.mediaToken);
  return { user: res.user };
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
