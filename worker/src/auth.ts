import type { FacebookUserInfo, UserInfo } from './types';

export interface SessionClaims extends UserInfo {
  userId?: number;
  facebookId?: string;
  scope: 'session' | 'media' | 'access_request';
  iat: number;
  exp: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeJson(obj: unknown): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify(obj)));
}

function decodeJson<T>(b64: string): T {
  return JSON.parse(textDecoder.decode(base64UrlDecode(b64))) as T;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signJwt(
  claims: Omit<SessionClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds,
  };
  const header = encodeJson({ alg: 'HS256', typ: 'JWT' });
  const body = encodeJson(payload);
  const signingInput = `${header}.${body}`;
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput)));
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export async function verifyJwt(
  token: string,
  secret: string,
  expectedScope: 'session' | 'media' | 'access_request'
): Promise<SessionClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = decodeJson<{ alg?: string }>(headerB64);
    if (header.alg !== 'HS256') return null;

    const key = await importHmacKey(secret);
    const sigBytes = base64UrlDecode(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes,
      textEncoder.encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return null;

    const claims = decodeJson<SessionClaims>(payloadB64);
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
    if (claims.scope !== expectedScope) return null;
    if (!claims.email) return null;

    return claims;
  } catch {
    return null;
  }
}

interface GoogleJwk extends JsonWebKey {
  kid: string;
}

let cachedGoogleJwks: { keys: GoogleJwk[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 60 * 60 * 1000;

async function getGoogleJwks(forceRefresh = false): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedGoogleJwks && Date.now() - cachedGoogleJwks.fetchedAt < JWKS_TTL_MS) {
    return cachedGoogleJwks.keys;
  }
  const resp = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!resp.ok) {
    throw new Error(`Failed to fetch Google JWKS: ${resp.status}`);
  }
  const data = (await resp.json()) as { keys: GoogleJwk[] };
  cachedGoogleJwks = { keys: data.keys, fetchedAt: Date.now() };
  return data.keys;
}

interface GoogleIdTokenPayload {
  iss?: string;
  aud?: string;
  exp?: number;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string
): Promise<UserInfo> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Google ID token format');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJson<{ alg?: string; kid?: string }>(headerB64);
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported Google ID token algorithm');
  }

  let keys = await getGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Google signing key not found');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const sigValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    base64UrlDecode(sigB64),
    textEncoder.encode(`${headerB64}.${payloadB64}`)
  );
  if (!sigValid) {
    throw new Error('Invalid Google ID token signature');
  }

  const payload = decodeJson<GoogleIdTokenPayload>(payloadB64);
  const now = Math.floor(Date.now() / 1000);

  if (payload.aud !== expectedClientId) {
    throw new Error('Token audience mismatch');
  }
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Invalid token issuer');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('Google ID token expired');
  }
  if (!payload.email || payload.email_verified !== true) {
    throw new Error('Google account email is not verified');
  }

  return {
    email: payload.email.toLowerCase(),
    name: payload.name || payload.email,
    picture: payload.picture,
  };
}

interface FacebookDebugTokenResponse {
  data?: {
    app_id?: string;
    is_valid?: boolean;
    user_id?: string;
    expires_at?: number;
  };
}

interface FacebookMeResponse {
  id?: string;
  name?: string;
  email?: string;
  picture?: {
    data?: {
      url?: string;
    };
  };
}

export async function verifyFacebookAccessToken(
  accessToken: string,
  appId: string,
  appSecret: string
): Promise<FacebookUserInfo> {
  const appAccessToken = `${appId}|${appSecret}`;
  const debugUrl = `https://graph.facebook.com/debug_token?input_token=${encodeURIComponent(
    accessToken
  )}&access_token=${encodeURIComponent(appAccessToken)}`;

  const debugResp = await fetch(debugUrl);
  if (!debugResp.ok) {
    throw new Error('Nem sikerült ellenőrizni a Facebook tokent.');
  }
  const debugJson = (await debugResp.json()) as FacebookDebugTokenResponse;
  const info = debugJson.data;
  if (!info?.is_valid || !info.user_id || String(info.app_id) !== String(appId)) {
    throw new Error('Érvénytelen Facebook bejelentkezési token.');
  }

  const meUrl = `https://graph.facebook.com/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(
    accessToken
  )}`;
  const meResp = await fetch(meUrl);
  if (!meResp.ok) {
    throw new Error('Nem sikerült lekérni a Facebook profiladatokat.');
  }
  const me = (await meResp.json()) as FacebookMeResponse;
  if (!me.id || me.id !== info.user_id) {
    throw new Error('A Facebook felhasználó azonosítása sikertelen.');
  }

  return {
    facebookId: me.id,
    name: me.name?.trim() || 'Facebook felhasználó',
    email: me.email ? me.email.trim().toLowerCase() : null,
    picture: me.picture?.data?.url,
  };
}

export function parseAllowedEmails(text: string): Set<string> {
  const result = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim().toLowerCase();
    if (line && line.includes('@')) {
      result.add(line);
    }
  }
  return result;
}
