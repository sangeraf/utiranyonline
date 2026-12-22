import assert from 'node:assert/strict';
import test from 'node:test';
import { extractYouTubeVideoId, parseDayText } from '../../shared/parser.ts';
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
  postToFacebookPage,
  sendEmailViaWebhook,
} from '../src/notifications.ts';
import type { DriveFile } from '../src/types.ts';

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
