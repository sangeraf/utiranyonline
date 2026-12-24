export interface ParsedDayPost {
  title: string | null;
  date: string | null;
  cover: string | null;
  html: string;
}

export interface ParsedTripMeta {
  title: string | null;
  date: string | null;
  passengers: string | null;
  cover: string | null;
  isPastTrip: boolean;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Formats inline markdown on already HTML-escaped text:
 * - **bold** -> <strong>bold</strong>
 * - __underline__ -> <u>underline</u>
 * - *italic* -> <em>italic</em>
 */
export function formatInline(raw: string): string {
  let text = escapeHtml(raw);

  // Process bold (**...**) and underline (__...__) first so single * doesn't eat **
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__(.+?)__/g, '<u>$1</u>');
  text = text.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');

  return text;
}

const META_DATE_RE = /^(?:date|dátum|datum)\s*:\s*(.*)$/i;
const META_COVER_RE = /^(?:cover|borító|borito)\s*:\s*(.*)$/i;
const UNORDERED_ITEM_RE = /^(?:[-*•])\s+(.*)$/;
const ORDERED_ITEM_RE = /^\d+\.\s+(.*)$/;
const VIDEO_PREFIX_RE = /^(?:video|videó|youtube)\s*:\s*(.+)$/i;
const INLINE_MEDIA_RE = /^img\s*:\s*(.+)$/i;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extracts a YouTube video ID from a standalone YouTube URL or `video: <url>` line.
 * Supports youtube.com/watch?v=, youtu.be/, youtube.com/shorts/, youtube.com/embed/.
 */
export function extractYouTubeVideoId(line: string): string | null {
  const trimmed = line.trim();
  const prefixMatch = trimmed.match(VIDEO_PREFIX_RE);
  const candidate = (prefixMatch ? prefixMatch[1] : trimmed).trim();
  if (!/^https?:\/\/\S+$/i.test(candidate)) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  let id: string | null = null;

  if (host === 'youtu.be') {
    id = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') {
      id = parsed.searchParams.get('v');
    } else if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') {
      id = parts[1] ?? null;
    }
  }

  return id && YOUTUBE_ID_RE.test(id) ? id : null;
}

export function parseDayText(input: string): ParsedDayPost {
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  let date: string | null = null;
  let cover: string | null = null;
  let title: string | null = null;

  // 1. Parse optional top metadata lines (date:, cover:)
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed === '') {
      idx++;
      continue;
    }
    const dateMatch = trimmed.match(META_DATE_RE);
    if (dateMatch) {
      const val = dateMatch[1].trim();
      if (val) date = val;
      idx++;
      continue;
    }
    const coverMatch = trimmed.match(META_COVER_RE);
    if (coverMatch) {
      const val = coverMatch[1].trim();
      if (val) cover = val;
      idx++;
      continue;
    }
    break;
  }

  // 2. Parse constrained markdown blocks
  const htmlParts: string[] = [];
  let paragraphLines: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const joined = paragraphLines.map((l) => formatInline(l)).join('<br>');
    htmlParts.push(`<p>${joined}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    const itemsHtml = listItems.map((item) => `<li>${formatInline(item)}</li>`).join('');
    htmlParts.push(`<${listType}>${itemsHtml}</${listType}>`);
    listType = null;
    listItems = [];
  };

  for (; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (trimmed === '') {
      flushParagraph();
      flushList();
      continue;
    }

    // Headings: #, ##, ###
    if (trimmed.startsWith('### ')) {
      flushParagraph();
      flushList();
      htmlParts.push(`<h3>${formatInline(trimmed.slice(4).trim())}</h3>`);
      continue;
    }
    if (trimmed.startsWith('## ')) {
      flushParagraph();
      flushList();
      htmlParts.push(`<h2>${formatInline(trimmed.slice(3).trim())}</h2>`);
      continue;
    }
    if (trimmed.startsWith('# ')) {
      flushParagraph();
      flushList();
      const headingText = trimmed.slice(2).trim();
      if (title === null) {
        // First # heading is the post title (rendered in the article header, not duplicated in body)
        title = headingText;
      } else {
        htmlParts.push(`<h2>${formatInline(headingText)}</h2>`);
      }
      continue;
    }

    // Single-level unordered list
    const ulMatch = trimmed.match(UNORDERED_ITEM_RE);
    if (ulMatch) {
      flushParagraph();
      if (listType !== 'ul') {
        flushList();
        listType = 'ul';
      }
      listItems.push(ulMatch[1].trim());
      continue;
    }

    // Single-level ordered list
    const olMatch = trimmed.match(ORDERED_ITEM_RE);
    if (olMatch) {
      flushParagraph();
      if (listType !== 'ol') {
        flushList();
        listType = 'ol';
      }
      listItems.push(olMatch[1].trim());
      continue;
    }

    // Standalone `img: file1.jpg; file2.mp4` inline Drive media block
    const inlineMediaMatch = trimmed.match(INLINE_MEDIA_RE);
    if (inlineMediaMatch) {
      const names = inlineMediaMatch[1]
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.length > 0) {
        flushParagraph();
        flushList();
        htmlParts.push(
          `<div class="inline-media-block" data-media-names="${escapeHtml(names.join(';'))}"></div>`
        );
        continue;
      }
    }

    // Standalone YouTube URL or `video: <youtube-url>`
    const ytId = extractYouTubeVideoId(trimmed);
    if (ytId) {
      flushParagraph();
      flushList();
      htmlParts.push(
        `<div class="video-embed"><iframe src="https://www.youtube-nocookie.com/embed/${ytId}" title="YouTube videó" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`
      );
      continue;
    }

    // Regular text line -> paragraph
    flushList();
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushList();

  return {
    title,
    date,
    cover,
    html: htmlParts.join('\n'),
  };
}

const TRIP_TITLE_RE = /^(?:name|név|nev|title|cím|cim)\s*:\s*(.*)$/i;
const TRIP_DATE_RE = /^(?:date|dátum|datum|időpont|idopont)\s*:\s*(.*)$/i;
const TRIP_PASSENGERS_RE = /^(?:passengers|travelers|utasok|utazók|utazok|résztvevők|resztvevok)\s*:\s*(.*)$/i;
const TRIP_COVER_RE = /^(?:cover|borító|borito|borítókép|boritokep)\s*:\s*(.*)$/i;
const TRIP_PAST_KV_RE = /^(?:múltbeli\s+utazás|multbeli\s+utazas|múltbeli|multbeli|past\s+trip|past)\s*:\s*(.*)$/i;
const TRIP_PAST_FLAG_RE = /^(?:múltbeli\s+utazás|multbeli\s+utazas|past\s+trip)$/i;
const FALSY_BOOL_RE = /^(?:nem|no|false|0|hamis)$/i;

export function parseTripText(input: string): ParsedTripMeta {
  const normalized = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  let title: string | null = null;
  let date: string | null = null;
  let passengers: string | null = null;
  let cover: string | null = null;
  let isPastTrip = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('# ') && title === null) {
      const heading = trimmed.slice(2).trim();
      if (heading) title = heading;
      continue;
    }

    const titleMatch = trimmed.match(TRIP_TITLE_RE);
    if (titleMatch) {
      const val = titleMatch[1].trim();
      if (val) title = val;
      continue;
    }

    const dateMatch = trimmed.match(TRIP_DATE_RE);
    if (dateMatch) {
      const val = dateMatch[1].trim();
      if (val) date = val;
      continue;
    }

    const passengersMatch = trimmed.match(TRIP_PASSENGERS_RE);
    if (passengersMatch) {
      const val = passengersMatch[1].trim();
      if (val) passengers = val;
      continue;
    }

    const coverMatch = trimmed.match(TRIP_COVER_RE);
    if (coverMatch) {
      const val = coverMatch[1].trim();
      if (val) cover = val;
      continue;
    }

    const pastKvMatch = trimmed.match(TRIP_PAST_KV_RE);
    if (pastKvMatch) {
      const val = pastKvMatch[1].trim();
      isPastTrip = val === '' ? true : !FALSY_BOOL_RE.test(val);
      continue;
    }

    if (TRIP_PAST_FLAG_RE.test(trimmed)) {
      isPastTrip = true;
      continue;
    }
  }

  return {
    title,
    date,
    passengers,
    cover,
    isPastTrip,
  };
}
