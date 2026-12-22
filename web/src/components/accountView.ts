import { updateNotificationPrefs } from '../api';
import type { UserInfo } from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function mountAccountView(
  container: HTMLElement,
  initialUser: UserInfo,
  onUserChange: (user: UserInfo) => void
): void {
  let user = initialUser;
  let errorMsg: string | null = null;
  let successMsg: string | null = null;

  const render = () => {
    container.innerHTML = `
      <a class="back-link" href="#/">&larr; Összes utazás</a>
      <div class="page-toolbar">
        <div>
          <h1 class="page-title">Fiókom</h1>
          <p class="page-subtitle">A fiókod adatai és az e-mail értesítési beállítások.</p>
        </div>
      </div>

      ${errorMsg ? `<div class="error-banner" style="margin:0 0 1.25rem;">${escapeHtml(errorMsg)}</div>` : ''}
      ${successMsg ? `<div class="success-banner" style="margin:0 0 1.25rem;">${escapeHtml(successMsg)}</div>` : ''}

      <div class="account-providers">
        <div class="user-row">
          <div class="user-row-main">
            <div class="provider-icon provider-google">G</div>
            <div class="user-row-info">
              <div class="user-row-top">
                <strong>${escapeHtml(user.name)}</strong>
                <span class="status-badge badge-active">Google-fiók</span>
              </div>
              <div class="user-row-meta">${escapeHtml(user.email)}</div>
            </div>
          </div>
        </div>
      </div>

      <section class="notify-prefs">
        <h2 class="account-section-title">E-mail értesítések</h2>
        <p class="account-section-desc">
          Válaszd ki, mely eseményekről szeretnél e-mail értesítést kapni.
        </p>
        <div class="notify-list">
          <label class="toggle-row">
            <span class="toggle-text">
              <strong>Új bejegyzések</strong>
              <span>Értesítés, amikor új utazási nap jelenik meg.</span>
            </span>
            <input
              type="checkbox"
              class="notify-checkbox"
              data-pref="notifyNewPosts"
              ${user.notifyNewPosts ? 'checked' : ''}
            />
          </label>
          <label class="toggle-row">
            <span class="toggle-text">
              <strong>Válaszok a hozzászólásaimra</strong>
              <span>Értesítés, ha valaki válaszol egy hozzászólásodra.</span>
            </span>
            <input
              type="checkbox"
              class="notify-checkbox"
              data-pref="notifyCommentReplies"
              ${user.notifyCommentReplies ? 'checked' : ''}
            />
          </label>
          ${
            user.isAdmin
              ? `<label class="toggle-row">
                  <span class="toggle-text">
                    <strong>Minden új hozzászólás (admin)</strong>
                    <span>Értesítés bármelyik bejegyzéshez érkező új hozzászólásról.</span>
                  </span>
                  <input
                    type="checkbox"
                    class="notify-checkbox"
                    data-pref="notifyAllComments"
                    ${user.notifyAllComments ? 'checked' : ''}
                  />
                </label>`
              : ''
          }
        </div>
      </section>
    `;

    container.querySelectorAll<HTMLInputElement>('.notify-checkbox').forEach((checkbox) => {
      checkbox.addEventListener('change', async () => {
        const pref = checkbox.dataset.pref as
          | 'notifyNewPosts'
          | 'notifyCommentReplies'
          | 'notifyAllComments';
        checkbox.disabled = true;
        errorMsg = null;
        successMsg = null;
        try {
          user = await updateNotificationPrefs({ [pref]: checkbox.checked });
          onUserChange(user);
          successMsg = 'Értesítési beállítás mentve.';
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült menteni a beállítást.';
        }
        render();
      });
    });
  };

  render();
}
