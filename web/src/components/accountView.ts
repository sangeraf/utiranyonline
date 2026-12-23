import { deleteMyAccount, updateNotificationPrefs } from '../api';
import { CONFIG } from '../config';
import {
  canTriggerInstallPrompt,
  disablePushNotifications,
  enablePushNotifications,
  getPushStatus,
  isRunningAsInstalledApp,
  onInstallAvailabilityChange,
  testPushNotification,
  triggerInstallPrompt,
  type PushStatus,
} from '../push';
import type { UserInfo } from '../types';

const FACEBOOK_PAGE_URL = 'https://www.facebook.com/profile.php?id=61597828504151';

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
  onUserChange: (user: UserInfo) => void,
  onAccountDeleted: () => void
): void {
  let user = initialUser;
  let errorMsg: string | null = null;
  let successMsg: string | null = null;
  let showDeleteConfirm = false;
  let deleteChecked = false;
  let deleting = false;
  let pushBusy = false;
  let pushStatus: PushStatus = {
    supported: false,
    serverEnabled: false,
    subscribed: false,
    permission: 'unsupported',
  };
  let pushLoaded = false;

  const refreshPushStatus = async () => {
    pushStatus = await getPushStatus();
    pushLoaded = true;
    render();
  };

  onInstallAvailabilityChange(() => {
    if (document.body.contains(container)) {
      render();
    }
  });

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
                </label>
                <label class="toggle-row">
                  <span class="toggle-text">
                    <strong>Új regisztrációk (admin)</strong>
                    <span>Értesítés, ha új felhasználó kér hozzáférést az oldalhoz.</span>
                  </span>
                  <input
                    type="checkbox"
                    class="notify-checkbox"
                    data-pref="notifyAccessRequests"
                    ${user.notifyAccessRequests !== false ? 'checked' : ''}
                  />
                </label>`
              : ''
          }
        </div>
      </section>

      <section class="pwa-section">
        <h2 class="account-section-title">Facebook</h2>
        <div class="fb-follow-note">
          <span>Kövesd a Facebook-oldalt, hogy naprakész maradj:</span>
          <a href="${FACEBOOK_PAGE_URL}" target="_blank" rel="noopener noreferrer">${FACEBOOK_PAGE_URL}</a>
        </div>
      </section>

      <section class="pwa-section">
        <h2 class="account-section-title">Telefonos alkalmazás és értesítések</h2>
        <p class="account-section-desc">
          Tedd ki az Útirány Online ikont a telefon kezdőképernyőjére, és kapj azonnali telefonos értesítést minden új bejegyzésről (nem meríti az akkumulátort).
        </p>

        <div class="pwa-cards">
          <div class="pwa-card">
            <div class="pwa-card-info">
              <strong>1. Hozzáadás a kezdőképernyőhöz</strong>
              <span>
                ${
                  isRunningAsInstalledApp()
                    ? 'Az alkalmazás már telepítve van erre a készülékre.'
                    : canTriggerInstallPrompt()
                      ? 'Egyetlen koppintással felteheted a kezdőképernyőre, mint egy rendes alkalmazást.'
                      : 'Android Chrome-ban koppints a jobb felső ⋮ menüre → „Hozzáadás a kezdőképernyőhöz” (iPhone Safari-ban: Megosztás → Főképernyőhöz adás).'
                }
              </span>
            </div>
            <div class="pwa-card-actions">
              ${
                isRunningAsInstalledApp()
                  ? `<span class="status-badge badge-active">Telepítve</span>`
                  : canTriggerInstallPrompt()
                    ? `<button type="button" class="btn btn-primary" id="pwa-install-btn">Hozzáadás a kezdőképernyőhöz</button>`
                    : `<span class="status-badge">Böngésző menüből telepíthető</span>`
              }
            </div>
          </div>

          <div class="pwa-card">
            <div class="pwa-card-info">
              <strong>2. Telefonos (push) értesítések</strong>
              <span>
                ${
                  !pushLoaded
                    ? 'Állapot ellenőrzése…'
                    : !pushStatus.supported
                      ? 'Ez a böngésző nem támogatja a push értesítéseket. Használd a Google Chrome böngészőt.'
                      : !pushStatus.serverEnabled
                        ? 'A telefonos értesítések még nincsenek aktiválva a szerveren.'
                        : pushStatus.subscribed
                          ? 'Bekapcsolva ezen a készüléken — minden új bejegyzésről kapsz értesítést.'
                          : pushStatus.permission === 'denied'
                            ? 'Az értesítések le vannak tiltva ebben a böngészőben. Engedélyezd a böngésző beállításaiban.'
                            : 'Kapcsold be, hogy új bejegyzéskor azonnal felugorjon az értesítés a telefonodon.'
                }
              </span>
            </div>
            <div class="pwa-card-actions">
              ${
                pushLoaded && pushStatus.supported && pushStatus.serverEnabled
                  ? pushStatus.subscribed
                    ? `<button type="button" class="btn" id="push-test-btn" ${pushBusy ? 'disabled' : ''}>Teszt értesítés</button>
                       <button type="button" class="btn btn-danger-outline" id="push-disable-btn" ${pushBusy ? 'disabled' : ''}>Kikapcsolás</button>`
                    : `<button type="button" class="btn btn-primary" id="push-enable-btn" ${pushBusy ? 'disabled' : ''}>Értesítések bekapcsolása</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      </section>

      ${
        !user.isSuperAdmin
          ? `<section class="danger-zone">
              <h2 class="account-section-title danger-title">Fiók törlése</h2>
              <p class="account-section-desc">
                A fiókod törlésével minden hozzászólásod, kedvelésed és aktivitásod véglegesen eltávolításra kerül. Ez a művelet nem visszavonható.
              </p>
              ${
                !showDeleteConfirm
                  ? `<button type="button" class="btn btn-danger-outline" id="start-delete-account-btn">
                      Fiók törlése
                    </button>`
                  : `<div class="delete-confirm-box">
                      <label class="delete-confirm-check">
                        <input type="checkbox" id="delete-confirm-checkbox" ${deleteChecked ? 'checked' : ''} ${deleting ? 'disabled' : ''} />
                        <span>Megértettem, hogy a fiókom, az összes hozzászólásom és aktivitásom véglegesen törlődik.</span>
                      </label>
                      <div class="delete-reauth-area" id="delete-reauth-area" ${deleteChecked ? '' : 'hidden'}>
                        <p class="delete-reauth-hint">
                          A végleges törléshez hitelesítsd újra magad a Google-fiókoddal (${escapeHtml(user.email)}):
                        </p>
                        <div id="delete-google-slot"></div>
                      </div>
                      <div class="delete-confirm-actions">
                        <button type="button" class="btn" id="cancel-delete-account-btn" ${deleting ? 'disabled' : ''}>
                          Mégse
                        </button>
                      </div>
                    </div>`
              }
            </section>`
          : ''
      }
    `;

    container.querySelectorAll<HTMLInputElement>('.notify-checkbox').forEach((checkbox) => {
      checkbox.addEventListener('change', async () => {
        const pref = checkbox.dataset.pref as
          | 'notifyNewPosts'
          | 'notifyCommentReplies'
          | 'notifyAllComments'
          | 'notifyAccessRequests';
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

    const installBtn = container.querySelector('#pwa-install-btn');
    installBtn?.addEventListener('click', async () => {
      errorMsg = null;
      successMsg = null;
      const outcome = await triggerInstallPrompt();
      if (outcome === 'accepted') {
        successMsg = 'Az Útirány Online ikon hozzáadva a kezdőképernyőhöz!';
      }
      render();
    });

    const enablePushBtn = container.querySelector('#push-enable-btn');
    enablePushBtn?.addEventListener('click', async () => {
      pushBusy = true;
      errorMsg = null;
      successMsg = null;
      render();
      try {
        await enablePushNotifications();
        pushStatus = await getPushStatus();
        successMsg = 'Telefonos értesítések bekapcsolva! Nyomd meg a „Teszt értesítés” gombot a kipróbáláshoz.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült bekapcsolni az értesítéseket.';
      } finally {
        pushBusy = false;
        render();
      }
    });

    const disablePushBtn = container.querySelector('#push-disable-btn');
    disablePushBtn?.addEventListener('click', async () => {
      pushBusy = true;
      errorMsg = null;
      successMsg = null;
      render();
      try {
        await disablePushNotifications();
        pushStatus = await getPushStatus();
        successMsg = 'Telefonos értesítések kikapcsolva ezen a készüléken.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült kikapcsolni az értesítéseket.';
      } finally {
        pushBusy = false;
        render();
      }
    });

    const testPushBtn = container.querySelector('#push-test-btn');
    testPushBtn?.addEventListener('click', async () => {
      pushBusy = true;
      errorMsg = null;
      successMsg = null;
      render();
      try {
        await testPushNotification();
        successMsg = 'Teszt értesítés elküldve! Pár másodpercen belül megjelenik a telefonodon.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült elküldeni a teszt értesítést.';
      } finally {
        pushBusy = false;
        render();
      }
    });

    const startDeleteBtn = container.querySelector('#start-delete-account-btn');
    startDeleteBtn?.addEventListener('click', () => {
      showDeleteConfirm = true;
      deleteChecked = false;
      errorMsg = null;
      successMsg = null;
      render();
    });

    const cancelDeleteBtn = container.querySelector('#cancel-delete-account-btn');
    cancelDeleteBtn?.addEventListener('click', () => {
      showDeleteConfirm = false;
      deleteChecked = false;
      errorMsg = null;
      render();
    });

    const confirmCheckbox = container.querySelector(
      '#delete-confirm-checkbox'
    ) as HTMLInputElement | null;
    confirmCheckbox?.addEventListener('change', () => {
      deleteChecked = confirmCheckbox.checked;
      errorMsg = null;
      render();
    });

    if (showDeleteConfirm && deleteChecked && !deleting && !user.isSuperAdmin) {
      const slot = container.querySelector('#delete-google-slot') as HTMLElement | null;
      if (slot) {
        const executeDelete = async (credential: string) => {
          const confirmed = window.confirm(
            'Utolsó megerősítés: biztosan véglegesen törlöd a fiókodat, minden hozzászólásoddal és aktivitásoddal együtt?'
          );
          if (!confirmed) return;
          deleting = true;
          errorMsg = null;
          render();
          try {
            await deleteMyAccount(credential);
            onAccountDeleted();
          } catch (err) {
            deleting = false;
            errorMsg = err instanceof Error ? err.message : 'Nem sikerült törölni a fiókot.';
            render();
          }
        };

        if (CONFIG.demoMode) {
          const demoBtn = document.createElement('button');
          demoBtn.type = 'button';
          demoBtn.className = 'btn btn-danger-outline';
          demoBtn.textContent = 'Google újrahitelesítés és törlés (Demó)';
          demoBtn.addEventListener('click', () => {
            void executeDelete('demo');
          });
          slot.appendChild(demoBtn);
        } else if (CONFIG.googleClientId) {
          const mountReauthBtn = () => {
            if (!window.google?.accounts?.id) {
              window.setTimeout(mountReauthBtn, 150);
              return;
            }
            window.google.accounts.id.initialize({
              client_id: CONFIG.googleClientId,
              callback: (response) => {
                void executeDelete(response.credential);
              },
            });
            window.google.accounts.id.renderButton(slot, {
              theme: 'outline',
              size: 'large',
              text: 'continue_with',
              shape: 'pill',
              locale: 'hu',
              width: 280,
            });
          };
          mountReauthBtn();
        }
      }
    }
  };

  render();
  void refreshPushStatus();
}
