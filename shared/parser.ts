export interface ParsedDayPost {
  title: string | null;
  date: string | null;
  cover: string | null;
  html: string;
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
