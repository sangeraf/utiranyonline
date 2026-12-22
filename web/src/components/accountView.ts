import {
  linkFacebookAccount,
  linkGoogleAccount,
  unlinkFacebookAccount,
  unlinkGoogleAccount,
  updateNotificationPrefs,
} from '../api';
import { CONFIG } from '../config';
import { requestFacebookAccessToken } from '../facebook';
import type { UserInfo } from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRealEmail(email: string): boolean {
  return Boolean(email && !email.endsWith('@facebook.local'));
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
    const hasGoogle = user.hasGoogle ?? isRealEmail(user.email);
    const hasFacebook = Boolean(user.hasFacebook);
    const fbEnabled = CONFIG.facebookEnabled;
    const fbConfigured = Boolean(fbEnabled && (CONFIG.facebookAppId || CONFIG.demoMode));
    const canUnlinkGoogle = fbEnabled && hasGoogle && hasFacebook && !user.isSuperAdmin;
    const canUnlinkFacebook = hasFacebook && hasGoogle;

    container.innerHTML = `
      <a class="back-link" href="#/">&larr; Összes utazás</a>
      <div class="page-toolbar">
        <div>
          <h1 class="page-title">Fiókom</h1>
          <p class="page-subtitle">${
            fbEnabled
              ? 'Kapcsold össze Google- és Facebook-fiókodat, hogy mindkettővel ugyanabba a fiókba tudj belépni.'
              : 'A bejelentkezéshez kapcsolt fiókod adatai.'
          }</p>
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
                <strong>Google</strong>
                <span class="status-badge ${hasGoogle ? 'badge-active' : 'badge-blocked'}">
                  ${hasGoogle ? 'Összekapcsolva' : 'Nincs összekapcsolva'}
                </span>
              </div>
              <div class="user-row-meta">
                ${
                  hasGoogle
                    ? escapeHtml(user.email)
                    : 'Kapcsolj össze egy Google-fiókot a bejelentkezéshez.'
                }
              </div>
            </div>
          </div>
          <div class="user-row-actions">
            ${
              hasGoogle
                ? canUnlinkGoogle
                  ? `<button type="button" class="btn btn-danger-outline" id="unlink-google-btn">Leválasztás</button>`
                  : ''
                : `<div id="link-google-slot"></div>`
            }
          </div>
        </div>

        ${
          fbEnabled
            ? `<div class="user-row">
          <div class="user-row-main">
            <div class="provider-icon provider-facebook">f</div>
            <div class="user-row-info">
              <div class="user-row-top">
                <strong>Facebook</strong>
                <span class="status-badge ${hasFacebook ? 'badge-active' : 'badge-blocked'}">
                  ${hasFacebook ? 'Összekapcsolva' : 'Nincs összekapcsolva'}
                </span>
              </div>
              <div class="user-row-meta">
                ${
                  hasFacebook
                    ? escapeHtml(user.facebookName || 'Összekapcsolt Facebook-fiók')
                    : fbConfigured
                      ? 'Kapcsolj össze egy Facebook-fiókot a bejelentkezéshez.'
                      : 'A Facebook bejelentkezés még nincs beállítva ezen az oldalon.'
                }
              </div>
            </div>
          </div>
          <div class="user-row-actions">
            ${
              hasFacebook
                ? canUnlinkFacebook
                  ? `<button type="button" class="btn btn-danger-outline" id="unlink-fb-btn">Leválasztás</button>`
                  : ''
                : fbConfigured
                  ? `<button type="button" class="btn btn-facebook" id="link-fb-btn">Összekapcsolás</button>`
                  : ''
            }
          </div>
        </div>`
            : ''
        }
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

    bindEvents();
  };

  const bindEvents = () => {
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

    const linkFbBtn = container.querySelector('#link-fb-btn') as HTMLButtonElement | null;
    linkFbBtn?.addEventListener('click', async () => {
      linkFbBtn.disabled = true;
      errorMsg = null;
      successMsg = null;
      try {
        const accessToken = await requestFacebookAccessToken();
        user = await linkFacebookAccount(accessToken);
        onUserChange(user);
        successMsg = 'A Facebook-fiókod sikeresen össze lett kapcsolva!';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült összekapcsolni a Facebook-fiókot.';
      }
      render();
    });

    const unlinkFbBtn = container.querySelector('#unlink-fb-btn') as HTMLButtonElement | null;
    unlinkFbBtn?.addEventListener('click', async () => {
      if (!window.confirm('Biztosan leválasztod a Facebook-fiókodat?')) return;
      unlinkFbBtn.disabled = true;
      errorMsg = null;
      successMsg = null;
      try {
        user = await unlinkFacebookAccount();
        onUserChange(user);
        successMsg = 'A Facebook-fiók le lett választva.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült leválasztani a Facebook-fiókot.';
      }
      render();
    });

    const unlinkGoogleBtn = container.querySelector('#unlink-google-btn') as HTMLButtonElement | null;
    unlinkGoogleBtn?.addEventListener('click', async () => {
      if (!window.confirm('Biztosan leválasztod a Google-fiókodat?')) return;
      unlinkGoogleBtn.disabled = true;
      errorMsg = null;
      successMsg = null;
      try {
        user = await unlinkGoogleAccount();
        onUserChange(user);
        successMsg = 'A Google-fiók le lett választva.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült leválasztani a Google-fiókot.';
      }
      render();
    });

    const linkGoogleSlot = container.querySelector('#link-google-slot') as HTMLElement | null;
    if (linkGoogleSlot) {
      if (CONFIG.demoMode) {
        linkGoogleSlot.innerHTML = `<button type="button" class="btn btn-primary" id="demo-link-google">Google összekapcsolása</button>`;
        linkGoogleSlot.querySelector('#demo-link-google')?.addEventListener('click', async () => {
          errorMsg = null;
          user = await linkGoogleAccount('demo');
          onUserChange(user);
          successMsg = 'A Google-fiókod sikeresen össze lett kapcsolva!';
          render();
        });
      } else if (CONFIG.googleClientId && window.google?.accounts?.id) {
        window.google.accounts.id.initialize({
          client_id: CONFIG.googleClientId,
          callback: async (response) => {
            errorMsg = null;
            successMsg = null;
            try {
              user = await linkGoogleAccount(response.credential);
              onUserChange(user);
              successMsg = 'A Google-fiókod sikeresen össze lett kapcsolva!';
            } catch (err) {
              errorMsg =
                err instanceof Error ? err.message : 'Nem sikerült összekapcsolni a Google-fiókot.';
            }
            render();
          },
        });
        window.google.accounts.id.renderButton(linkGoogleSlot, {
          theme: 'outline',
          size: 'medium',
          text: 'signin',
          shape: 'pill',
          locale: 'hu',
        });
      }
    }
  };

  render();
}
