import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDayText } from '../../shared/parser.ts';
import { parseAllowedEmails, signJwt, verifyJwt } from '../src/auth.ts';
import { compareHuNatural, isCoverImage, isTextPostFile, sortPhotos } from '../src/drive.ts';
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

test('sortPhotos orders by EXIF time first, then natural filename', () => {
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
    ['4', '2', '3', '1']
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
