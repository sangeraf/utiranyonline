import {
  addDayComment,
  deleteDayComment,
  editDayComment,
  fetchDaySocial,
  publishDayPost,
  toggleDayLike,
} from '../api';
import type { CommentItem, DaySocial } from '../types';

const THUMBS_UP_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M7 10v12"/>
  <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>
</svg>`;

const EYE_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
  <circle cx="12" cy="12" r="3"/>
</svg>`;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatHuDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('hu-HU', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function renderAvatar(name: string, picture: string | null, cls = 'social-avatar'): string {
  if (picture) {
    return `<img class="${cls}" src="${escapeHtml(picture)}" alt="" referrerpolicy="no-referrer" />`;
  }
  const initial = (name || '?').charAt(0).toUpperCase();
  return `<span class="${cls}">${escapeHtml(initial)}</span>`;
}

export async function mountDaySocial(
  container: HTMLElement,
  dayId: string,
  tripId: string,
  isAdmin: boolean,
  highlightCommentId?: number,
  tripIsPast = false
): Promise<void> {
  container.innerHTML = `<div class="social-loading">Interakciók betöltése...</div>`;

  let state: DaySocial;
  try {
    state = await fetchDaySocial(dayId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Nem sikerült betölteni a hozzászólásokat.';
    container.innerHTML = `<div class="error-banner">${escapeHtml(msg)}</div>`;
    return;
  }

  let editingCommentId: number | null = null;
  let replyingTo: CommentItem | null = null;
  let errorMsg: string | null = null;
  let publishStatusMsg: string | null = null;

  const snippet = (text: string, max = 110): string => {
    const oneLine = text.replace(/\s+/g, ' ').trim();
    return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
  };

  const render = () => {
    const likeNames = state.likes.users.map((u) => u.name).join(', ');
    const likesHtml = `
      <div class="social-like-row">
        <button
          type="button"
          class="btn like-btn ${state.likes.likedByMe ? 'liked' : ''}"
          id="day-like-btn"
          aria-pressed="${state.likes.likedByMe ? 'true' : 'false'}"
        >
          ${THUMBS_UP_SVG}
          <span>Tetszik</span>
          <span class="like-count">${state.likes.count}</span>
        </button>
        ${
          state.likes.count > 0
            ? `<div class="like-users">
                <div class="avatar-stack">
                  ${state.likes.users.slice(0, 6).map((u) => renderAvatar(u.name, u.picture, 'mini-avatar')).join('')}
                </div>
                <span class="like-names" title="${escapeHtml(likeNames)}">${escapeHtml(likeNames)}</span>
              </div>`
            : `<span class="like-names muted">Legyél az első, akinek tetszik!</span>`
        }
      </div>
    `;

    const publishHtml = isAdmin
      ? state.notification
        ? `
          <div class="publish-box publish-box-done">
            <div class="publish-box-info">
              <strong>Közzétéve</strong>
              <span>
                ${escapeHtml(formatHuDateTime(state.notification.publishedAt))} •
                ${state.notification.emailsSent} e-mail kiküldve
                ${state.notification.fbPostId ? ' • Facebook-poszt elküldve' : ''}
              </span>
            </div>
            ${publishStatusMsg ? `<div class="publish-status-note">${escapeHtml(publishStatusMsg)}</div>` : ''}
          </div>
        `
        : tripIsPast
          ? `
            <div class="publish-box publish-box-past">
              <div class="publish-box-info">
                <strong>Múltbeli utazás</strong>
                <span>Múltbeli utazás bejegyzéseiről nem küldhető értesítés.</span>
              </div>
            </div>
          `
          : `
            <div class="publish-box">
              <div class="publish-box-info">
                <strong>Bejegyzés közzététele</strong>
                <span>Facebook-oldal poszt + e-mail értesítés a feliratkozott felhasználóknak.</span>
              </div>
              <button type="button" class="btn btn-primary" id="publish-day-btn">
                Közzététel és értesítés küldése
              </button>
            </div>
          `
      : '';

    const viewsHtml =
      state.views !== null
        ? `
          <div class="views-box">
            <div class="views-header">
              ${EYE_SVG}
              <strong>Látta (${state.views.length})</strong>
              <span class="views-badge">Csak adminnak látható</span>
            </div>
            ${
              state.views.length === 0
                ? `<div class="views-empty">Még senki más nem nyitotta meg ezt a napot.</div>`
                : `<ul class="views-list">
                    ${state.views
                      .map(
                        (v) => `
                          <li class="view-item">
                            ${renderAvatar(v.name, v.picture, 'mini-avatar')}
                            <span class="view-name">${escapeHtml(v.name)}</span>
                            <span class="view-time">${escapeHtml(formatHuDateTime(v.lastSeenAt))}</span>
                          </li>
                        `
                      )
                      .join('')}
                  </ul>`
            }
          </div>
        `
        : '';

    const commentsHtml = `
      <div class="comments-block">
        <h2 class="comments-heading">Hozzászólások (${state.comments.length})</h2>
        ${errorMsg ? `<div class="error-banner" style="margin:0 0 1rem;">${escapeHtml(errorMsg)}</div>` : ''}
        ${
          state.comments.length === 0
            ? `<p class="comments-empty">Még nincs hozzászólás. Írj egyet alul!</p>`
            : `<div class="comments-list">
                ${state.comments.map((c) => renderCommentCard(c, editingCommentId === c.id)).join('')}
              </div>`
        }
        <form class="comment-form" id="new-comment-form">
          ${
            replyingTo
              ? `<div class="reply-banner">
                  <div class="reply-banner-content">
                    <div class="reply-banner-label">Válasz <strong>${escapeHtml(replyingTo.userName)}</strong> hozzászólására</div>
                    <div class="reply-banner-snippet">${escapeHtml(snippet(replyingTo.body))}</div>
                  </div>
                  <button type="button" class="reply-banner-close" id="cancel-reply-btn" aria-label="Válasz megszakítása">&times;</button>
                </div>`
              : ''
          }
          <textarea
            id="new-comment-input"
            class="comment-textarea"
            rows="3"
            maxlength="2000"
            placeholder="${replyingTo ? `Válasz ${escapeHtml(replyingTo.userName)} részére...` : 'Írj hozzászólást...'}"
            required
          ></textarea>
          <div class="comment-form-actions">
            <button type="submit" class="btn btn-primary" id="new-comment-submit">Küldés</button>
          </div>
        </form>
      </div>
    `;

    container.innerHTML = `
      ${likesHtml}
      ${publishHtml}
      ${viewsHtml}
      ${commentsHtml}
    `;

    bindEvents();
  };

  const renderCommentCard = (c: CommentItem, isEditing: boolean): string => {
    const editedTag = c.updatedAt ? ` <span class="comment-edited">(szerkesztve)</span>` : '';
    const bodyHtml = isEditing
      ? `
        <form class="comment-edit-form" data-comment-id="${c.id}">
          <textarea class="comment-textarea" rows="3" maxlength="2000" required>${escapeHtml(c.body)}</textarea>
          <div class="comment-edit-actions">
            <button type="submit" class="btn btn-primary">Mentés</button>
            <button type="button" class="btn comment-cancel-edit">Mégse</button>
          </div>
        </form>
      `
      : `<div class="comment-body">${escapeHtml(c.body).replace(/\n/g, '<br>')}</div>`;

    const quoteHtml = c.replyTo
      ? `
        <button type="button" class="comment-quote" data-jump-comment-id="${c.replyTo.id}">
          <span class="comment-quote-author">${escapeHtml(c.replyTo.userName)}</span>
          <span class="comment-quote-text">${escapeHtml(snippet(c.replyTo.body))}</span>
        </button>
      `
      : '';

    const actionsHtml = !isEditing
      ? `
        <div class="comment-actions">
          <button type="button" class="text-btn comment-reply-btn" data-comment-id="${c.id}">Válasz</button>
          ${c.canEdit ? `<button type="button" class="text-btn comment-edit-btn" data-comment-id="${c.id}">Szerkesztés</button>` : ''}
          ${c.canDelete ? `<button type="button" class="text-btn text-btn-danger comment-delete-btn" data-comment-id="${c.id}">Törlés</button>` : ''}
        </div>
      `
      : '';

    return `
      <div class="comment-card" id="comment-${c.id}" data-comment-id="${c.id}">
        <div class="comment-head">
          <div class="comment-author">
            ${renderAvatar(c.userName, c.userPicture, 'social-avatar')}
            <div>
              <div class="comment-name">${escapeHtml(c.userName)}</div>
              <div class="comment-time">${escapeHtml(formatHuDateTime(c.createdAt))}${editedTag}</div>
            </div>
          </div>
          ${actionsHtml}
        </div>
        ${quoteHtml}
        ${bodyHtml}
      </div>
    `;
  };

  const bindEvents = () => {
    // Publish day (admin: FB page post + subscriber emails)
    const publishBtn = container.querySelector('#publish-day-btn') as HTMLButtonElement | null;
    publishBtn?.addEventListener('click', async () => {
      if (
        !window.confirm(
          'Biztosan közzéteszed ezt a bejegyzést a Facebook-oldalon és kiküldöd az e-mail értesítéseket a feliratkozóknak?'
        )
      ) {
        return;
      }
      publishBtn.disabled = true;
      errorMsg = null;
      publishStatusMsg = null;
      try {
        const res = await publishDayPost(tripId, dayId);
        state.notification = res.notification;
        const notes: string[] = [];
        if (res.fbPosted) notes.push('Facebook-poszt sikeresen közzétéve');
        else if (res.fbError) notes.push(`Facebook hiba: ${res.fbError}`);
        else if (res.fbSkipped) notes.push('Facebook-oldal még nincs beállítva');

        if (!res.emailConfigured) notes.push('E-mail küldés még nincs beállítva');
        else if (res.emailsFailed > 0) {
          notes.push(`${res.emailsSent} e-mail elküldve, ${res.emailsFailed} sikertelen`);
        }
        publishStatusMsg = notes.join(' • ') || null;
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült a közzététel.';
      }
      render();
    });

    // Toggle like
    const likeBtn = container.querySelector('#day-like-btn') as HTMLButtonElement | null;
    likeBtn?.addEventListener('click', async () => {
      likeBtn.disabled = true;
      errorMsg = null;
      try {
        state.likes = await toggleDayLike(dayId);
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült módosítani a kedvelést.';
      }
      render();
    });

    // Create comment
    const newForm = container.querySelector('#new-comment-form') as HTMLFormElement | null;
    newForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = container.querySelector('#new-comment-input') as HTMLTextAreaElement;
      const submitBtn = container.querySelector('#new-comment-submit') as HTMLButtonElement;
      const text = input.value.trim();
      if (!text) return;

      submitBtn.disabled = true;
      errorMsg = null;
      try {
        const created = await addDayComment(dayId, text, replyingTo?.id ?? null, tripId);
        state.comments = [...state.comments, created];
        replyingTo = null;
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült elküldeni a hozzászólást.';
      }
      render();
    });

    // Reply to comment
    container.querySelectorAll<HTMLButtonElement>('.comment-reply-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const commentId = Number(btn.dataset.commentId);
        const target = state.comments.find((c) => c.id === commentId) || null;
        if (!target) return;
        replyingTo = target;
        errorMsg = null;
        render();
        const input = container.querySelector('#new-comment-input') as HTMLTextAreaElement | null;
        input?.focus();
        input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    // Cancel reply
    container.querySelector('#cancel-reply-btn')?.addEventListener('click', () => {
      replyingTo = null;
      render();
    });

    // Jump to quoted comment
    container.querySelectorAll<HTMLButtonElement>('.comment-quote').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = Number(btn.dataset.jumpCommentId);
        const el = container.querySelector(`#comment-${targetId}`) as HTMLElement | null;
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('comment-highlight');
        void el.offsetWidth;
        el.classList.add('comment-highlight');
      });
    });

    // Start editing comment
    container.querySelectorAll<HTMLButtonElement>('.comment-edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCommentId = Number(btn.dataset.commentId);
        errorMsg = null;
        render();
      });
    });

    // Cancel edit
    container.querySelectorAll<HTMLButtonElement>('.comment-cancel-edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingCommentId = null;
        render();
      });
    });

    // Submit edit
    container.querySelectorAll<HTMLFormElement>('.comment-edit-form').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const commentId = Number(form.dataset.commentId);
        const textarea = form.querySelector('textarea') as HTMLTextAreaElement;
        const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;
        const text = textarea.value.trim();
        if (!text) return;

        submitBtn.disabled = true;
        errorMsg = null;
        try {
          const updated = await editDayComment(dayId, commentId, text);
          state.comments = state.comments.map((c) => (c.id === commentId ? updated : c));
          editingCommentId = null;
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült menteni a módosítást.';
        }
        render();
      });
    });

    // Delete comment
    container.querySelectorAll<HTMLButtonElement>('.comment-delete-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const commentId = Number(btn.dataset.commentId);
        if (!window.confirm('Biztosan törlöd ezt a hozzászólást?')) return;
        btn.disabled = true;
        errorMsg = null;
        try {
          await deleteDayComment(dayId, commentId);
          state.comments = state.comments
            .filter((c) => c.id !== commentId)
            .map((c) => (c.replyTo?.id === commentId ? { ...c, replyTo: null } : c));
          if (editingCommentId === commentId) editingCommentId = null;
          if (replyingTo?.id === commentId) replyingTo = null;
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült törölni a hozzászólást.';
        }
        render();
      });
    });
  };

  render();

  if (highlightCommentId) {
    const targetEl = container.querySelector(`#comment-${highlightCommentId}`) as HTMLElement | null;
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl.classList.add('comment-highlight');
      window.setTimeout(() => targetEl.classList.remove('comment-highlight'), 2000);
    }
  }
}
