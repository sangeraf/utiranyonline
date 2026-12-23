import {
  deleteMyAccount,
  linkMyGoogleAccount,
  unlinkMyGoogleAccount,
  updateMyPassword,
  updateMyProfile,
  updateNotificationPrefs,
} from '../api';
import { resizeAvatarFile } from '../avatar';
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

function mountGoogleButtonInto(
  slot: HTMLElement,
  text: 'continue_with' | 'signin_with',
  demoLabel: string,
  onCredential: (credential: string) => void
): void {
  if (CONFIG.demoMode) {
    const demoBtn = document.createElement('button');
    demoBtn.type = 'button';
    demoBtn.className = 'btn btn-primary';
    demoBtn.textContent = demoLabel;
    demoBtn.addEventListener('click', () => onCredential('demo'));
    slot.appendChild(demoBtn);
    return;
  }
  if (!CONFIG.googleClientId) return;

  const tryMount = () => {
    if (!document.body.contains(slot)) return;
    if (!window.google?.accounts?.id) {
      window.setTimeout(tryMount, 150);
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CONFIG.googleClientId,
      callback: (response) => onCredential(response.credential),
    });
    window.google.accounts.id.renderButton(slot, {
      theme: 'outline',
      size: 'large',
      text,
      shape: 'pill',
      locale: 'hu',
      width: 280,
    });
  };
  tryMount();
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
  let profileBusy = false;
  let passwordBusy = false;
  let googleBusy = false;
  let draftPicture: string | null = initialUser.picture ?? null;
  let pictureDirty = false;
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
    const initial = (user.name || user.email || '?').charAt(0).toUpperCase();
    const previewPic = pictureDirty ? draftPicture : (user.picture ?? null);
    const avatarPreviewHtml = previewPic
      ? `<img class="avatar-preview-img" src="${escapeHtml(previewPic)}" alt="${escapeHtml(user.name)}" referrerpolicy="no-referrer" />`
      : `<span class="avatar-preview-placeholder">${escapeHtml(initial)}</span>`;

    const hasPassword = Boolean(user.hasPassword);
    const hasGoogle = user.hasGoogle !== false;

    container.innerHTML = `
      <a class="back-link" href="#/">&larr; Összes utazás</a>
      <div class="page-toolbar">
        <div>
          <h1 class="page-title">Fiókom</h1>
          <p class="page-subtitle">A fiókod adatai, bejelentkezési módjai és értesítési beállításai.</p>
        </div>
      </div>

      ${errorMsg ? `<div class="error-banner" style="margin:0 0 1.25rem;">${escapeHtml(errorMsg)}</div>` : ''}
      ${successMsg ? `<div class="success-banner" style="margin:0 0 1.25rem;">${escapeHtml(successMsg)}</div>` : ''}

      <section class="account-card">
        <h2 class="account-section-title">Profil adatai</h2>
        <p class="account-section-desc">
          Módosítsd a megjelenített nevedet, felhasználónevedet, e-mail címedet vagy profilképedet.
        </p>
        <form class="account-form" id="profile-form">
          <div class="avatar-picker-row">
            <div class="avatar-preview-wrap">${avatarPreviewHtml}</div>
            <div class="avatar-picker-actions">
              <label class="btn avatar-upload-label">
                Új profilkép feltöltése
                <input type="file" id="profile-picture-input" accept="image/*" hidden ${profileBusy ? 'disabled' : ''} />
              </label>
              ${
                previewPic
                  ? `<button type="button" class="btn btn-sm" id="profile-picture-remove" ${profileBusy ? 'disabled' : ''}>Kép törlése</button>`
                  : ''
              }
            </div>
          </div>

          <div class="account-form-grid">
            <div class="form-field">
              <label for="profile-name">Megjelenített név</label>
              <input
                type="text"
                id="profile-name"
                class="text-input"
                value="${escapeHtml(user.name)}"
                maxlength="100"
                required
                ${profileBusy ? 'disabled' : ''}
              />
            </div>
            <div class="form-field">
              <label for="profile-username">Felhasználónév</label>
              <input
                type="text"
                id="profile-username"
                class="text-input"
                value="${escapeHtml(user.username || '')}"
                placeholder="pl. kiss.janos"
                pattern="[A-Za-z0-9._-]{3,30}"
                title="3–30 karakter: betűk, számok, pont, aláhúzás vagy kötőjel"
                ${profileBusy ? 'disabled' : ''}
              />
              <span class="form-help">Opcionális — jelszavas belépéshez is használható.</span>
            </div>
            <div class="form-field">
              <label for="profile-email">E-mail cím</label>
              <input
                type="email"
                id="profile-email"
                class="text-input"
                value="${escapeHtml(user.email)}"
                required
                ${profileBusy || user.isSuperAdmin ? 'disabled' : ''}
              />
              ${
                user.isSuperAdmin
                  ? `<span class="form-help">A főadminisztrátor e-mail címe nem módosítható.</span>`
                  : `<span class="form-help">Erre a címre érkeznek az e-mail értesítések és a jelszó-visszaállítás.</span>`
              }
            </div>
          </div>

          <div class="account-form-actions">
            <button type="submit" class="btn btn-primary" ${profileBusy ? 'disabled' : ''}>
              ${profileBusy ? 'Mentés...' : 'Profil mentése'}
            </button>
          </div>
        </form>
      </section>

      <section class="account-card">
        <h2 class="account-section-title">Bejelentkezési módok</h2>
        <p class="account-section-desc">
          Beállíthatsz jelszót és összekapcsolhatsz Google-fiókot is — utána mindkettővel be tudsz lépni.
        </p>

        <div class="auth-methods-grid">
          <div class="auth-method-box">
            <div class="auth-method-head">
              <strong>Google-fiók</strong>
              ${
                hasGoogle
                  ? `<span class="status-badge badge-active">Összekapcsolva</span>`
                  : `<span class="status-badge">Nincs összekapcsolva</span>`
              }
            </div>
            ${
              hasGoogle
                ? `<p class="account-section-desc" style="margin-bottom:0.75rem;">
                     ${escapeHtml(user.googleEmail || user.email)}
                   </p>
                   ${
                     hasPassword
                       ? `<button type="button" class="btn btn-sm btn-danger-outline" id="unlink-google-btn" ${googleBusy ? 'disabled' : ''}>
                            ${googleBusy ? 'Leválasztás...' : 'Google-fiók leválasztása'}
                          </button>`
                       : `<span class="form-help">A leválasztáshoz előbb állíts be egy jelszót.</span>`
                   }`
                : `<p class="account-section-desc" style="margin-bottom:0.75rem;">
                     Kapcsold össze egy Google-fiókkal (nem szükséges, hogy ugyanaz legyen az e-mail címe).
                   </p>
                   <div id="link-google-slot"></div>`
            }
          </div>

          <div class="auth-method-box">
            <div class="auth-method-head">
              <strong>Jelszó</strong>
              ${
                hasPassword
                  ? `<span class="status-badge badge-active">Beállítva</span>`
                  : `<span class="status-badge">Nincs beállítva</span>`
              }
            </div>
            <form class="account-form" id="password-form">
              ${
                hasPassword
                  ? `<div class="form-field">
                       <label for="pw-current">Jelenlegi jelszó</label>
                       <input type="password" id="pw-current" class="text-input" autocomplete="current-password" required ${passwordBusy ? 'disabled' : ''} />
                     </div>`
                  : ''
              }
              <div class="form-field">
                <label for="pw-new">${hasPassword ? 'Új jelszó' : 'Jelszó beállítása'}</label>
                <input type="password" id="pw-new" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${passwordBusy ? 'disabled' : ''} />
              </div>
              <div class="form-field">
                <label for="pw-confirm">Jelszó megerősítése</label>
                <input type="password" id="pw-confirm" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${passwordBusy ? 'disabled' : ''} />
              </div>
              <button type="submit" class="btn btn-primary" ${passwordBusy ? 'disabled' : ''}>
                ${
                  passwordBusy
                    ? 'Mentés...'
                    : hasPassword
                      ? 'Jelszó módosítása'
                      : 'Jelszó beállítása'
                }
              </button>
            </form>
          </div>
        </div>
      </section>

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
                        ${
                          hasPassword
                            ? `<form class="delete-password-form" id="delete-password-form">
                                 <p class="delete-reauth-hint">Add meg a jelenlegi jelszavadat a végleges törléshez:</p>
                                 <div class="delete-password-row">
                                   <input type="password" id="delete-password-input" class="text-input" placeholder="Jelenlegi jelszó" autocomplete="current-password" required ${deleting ? 'disabled' : ''} />
                                   <button type="submit" class="btn btn-danger-outline" ${deleting ? 'disabled' : ''}>
                                     ${deleting ? 'Törlés...' : 'Végleges törlés'}
                                   </button>
                                 </div>
                               </form>`
                            : ''
                        }
                        ${
                          hasGoogle
                            ? `<p class="delete-reauth-hint" style="${hasPassword ? 'margin-top:0.75rem;' : ''}">
                                 ${hasPassword ? 'Vagy hitelesítsd' : 'A végleges törléshez hitelesítsd'} újra magad a Google-fiókoddal (${escapeHtml(user.googleEmail || user.email)}):
                               </p>
                               <div id="delete-google-slot"></div>`
                            : ''
                        }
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

    // Profile picture picker
    const picInput = container.querySelector('#profile-picture-input') as HTMLInputElement | null;
    picInput?.addEventListener('change', async () => {
      const file = picInput.files?.[0];
      if (!file) return;
      try {
        draftPicture = await resizeAvatarFile(file);
        pictureDirty = true;
        errorMsg = null;
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült betölteni a képet.';
      }
      render();
    });

    container.querySelector('#profile-picture-remove')?.addEventListener('click', () => {
      draftPicture = null;
      pictureDirty = true;
      render();
    });

    // Profile save
    const profileForm = container.querySelector('#profile-form') as HTMLFormElement | null;
    profileForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = (container.querySelector('#profile-name') as HTMLInputElement).value.trim();
      const username = (
        container.querySelector('#profile-username') as HTMLInputElement
      ).value.trim();
      const emailInput = container.querySelector('#profile-email') as HTMLInputElement;
      const email = emailInput.value.trim();

      profileBusy = true;
      errorMsg = null;
      successMsg = null;
      render();
      try {
        const patch: {
          name?: string;
          email?: string;
          username?: string | null;
          picture?: string | null;
        } = {
          name,
          username: username || null,
        };
        if (!user.isSuperAdmin) {
          patch.email = email;
        }
        if (pictureDirty) {
          patch.picture = draftPicture;
        }
        user = await updateMyProfile(patch);
        draftPicture = user.picture ?? null;
        pictureDirty = false;
        onUserChange(user);
        successMsg = 'Profiladatok mentve.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült menteni a profilt.';
      } finally {
        profileBusy = false;
        render();
      }
    });

    // Password set / change
    const passwordForm = container.querySelector('#password-form') as HTMLFormElement | null;
    passwordForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentInput = container.querySelector('#pw-current') as HTMLInputElement | null;
      const newPw = (container.querySelector('#pw-new') as HTMLInputElement).value;
      const confirmPw = (container.querySelector('#pw-confirm') as HTMLInputElement).value;
      if (newPw !== confirmPw) {
        errorMsg = 'A két új jelszó nem egyezik meg.';
        successMsg = null;
        render();
        return;
      }

      passwordBusy = true;
      errorMsg = null;
      successMsg = null;
      render();
      try {
        user = await updateMyPassword(newPw, currentInput?.value);
        onUserChange(user);
        successMsg = hasPassword ? 'Jelszó sikeresen módosítva.' : 'Jelszó sikeresen beállítva.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült menteni a jelszót.';
      } finally {
        passwordBusy = false;
        render();
      }
    });

    // Link / unlink Google account
    if (!hasGoogle) {
      const linkSlot = container.querySelector('#link-google-slot') as HTMLElement | null;
      if (linkSlot) {
        mountGoogleButtonInto(
          linkSlot,
          'continue_with',
          'Google-fiók összekapcsolása (Demó)',
          async (credential) => {
            googleBusy = true;
            errorMsg = null;
            successMsg = null;
            render();
            try {
              user = await linkMyGoogleAccount(credential);
              onUserChange(user);
              successMsg = 'Google-fiók sikeresen összekapcsolva!';
            } catch (err) {
              errorMsg =
                err instanceof Error ? err.message : 'Nem sikerült összekapcsolni a Google-fiókot.';
            } finally {
              googleBusy = false;
              render();
            }
          }
        );
      }
    } else {
      container.querySelector('#unlink-google-btn')?.addEventListener('click', async () => {
        if (!window.confirm('Biztosan leválasztod a Google-fiókodat? Utána jelszóval tudsz belépni.')) {
          return;
        }
        googleBusy = true;
        errorMsg = null;
        successMsg = null;
        render();
        try {
          user = await unlinkMyGoogleAccount();
          onUserChange(user);
          successMsg = 'Google-fiók leválasztva.';
        } catch (err) {
          errorMsg =
            err instanceof Error ? err.message : 'Nem sikerült leválasztani a Google-fiókot.';
        } finally {
          googleBusy = false;
          render();
        }
      });
    }

    // Notification preferences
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
      const executeDelete = async (auth: { credential?: string; password?: string }) => {
        const confirmed = window.confirm(
          'Utolsó megerősítés: biztosan véglegesen törlöd a fiókodat, minden hozzászólásoddal és aktivitásoddal együtt?'
        );
        if (!confirmed) return;
        deleting = true;
        errorMsg = null;
        render();
        try {
          await deleteMyAccount(auth);
          onAccountDeleted();
        } catch (err) {
          deleting = false;
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült törölni a fiókot.';
          render();
        }
      };

      const deletePwForm = container.querySelector('#delete-password-form') as HTMLFormElement | null;
      deletePwForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const password = (container.querySelector('#delete-password-input') as HTMLInputElement)
          .value;
        if (!password) return;
        void executeDelete({ password });
      });

      const slot = container.querySelector('#delete-google-slot') as HTMLElement | null;
      if (slot) {
        mountGoogleButtonInto(
          slot,
          'continue_with',
          'Google újrahitelesítés és törlés (Demó)',
          (credential) => void executeDelete({ credential })
        );
      }
    }
  };

  render();
  void refreshPushStatus();
}
