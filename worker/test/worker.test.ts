import assert from 'node:assert/strict';
import test from 'node:test';
import { extractYouTubeVideoId, parseDayText, parseTripText } from '../../shared/parser.ts';
import { parseAllowedEmails, signJwt, verifyJwt } from '../src/auth.ts';
import { isAdminEmail, MAX_COMMENT_LENGTH, normalizeEmail, validateCommentBody } from '../src/db.ts';
import {
  compareHuNatural,
  isCoverImage,
  isMediaFile,
  isTextPostFile,
  isVideoFile,
  sortPhotos,
} from '../src/drive.ts';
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
  postToFacebookPage,
  sendEmailViaWebhook,
} from '../src/notifications.ts';
import {
  generateRandomToken,
  hashPassword,
  normalizeUsername,
  sha256Hex,
  validatePassword,
  validateProfilePicture,
  verifyPassword,
} from '../src/password.ts';
import type { DriveFile } from '../src/types.ts';
import {
  base64UrlDecode,
  base64UrlEncode,
  createVapidJwt,
  encryptWebPushPayload,
} from '../src/webpush.ts';

test('parseDayText extracts metadata, title, sections, subsections, inline styles, and lists', () => {
  const input = `
date: 2026. július 12.
cover: IMG_2045.jpg

# Első nap Rómában

Reggel érkeztünk, **nagyon meleg** volt, de *gyönyörű* a város. __Ezt nem felejtjük el.__
Második sor ugyanabban a bekezdésben.

## Délelőtt

### Colosseum

- Belépő online
- Sok **víz** kell

1. Séta a Forumon
2. *Fagyi* a sarkon
`;

  const parsed = parseDayText(input);
  assert.equal(parsed.date, '2026. július 12.');
  assert.equal(parsed.cover, 'IMG_2045.jpg');
  assert.equal(parsed.title, 'Első nap Rómában');
  assert.match(
    parsed.html,
    /<p>Reggel érkeztünk, <strong>nagyon meleg<\/strong> volt, de <em>gyönyörű<\/em> a város\. <u>Ezt nem felejtjük el\.<\/u><br>Második sor ugyanabban a bekezdésben\.<\/p>/
  );
  assert.match(parsed.html, /<h2>Délelőtt<\/h2>/);
  assert.match(parsed.html, /<h3>Colosseum<\/h3>/);
  assert.match(
    parsed.html,
    /<ul><li>Belépő online<\/li><li>Sok <strong>víz<\/strong> kell<\/li><\/ul>/
  );
  assert.match(
    parsed.html,
    /<ol><li>Séta a Forumon<\/li><li><em>Fagyi<\/em> a sarkon<\/li><\/ol>/
  );
});

test('parseDayText supports Hungarian metadata keys and escapes raw HTML (XSS-safe)', () => {
  const input = `
dátum: 2026.08.01
borító: foto1.jpg

# <script>alert(1)</script>

Szöveg <img src=x onerror=alert(1)> és **__félkövér aláhúzott__**.
`;

  const parsed = parseDayText(input);
  assert.equal(parsed.date, '2026.08.01');
  assert.equal(parsed.cover, 'foto1.jpg');
  assert.equal(parsed.title, '<script>alert(1)</script>');
  assert.ok(!parsed.html.includes('<img'));
  assert.ok(parsed.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(parsed.html.includes('<strong><u>félkövér aláhúzott</u></strong>'));
});

test('JWT sign and verify respects secret, scope, and expiry', async () => {
  const secret = 'test-super-secret-key-32-chars-minimum!';
  const token = await signJwt(
    { email: 'gergo@example.com', name: 'Gergő', scope: 'session' },
    secret,
    3600
  );

  const ok = await verifyJwt(token, secret, 'session');
  assert.equal(ok?.email, 'gergo@example.com');
  assert.equal(ok?.name, 'Gergő');

  // Wrong scope rejected
  assert.equal(await verifyJwt(token, secret, 'media'), null);
  assert.equal(await verifyJwt(token, secret, 'access_request'), null);

  // access_request token cannot be used as session or media
  const reqToken = await signJwt(
    { email: 'new@example.com', name: 'Új', scope: 'access_request' },
    secret,
    600
  );
  assert.equal((await verifyJwt(reqToken, secret, 'access_request'))?.email, 'new@example.com');
  assert.equal(await verifyJwt(reqToken, secret, 'session'), null);
  assert.equal(await verifyJwt(reqToken, secret, 'media'), null);
  // Wrong secret rejected
  assert.equal(await verifyJwt(token, 'wrong-secret', 'session'), null);
  // Expired token rejected
  const expired = await signJwt(
    { email: 'gergo@example.com', name: 'Gergő', scope: 'session' },
    secret,
    -10
  );
  assert.equal(await verifyJwt(expired, secret, 'session'), null);
});

test('parseAllowedEmails strips comments, whitespace, and normalizes case', () => {
  const txt = `
# Család
Gergo@Example.com
  anna@gmail.com  # hugi

not-an-email
`;
  const set = parseAllowedEmails(txt);
  assert.deepEqual(Array.from(set).sort(), ['anna@gmail.com', 'gergo@example.com']);
});

test('sortPhotos orders alphabetically A-Z by filename', () => {
  const photos: DriveFile[] = [
    { id: '1', name: 'IMG_10.jpg', mimeType: 'image/jpeg' },
    {
      id: '2',
      name: 'IMG_99.jpg',
      mimeType: 'image/jpeg',
      imageMediaMetadata: { time: '2026:07:12 09:15:00' },
    },
    { id: '3', name: 'IMG_2.jpg', mimeType: 'image/jpeg' },
    {
      id: '4',
      name: 'IMG_50.jpg',
      mimeType: 'image/jpeg',
      imageMediaMetadata: { time: '2026:07:12 08:30:00' },
    },
  ];
  const sorted = sortPhotos(photos);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['3', '1', '4', '2']
  );
});

test('isCoverImage, isTextPostFile, BOM stripping, and bullet lists from Google Docs work', () => {
  assert.equal(isCoverImage({ id: '1', name: 'cover.jpg', mimeType: 'image/jpeg' }), true);
  assert.equal(isCoverImage({ id: '2', name: 'COVER.PNG', mimeType: 'image/png' }), true);
  assert.equal(isCoverImage({ id: '3', name: 'cover.txt', mimeType: 'text/plain' }), false);
  assert.equal(
    isTextPostFile({ id: '4', name: 'Nap 1', mimeType: 'application/vnd.google-apps.document' }),
    true
  );
  assert.equal(isTextPostFile({ id: '5', name: 'day.txt', mimeType: 'text/plain' }), true);
  assert.equal(isTextPostFile({ id: '6', name: 'img.jpg', mimeType: 'image/jpeg' }), false);
  assert.ok(compareHuNatural('2. nap', '10. nap') < 0);

  const fromDoc = parseDayText('\uFEFFdate: 2026.07.14\n\n# Róma\n\n• Első pont\n• Második pont');
  assert.equal(fromDoc.date, '2026.07.14');
  assert.equal(fromDoc.title, 'Róma');
  assert.match(fromDoc.html, /<ul><li>Első pont<\/li><li>Második pont<\/li><\/ul>/);
});

test('db helpers validate emails, admins, and comment bodies', () => {
  assert.equal(normalizeEmail('  Anna@Gmail.com '), 'anna@gmail.com');
  assert.equal(normalizeEmail('invalid-email'), null);
  assert.equal(normalizeEmail(''), null);

  const env = { ADMIN_EMAILS: 'Gergo@gmail.com, other@example.com' };
  assert.equal(isAdminEmail('gergo@gmail.com', env), true);
  assert.equal(isAdminEmail('reader@gmail.com', env), false);

  assert.equal(validateCommentBody('  Szia!  '), 'Szia!');
  assert.equal(validateCommentBody('   '), null);
  assert.equal(validateCommentBody('a'.repeat(MAX_COMMENT_LENGTH + 1)), null);
});

test('notification helpers build links, emails, and skip unconfigured channels safely', async () => {
  const url = buildDayPostUrl(
    { SITE_URL: 'https://sangeraf.github.io/utiranyonline' },
    'trip-1',
    'day-1',
    42
  );
  assert.equal(
    url,
    'https://sangeraf.github.io/utiranyonline/#/utazas/trip-1/nap/day-1?comment=42'
  );

  const accountUrl = buildAccountUrl({ SITE_URL: 'https://sangeraf.github.io/utiranyonline/' });
  const adminUrl = buildAdminUsersUrl({ SITE_URL: 'https://sangeraf.github.io/utiranyonline/' });
  assert.equal(accountUrl, 'https://sangeraf.github.io/utiranyonline/#/fiokom');
  assert.equal(adminUrl, 'https://sangeraf.github.io/utiranyonline/#/admin/felhasznalok');

  const postMail = buildNewPostEmail({
    to: 'reader@example.com',
    tripTitle: 'Olaszország',
    dayTitle: '1. nap – Róma',
    dayDate: '2026.07.12',
    url,
    accountUrl,
  });
  assert.match(postMail.subject, /Róma/);
  assert.match(postMail.html, /Új bejegyzés jelent meg a\(z\)/);
  assert.match(postMail.html, /Ez egy automatikus email\. Értesítések kezelése:/);
  assert.match(postMail.text, /Ez egy automatikus email\. Értesítések kezelése:/);

  const regMail = buildAdminPendingRegistrationEmail({
    to: 'admin@example.com',
    requesterName: 'Béla',
    requesterEmail: 'bela@example.com',
    adminUrl,
    accountUrl,
  });
  assert.match(regMail.subject, /Béla/);
  assert.match(regMail.html, /bela@example\.com/);
  assert.match(regMail.html, /Ez egy automatikus email\. Értesítések kezelése:/);

  const replyMail = buildCommentReplyEmail({
    to: 'author@example.com',
    authorName: 'Anna',
    tripTitle: 'Olaszország',
    dayTitle: '1. nap – Róma',
    originalBody: 'Milyen volt a kávé?',
    replyBody: 'Szuper lett!',
    url,
  });
  assert.match(replyMail.subject, /Anna válaszolt/);

  const adminMail = buildAdminNewCommentEmail({
    to: 'admin@example.com',
    authorName: 'Péter',
    commentBody: 'Nagyon jó képek!',
    tripTitle: 'Olaszország',
    dayTitle: '1. nap – Róma',
    url,
  });
  assert.match(adminMail.subject, /Új hozzászólás/);

  const fbResult = await postToFacebookPage({}, 'Test', url);
  assert.equal(fbResult.posted, false);
  assert.equal(fbResult.skipped, true);

  const emailSent = await sendEmailViaWebhook({}, postMail);
  assert.equal(emailSent, false);
});

test('YouTube embeds and Drive video classification work safely', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('video: https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('videó: https://m.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(extractYouTubeVideoId('javascript:alert(1)'), null);

  const parsed = parseDayText(
    '# Nap\n\nNézd meg ezt:\nhttps://youtu.be/dQw4w9WgXcQ\n\nSzuper volt!'
  );
  assert.match(
    parsed.html,
    /<div class="video-embed"><iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/
  );
  assert.match(parsed.html, /<p>Nézd meg ezt:<\/p>/);
  assert.match(parsed.html, /<p>Szuper volt!<\/p>/);

  assert.equal(isVideoFile({ id: '1', name: 'clip.mp4', mimeType: 'video/mp4' }), true);
  assert.equal(isMediaFile({ id: '1', name: 'clip.mov', mimeType: 'video/quicktime' }), true);
  assert.equal(isVideoFile({ id: '2', name: 'pic.jpg', mimeType: 'image/jpeg' }), false);
});

test('Web Push VAPID JWT signing and RFC 8291 aes128gcm encryption round-trip', async () => {
  // Generate a P-256 VAPID keypair and verify the signed ES256 JWT
  const vapidPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair;
  const vapidPubRaw = new Uint8Array(
    (await crypto.subtle.exportKey('raw', vapidPair.publicKey)) as ArrayBuffer
  );
  const vapidJwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);
  const vapidPubB64 = base64UrlEncode(vapidPubRaw);
  const vapidPrivB64 = vapidJwk.d!;

  const jwt = await createVapidJwt(
    'https://fcm.googleapis.com',
    'mailto:utiranyonline@gmail.com',
    vapidPubB64,
    vapidPrivB64
  );
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);
  const sigBytes = base64UrlDecode(parts[2]);
  const dataBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    vapidPair.publicKey,
    sigBytes,
    dataBytes
  );
  assert.equal(verified, true);

  // Generate subscriber ECDH P-256 keypair + 16-byte auth secret and encrypt a payload
  const subPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  )) as CryptoKeyPair;
  const subPubRaw = new Uint8Array(
    (await crypto.subtle.exportKey('raw', subPair.publicKey)) as ArrayBuffer
  );
  const authSecret = new Uint8Array(16);
  crypto.getRandomValues(authSecret);

  const message = JSON.stringify({ title: 'Új bejegyzés', body: 'Róma 1. nap', url: 'https://utiranyonline.hu/' });
  const encrypted = await encryptWebPushPayload(
    message,
    base64UrlEncode(subPubRaw),
    base64UrlEncode(authSecret)
  );

  // Parse RFC 8188 header: salt(16) || rs(4) || idlen(1=65) || asPub(65) || ciphertext
  assert.ok(encrypted.length > 86);
  const salt = encrypted.slice(0, 16);
  const rs = new DataView(encrypted.buffer, encrypted.byteOffset + 16, 4).getUint32(0, false);
  const idlen = encrypted[20];
  assert.equal(rs, 4096);
  assert.equal(idlen, 65);
  const asPubRaw = encrypted.slice(21, 86);
  const ciphertext = encrypted.slice(86);

  // Decrypt on the subscriber side to verify RFC 8291 compliance
  const asPubKey = await crypto.subtle.importKey(
    'raw',
    asPubRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = new Uint8Array(
    (await crypto.subtle.deriveBits(
      { name: 'ECDH', public: asPubKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      subPair.privateKey,
      256
    )) as ArrayBuffer
  );
  const hmac = async (k: Uint8Array, d: Uint8Array) => {
    const key = await crypto.subtle.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array((await crypto.subtle.sign('HMAC', key, d)) as ArrayBuffer);
  };
  const concat = (...arrs: Uint8Array[]) => {
    const out = new Uint8Array(arrs.reduce((s, a) => s + a.length, 0));
    let o = 0;
    for (const a of arrs) {
      out.set(a, o);
      o += a.length;
    }
    return out;
  };
  const enc = new TextEncoder();
  const prkKey = await hmac(authSecret, sharedBits);
  const ikm = (await hmac(prkKey, concat(enc.encode('WebPush: info\0'), subPubRaw, asPubRaw, new Uint8Array([1])))).slice(0, 32);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const decrypted = new Uint8Array(
    (await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aesKey, ciphertext)) as ArrayBuffer
  );
  assert.equal(decrypted[decrypted.length - 1], 2);
  const decodedText = new TextDecoder().decode(decrypted.slice(0, -1));
  assert.equal(decodedText, message);
});

test('password hashing, verification, and account validators', async () => {
  const hash1 = await hashPassword('TitkosJelszo123!');
  const hash2 = await hashPassword('TitkosJelszo123!');
  assert.notEqual(hash1, hash2); // unique random salt per hash
  assert.equal(await verifyPassword('TitkosJelszo123!', hash1), true);
  assert.equal(await verifyPassword('RosszJelszo123!', hash1), false);
  assert.equal(await verifyPassword('TitkosJelszo123!', 'invalid-format'), false);

  assert.equal(normalizeUsername('  Nagy.Mama_2026  '), 'nagy.mama_2026');
  assert.equal(normalizeUsername('ab'), null);
  assert.equal(normalizeUsername('rossz nev'), null);

  assert.equal(validatePassword('1234567'), 'A jelszónak legalább 8 karakter hosszúnak kell lennie.');
  assert.equal(validatePassword('12345678'), null);

  assert.equal(validateProfilePicture(null).valid, true);
  assert.equal(validateProfilePicture('https://example.com/a.jpg').valid, true);
  assert.equal(validateProfilePicture('data:image/jpeg;base64,/9j/4AAQ').valid, true);
  assert.equal(validateProfilePicture('javascript:alert(1)').valid, false);

  const token = generateRandomToken(32);
  assert.ok(token.length >= 40);
  const digest = await sha256Hex(token);
  assert.equal(digest.length, 64);

  const resetUrl = buildPasswordResetUrl({ SITE_URL: 'https://utiranyonline.hu/' }, token);
  assert.ok(resetUrl.startsWith('https://utiranyonline.hu/#/jelszo-visszaallitas?token='));
  const resetEmail = buildPasswordResetEmail({
    to: 'nagyi@example.com',
    userName: 'Nagyi',
    resetUrl,
  });
  assert.ok(resetEmail.html.includes(resetUrl));
  assert.ok(resetEmail.text.includes('Ez egy automatikus email. Értesítések kezelése:'));
});

test('parseDayText parses standalone img: lines into inline media blocks', () => {
  const input = `
# Római séta

Első bekezdés.

img: my_image_1.jpg; my_image_2.jpg; clip.mp4;

Második bekezdés.
img: solo.png
`;
  const parsed = parseDayText(input);
  assert.equal(parsed.title, 'Római séta');
  assert.match(
    parsed.html,
    /<div class="inline-media-block" data-media-names="my_image_1\.jpg;my_image_2\.jpg;clip\.mp4"><\/div>/
  );
  assert.match(
    parsed.html,
    /<div class="inline-media-block" data-media-names="solo\.png"><\/div>/
  );
  assert.ok(parsed.html.includes('<p>Első bekezdés.</p>'));
  assert.ok(parsed.html.includes('<p>Második bekezdés.</p>'));
});

test('parseTripText parses Hungarian & English trip metadata and múltbeli utazás flag', () => {
  const pastTrip = parseTripText(`
Név: Toszkánai körút
Dátum: 2024. július 10–18.
Utasok: Anya, Apa, Gergő, Anna
Borító: 03_nap/IMG_2045.jpg
Múltbeli utazás: igen
`);
  assert.equal(pastTrip.title, 'Toszkánai körút');
  assert.equal(pastTrip.date, '2024. július 10–18.');
  assert.equal(pastTrip.passengers, 'Anya, Apa, Gergő, Anna');
  assert.equal(pastTrip.cover, '03_nap/IMG_2045.jpg');
  assert.equal(pastTrip.isPastTrip, true);

  const standaloneFlag = parseTripText(`
# Római kirándulás
date: 2026-07-12
passengers: Gergő, Anna
cover: colosseum.jpg
múltbeli utazás
`);
  assert.equal(standaloneFlag.title, 'Római kirándulás');
  assert.equal(standaloneFlag.date, '2026-07-12');
  assert.equal(standaloneFlag.passengers, 'Gergő, Anna');
  assert.equal(standaloneFlag.cover, 'colosseum.jpg');
  assert.equal(standaloneFlag.isPastTrip, true);

  const activeTrip = parseTripText(`
Cím: Norvégia 2026
Múltbeli utazás: nem
`);
  assert.equal(activeTrip.title, 'Norvégia 2026');
  assert.equal(activeTrip.isPastTrip, false);
});
