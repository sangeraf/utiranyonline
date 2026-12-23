import type { Env } from './types.ts';

export interface PushSubscriptionRecord {
  id: number;
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  icon?: string;
  tag?: string;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const buf = new ArrayBuffer(total);
  const out = new Uint8Array(buf);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

async function hmacSha256(
  keyBytes: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return new Uint8Array(sig as ArrayBuffer);
}

async function hkdfExpandSingle(
  prk: Uint8Array<ArrayBuffer>,
  info: Uint8Array,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  const input = concatBytes(info, new Uint8Array([1]));
  const hash = await hmacSha256(prk, input);
  const buf = new ArrayBuffer(length);
  const out = new Uint8Array(buf);
  out.set(hash.subarray(0, length));
  return out;
}

export async function createVapidJwt(
  audience: string,
  subject: string,
  publicKeyBase64Url: string,
  privateKeyBase64Url: string
): Promise<string> {
  const pubBytes = base64UrlDecode(publicKeyBase64Url);
  if (pubBytes.length !== 65 || pubBytes[0] !== 4) {
    throw new Error('Invalid VAPID public key (expected 65-byte uncompressed P-256 key)');
  }
  const x = base64UrlEncode(pubBytes.subarray(1, 33));
  const y = base64UrlEncode(pubBytes.subarray(33, 65));

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: privateKeyBase64Url,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const enc = new TextEncoder();
  const headerB64 = base64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadB64 = base64UrlEncode(
    enc.encode(JSON.stringify({ aud: audience, exp, sub: subject }))
  );
  const unsigned = `${headerB64}.${payloadB64}`;
  const unsignedBytes = enc.encode(unsigned);
  const unsignedBuf = new ArrayBuffer(unsignedBytes.length);
  new Uint8Array(unsignedBuf).set(unsignedBytes);

  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    unsignedBuf
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${unsigned}.${sigB64}`;
}

export async function encryptWebPushPayload(
  plaintext: string,
  uaPublicBase64Url: string,
  authSecretBase64Url: string
): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder();
  const uaPublicBytes = base64UrlDecode(uaPublicBase64Url);
  const authSecretBytes = base64UrlDecode(authSecretBase64Url);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 4) {
    throw new Error('Invalid subscriber p256dh key');
  }
  if (authSecretBytes.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;

  const asPublicRaw = new Uint8Array(
    (await crypto.subtle.exportKey('raw', asKeyPair.publicKey)) as ArrayBuffer
  );
  const ecdhBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    asKeyPair.privateKey,
    256
  );
  const ecdhSecret = new Uint8Array(ecdhBits as ArrayBuffer);

  const saltBuf = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuf);
  crypto.getRandomValues(salt);

  // RFC 8291 Section 3.3
  const prkKey = await hmacSha256(authSecretBytes, ecdhSecret);
  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicRaw);
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSingle(prk, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const paddedPlaintext = concatBytes(enc.encode(plaintext), new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    (await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      aesKey,
      paddedPlaintext
    )) as ArrayBuffer
  );

  // RFC 8188 aes128gcm header: salt (16) || rs (4) || idlen (1) || keyid (65)
  const rsHeader = new Uint8Array(5);
  new DataView(rsHeader.buffer).setUint32(0, 4096, false);
  rsHeader[4] = asPublicRaw.length;

  return concatBytes(salt, rsHeader, asPublicRaw, ciphertext);
}

export function isWebPushConfigured(
  env: Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY'>
): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

export async function sendWebPush(
  env: Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'ADMIN_EMAILS'>,
  sub: PushSubscriptionRecord,
  payload: PushPayload
): Promise<{ ok: boolean; expired: boolean; status?: number; error?: string }> {
  const pubKey = (env.VAPID_PUBLIC_KEY || '').trim();
  const privKey = (env.VAPID_PRIVATE_KEY || '').trim();
  if (!pubKey || !privKey) {
    return { ok: false, expired: false, error: 'Web Push not configured' };
  }

  try {
    const endpointUrl = new URL(sub.endpoint);
    if (endpointUrl.protocol !== 'https:') {
      return { ok: false, expired: true, error: 'Invalid push endpoint protocol' };
    }
    const adminEmail =
      (env.ADMIN_EMAILS || '')
        .split(',')
        .map((s) => s.trim())
        .find(Boolean) || 'utiranyonline@gmail.com';
    const subject = `mailto:${adminEmail}`;

    const [jwt, body] = await Promise.all([
      createVapidJwt(endpointUrl.origin, subject, pubKey, privKey),
      encryptWebPushPayload(JSON.stringify(payload), sub.p256dh, sub.auth),
    ]);

    const resp = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${pubKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '604800',
        Urgency: 'normal',
      },
      body,
    });

    if (resp.status === 404 || resp.status === 410) {
      return { ok: false, expired: true, status: resp.status };
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      return {
        ok: false,
        expired: false,
        status: resp.status,
        error: text.slice(0, 200) || `HTTP ${resp.status}`,
      };
    }
    return { ok: true, expired: false, status: resp.status };
  } catch (err) {
    return {
      ok: false,
      expired: false,
      error: err instanceof Error ? err.message : 'Push send failed',
    };
  }
}

export async function sendWebPushBatch(
  env: Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'ADMIN_EMAILS'>,
  subs: PushSubscriptionRecord[],
  payload: PushPayload
): Promise<{ sent: number; failed: number; expiredEndpoints: string[] }> {
  if (!isWebPushConfigured(env) || subs.length === 0) {
    return { sent: 0, failed: 0, expiredEndpoints: [] };
  }
  const results = await Promise.all(
    subs.map(async (sub) => ({ sub, res: await sendWebPush(env, sub, payload) }))
  );
  let sent = 0;
  let failed = 0;
  const expiredEndpoints: string[] = [];
  for (const { sub, res } of results) {
    if (res.ok) {
      sent++;
    } else {
      failed++;
      if (res.expired) expiredEndpoints.push(sub.endpoint);
    }
  }
  return { sent, failed, expiredEndpoints };
}
