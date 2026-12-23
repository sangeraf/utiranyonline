import logoUrl from '../assets/logo.jpg';
import {
  ApiError,
  loginWithGoogleCredential,
  loginWithPassword,
  registerAccount,
  requestPasswordReset,
  resetPassword,
  submitAccessRequest,
} from '../api';
import { resizeAvatarFile } from '../avatar';
import { CONFIG } from '../config';
import type { AccessRequestInfo, UserInfo } from '../types';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface AuthViewOptions {
  initialMode?: AuthMode;
  resetToken?: string;
  errorMessage?: string;
  accessRequest?: AccessRequestInfo;
  successMessage?: string;
  onAuthenticated: (user: UserInfo) => void;
}

export function mountAuthView(container: HTMLElement, opts: AuthViewOptions): void {
  let mode: AuthMode = opts.initialMode || 'login';
  let errorMsg: string | null = opts.errorMessage || null;
  let successMsg: string | null = opts.successMessage || null;
  let accessRequest: AccessRequestInfo | undefined = opts.accessRequest;
  let busy = false;
  let regPicture: string | null = null;

  const handleGoogleError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Sikertelen bejelentkezés.';
    if (
      err instanceof ApiError &&
      err.status === 403 &&
      err.data.canRequestAccess === true &&
      typeof err.data.requestToken === 'string'
    ) {
      errorMsg = msg;
      successMsg = null;
      accessRequest = {
        alreadyRequested: Boolean(err.data.alreadyRequested),
        requestToken: err.data.requestToken,
      };
      render();
      return;
    }
    errorMsg = msg;
    successMsg = null;
    accessRequest = undefined;
    render();
  };

  const render = () => {
    const requestBoxHtml = accessRequest
      ? accessRequest.alreadyRequested
        ? `<div class="success-banner">A hozzáférési kérelmedet már elküldted. Az admin jóváhagyása után be tudsz lépni.</div>`
        : `<div class="request-access-box">
            <button type="button" class="btn btn-primary" id="request-access-btn" ${busy ? 'disabled' : ''}>Hozzáférés kérése</button>
          </div>`
      : '';

    const tabsHtml =
      mode === 'login' || mode === 'register'
        ? `<div class="auth-tabs" role="tablist">
            <button type="button" class="auth-tab ${mode === 'login' ? 'active' : ''}" data-mode="login" role="tab">Bejelentkezés</button>
            <button type="button" class="auth-tab ${mode === 'register' ? 'active' : ''}" data-mode="register" role="tab">Regisztráció</button>
          </div>`
        : '';

    let bodyHtml = '';

    if (mode === 'login') {
      bodyHtml = `
        <div class="google-btn-slot" id="google-signin-slot"></div>
        <div class="auth-divider"><span>vagy jelszóval</span></div>
        <form class="auth-form" id="password-login-form">
          <div class="form-field">
            <label for="login-identifier">E-mail cím vagy felhasználónév</label>
            <input type="text" id="login-identifier" class="text-input" autocomplete="username" required ${busy ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label for="login-password">Jelszó</label>
            <input type="password" id="login-password" class="text-input" autocomplete="current-password" required ${busy ? 'disabled' : ''} />
          </div>
          <button type="submit" class="btn btn-primary auth-submit-btn" ${busy ? 'disabled' : ''}>
            ${busy ? 'Bejelentkezés...' : 'Bejelentkezés'}
          </button>
        </form>
        <div class="auth-links">
          <button type="button" class="auth-link-btn" id="goto-forgot-btn">Elfelejtett jelszó?</button>
        </div>
      `;
    } else if (mode === 'register') {
      const previewHtml = regPicture
        ? `<img class="avatar-preview-img" src="${escapeHtml(regPicture)}" alt="Profilkép előnézet" />`
        : `<span class="avatar-preview-placeholder">?</span>`;
      bodyHtml = `
        <p class="auth-hint">Add meg az adataidat a hozzáférés kéréséhez. Az admin jóváhagyása után be tudsz lépni.</p>
        <form class="auth-form" id="register-form">
          <div class="avatar-picker-row">
            <div class="avatar-preview-wrap">${previewHtml}</div>
            <div class="avatar-picker-actions">
              <label class="btn avatar-upload-label">
                Profilkép választása
                <input type="file" id="reg-picture-input" accept="image/*" hidden ${busy ? 'disabled' : ''} />
              </label>
              ${
                regPicture
                  ? `<button type="button" class="btn btn-sm" id="reg-picture-remove" ${busy ? 'disabled' : ''}>Eltávolítás</button>`
                  : `<span class="form-help">Opcionális</span>`
              }
            </div>
          </div>
          <div class="form-field">
            <label for="reg-email">E-mail cím *</label>
            <input type="email" id="reg-email" class="text-input" autocomplete="email" required ${busy ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label for="reg-username">Felhasználónév *</label>
            <input type="text" id="reg-username" class="text-input" autocomplete="username" pattern="[A-Za-z0-9._-]{3,30}" title="3–30 karakter: betűk, számok, pont, aláhúzás vagy kötőjel" required ${busy ? 'disabled' : ''} />
            <span class="form-help">3–30 karakter (betűk, számok, ., _, -)</span>
          </div>
          <div class="form-field">
            <label for="reg-name">Megjelenített név *</label>
            <input type="text" id="reg-name" class="text-input" autocomplete="name" maxlength="100" required ${busy ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label for="reg-password">Jelszó *</label>
            <input type="password" id="reg-password" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${busy ? 'disabled' : ''} />
            <span class="form-help">Legalább 8 karakter</span>
          </div>
          <div class="form-field">
            <label for="reg-password-confirm">Jelszó megerősítése *</label>
            <input type="password" id="reg-password-confirm" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${busy ? 'disabled' : ''} />
          </div>
          <button type="submit" class="btn btn-primary auth-submit-btn" ${busy ? 'disabled' : ''}>
            ${busy ? 'Küldés...' : 'Hozzáférés kérése'}
          </button>
        </form>
      `;
    } else if (mode === 'forgot') {
      bodyHtml = `
        <p class="auth-hint">Add meg az e-mail címedet vagy felhasználónevedet, és küldünk egy 1 óráig érvényes jelszó-visszaállító linket.</p>
        <form class="auth-form" id="forgot-form">
          <div class="form-field">
            <label for="forgot-identifier">E-mail cím vagy felhasználónév</label>
            <input type="text" id="forgot-identifier" class="text-input" autocomplete="username" required ${busy ? 'disabled' : ''} />
          </div>
          <button type="submit" class="btn btn-primary auth-submit-btn" ${busy ? 'disabled' : ''}>
            ${busy ? 'Küldés...' : 'Visszaállító link küldése'}
          </button>
        </form>
        <div class="auth-links">
          <button type="button" class="auth-link-btn" id="back-to-login-btn">&larr; Vissza a bejelentkezéshez</button>
        </div>
      `;
    } else if (mode === 'reset') {
      bodyHtml = `
        <p class="auth-hint">Add meg az új jelszavadat (legalább 8 karakter).</p>
        <form class="auth-form" id="reset-form">
          <div class="form-field">
            <label for="reset-password">Új jelszó</label>
            <input type="password" id="reset-password" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${busy ? 'disabled' : ''} />
          </div>
          <div class="form-field">
            <label for="reset-password-confirm">Új jelszó megerősítése</label>
            <input type="password" id="reset-password-confirm" class="text-input" autocomplete="new-password" minlength="8" maxlength="128" required ${busy ? 'disabled' : ''} />
          </div>
          <button type="submit" class="btn btn-primary auth-submit-btn" ${busy ? 'disabled' : ''}>
            ${busy ? 'Mentés...' : 'Új jelszó mentése'}
          </button>
        </form>
        <div class="auth-links">
          <button type="button" class="auth-link-btn" id="back-to-login-btn">&larr; Vissza a bejelentkezéshez</button>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="login-shell">
        <div class="login-card">
          <img class="login-logo" src="${logoUrl}" alt="Útirány Online" />
          <h1>Útirány Online</h1>
          <p class="login-subtitle">Privát utazási napló</p>
          ${tabsHtml}
          ${errorMsg ? `<div class="error-banner">${escapeHtml(errorMsg)}</div>` : ''}
          ${successMsg ? `<div class="success-banner">${escapeHtml(successMsg)}</div>` : ''}
          ${requestBoxHtml}
          ${bodyHtml}
        </div>
      </div>
    `;

    container.querySelectorAll<HTMLButtonElement>('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.mode as AuthMode;
        if (nextMode !== mode) {
          mode = nextMode;
          errorMsg = null;
          successMsg = null;
          accessRequest = undefined;
          render();
        }
      });
    });

    container.querySelector('#goto-forgot-btn')?.addEventListener('click', () => {
      mode = 'forgot';
      errorMsg = null;
      successMsg = null;
      accessRequest = undefined;
      render();
    });

    container.querySelector('#back-to-login-btn')?.addEventListener('click', () => {
      mode = 'login';
      errorMsg = null;
      successMsg = null;
      accessRequest = undefined;
      if (window.location.hash.startsWith('#/jelszo-visszaallitas')) {
        window.history.replaceState(null, '', '#/');
      }
      render();
    });

    if (accessRequest && !accessRequest.alreadyRequested) {
      const reqBtn = container.querySelector('#request-access-btn') as HTMLButtonElement | null;
      reqBtn?.addEventListener('click', async () => {
        busy = true;
        render();
        try {
          await submitAccessRequest(accessRequest!.requestToken);
          accessRequest = undefined;
          errorMsg = null;
          successMsg =
            'A hozzáférési kérelmedet elküldtük! Amint az admin jóváhagyja, be tudsz lépni.';
        } catch (err) {
          errorMsg =
            err instanceof Error ? err.message : 'Nem sikerült elküldeni a kérelmet.';
        } finally {
          busy = false;
          render();
        }
      });
    }

    if (mode === 'login') {
      const slot = container.querySelector('#google-signin-slot') as HTMLElement | null;
      if (slot) {
        if (CONFIG.demoMode) {
          const demoBtn = document.createElement('button');
          demoBtn.type = 'button';
          demoBtn.className = 'btn btn-primary';
          demoBtn.textContent = 'Belépés Demó módban';
          demoBtn.addEventListener('click', async () => {
            try {
              const user = await loginWithGoogleCredential('demo');
              opts.onAuthenticated(user);
            } catch (err) {
              handleGoogleError(err);
            }
          });
          slot.appendChild(demoBtn);
        } else if (CONFIG.googleClientId) {
          const mountGoogleButton = () => {
            if (!document.body.contains(slot)) return;
            if (!window.google?.accounts?.id) {
              window.setTimeout(mountGoogleButton, 150);
              return;
            }
            window.google.accounts.id.initialize({
              client_id: CONFIG.googleClientId,
              callback: async (response) => {
                try {
                  const user = await loginWithGoogleCredential(response.credential);
                  opts.onAuthenticated(user);
                } catch (err) {
                  handleGoogleError(err);
                }
              },
            });
            window.google.accounts.id.renderButton(slot, {
              theme: 'outline',
              size: 'large',
              text: 'signin_with',
              shape: 'pill',
              locale: 'hu',
              width: 280,
            });
          };
          mountGoogleButton();
        }
      }

      const loginForm = container.querySelector('#password-login-form') as HTMLFormElement | null;
      loginForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const identifier = (
          container.querySelector('#login-identifier') as HTMLInputElement
        ).value.trim();
        const password = (container.querySelector('#login-password') as HTMLInputElement).value;
        if (!identifier || !password) return;
        busy = true;
        errorMsg = null;
        successMsg = null;
        accessRequest = undefined;
        render();
        try {
          const user = await loginWithPassword(identifier, password);
          opts.onAuthenticated(user);
        } catch (err) {
          busy = false;
          errorMsg = err instanceof Error ? err.message : 'Sikertelen bejelentkezés.';
          render();
        }
      });
    } else if (mode === 'register') {
      const picInput = container.querySelector('#reg-picture-input') as HTMLInputElement | null;
      picInput?.addEventListener('change', async () => {
        const file = picInput.files?.[0];
        if (!file) return;
        try {
          regPicture = await resizeAvatarFile(file);
          errorMsg = null;
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült betölteni a képet.';
        }
        render();
      });

      container.querySelector('#reg-picture-remove')?.addEventListener('click', () => {
        regPicture = null;
        render();
      });

      const regForm = container.querySelector('#register-form') as HTMLFormElement | null;
      regForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = (container.querySelector('#reg-email') as HTMLInputElement).value.trim();
        const username = (
          container.querySelector('#reg-username') as HTMLInputElement
        ).value.trim();
        const name = (container.querySelector('#reg-name') as HTMLInputElement).value.trim();
        const password = (container.querySelector('#reg-password') as HTMLInputElement).value;
        const confirm = (container.querySelector('#reg-password-confirm') as HTMLInputElement).value;

        if (password !== confirm) {
          errorMsg = 'A két jelszó nem egyezik meg.';
          render();
          return;
        }

        busy = true;
        errorMsg = null;
        successMsg = null;
        render();
        try {
          const res = await registerAccount({
            email,
            username,
            name,
            password,
            picture: regPicture,
          });
          if (!res.pending && res.user) {
            opts.onAuthenticated(res.user);
            return;
          }
          busy = false;
          regPicture = null;
          mode = 'login';
          successMsg =
            'A regisztrációs kérelmedet elküldtük! Az admin jóváhagyása után az e-mail címeddel vagy felhasználóneveddel és jelszavaddal be tudsz lépni.';
          render();
        } catch (err) {
          busy = false;
          errorMsg = err instanceof Error ? err.message : 'Sikertelen regisztráció.';
          render();
        }
      });
    } else if (mode === 'forgot') {
      const forgotForm = container.querySelector('#forgot-form') as HTMLFormElement | null;
      forgotForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const identifier = (
          container.querySelector('#forgot-identifier') as HTMLInputElement
        ).value.trim();
        if (!identifier) return;
        busy = true;
        errorMsg = null;
        successMsg = null;
        render();
        try {
          await requestPasswordReset(identifier);
          busy = false;
          mode = 'login';
          successMsg =
            'Ha létezik engedélyezett fiók ezekkel az adatokkal, elküldtük a jelszó-visszaállító linket e-mailben.';
          render();
        } catch (err) {
          busy = false;
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült elküldeni a kérést.';
          render();
        }
      });
    } else if (mode === 'reset') {
      const resetForm = container.querySelector('#reset-form') as HTMLFormElement | null;
      resetForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const newPassword = (container.querySelector('#reset-password') as HTMLInputElement).value;
        const confirm = (container.querySelector('#reset-password-confirm') as HTMLInputElement)
          .value;
        if (newPassword !== confirm) {
          errorMsg = 'A két jelszó nem egyezik meg.';
          render();
          return;
        }
        if (!opts.resetToken) {
          errorMsg = 'Hiányzó jelszó-visszaállító token.';
          render();
          return;
        }
        busy = true;
        errorMsg = null;
        successMsg = null;
        render();
        try {
          await resetPassword(opts.resetToken, newPassword);
          busy = false;
          mode = 'login';
          window.history.replaceState(null, '', '#/');
          successMsg = 'Az új jelszavad mentve! Most már be tudsz jelentkezni vele.';
          render();
        } catch (err) {
          busy = false;
          errorMsg = err instanceof Error ? err.message : 'Nem sikerült visszaállítani a jelszót.';
          render();
        }
      });
    }
  };

  render();
}
