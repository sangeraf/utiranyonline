import { fetchMyComments } from '../api';
import type { UserCommentItem } from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('hu-HU', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function snippet(text: string, max = 110): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function renderCommentCard(c: UserCommentItem): string {
  const href = c.tripId
    ? `#/utazas/${encodeURIComponent(c.tripId)}/nap/${encodeURIComponent(c.dayId)}?comment=${c.id}`
    : null;
  const locationLabel =
    c.tripTitle && c.dayTitle
      ? `${c.tripTitle} — ${c.dayTitle}`
      : c.dayTitle || c.tripTitle || 'Bejegyzés';

  const inner = `
    <div class="my-comment-head">
      <strong class="my-comment-location">${escapeHtml(locationLabel)}</strong>
      <span class="comment-time">
        ${escapeHtml(formatDate(c.createdAt))}${c.updatedAt ? ' (szerkesztve)' : ''}
      </span>
    </div>
    ${
      c.replyTo
        ? `<div class="comment-reply-quote my-comment-quote">
            <span class="reply-quote-author">${escapeHtml(c.replyTo.userName)}</span>
            <span class="reply-quote-text">${escapeHtml(snippet(c.replyTo.body))}</span>
          </div>`
        : ''
    }
    <p class="comment-body">${escapeHtml(c.body)}</p>
    ${href ? `<span class="my-comment-link-hint">Ugrás a bejegyzéshez &rarr;</span>` : ''}
  `;

  if (href) {
    return `<a class="my-comment-card" href="${href}">${inner}</a>`;
  }
  return `<div class="my-comment-card my-comment-card-orphan">${inner}</div>`;
}

export async function mountMyCommentsView(
  container: HTMLElement,
  forceRefresh = false
): Promise<void> {
  const comments = await fetchMyComments(forceRefresh);

  container.innerHTML = `
    <a class="back-link" href="#/">&larr; Összes utazás</a>
    <div class="page-toolbar">
      <div>
        <h1 class="page-title">Hozzászólásaim</h1>
        <p class="page-subtitle">${comments.length} hozzászólás</p>
      </div>
    </div>
    ${
      comments.length === 0
        ? `<div class="state-box">Még nem írtál hozzászólást egyik naphoz sem.</div>`
        : `<div class="my-comments-list">${comments.map(renderCommentCard).join('')}</div>`
    }
  `;
}
