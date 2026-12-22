import { addAdminUser, deleteAdminUser, fetchAdminUsers, updateAdminUser } from '../api';
import type { ManagedUser, UserInfo } from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso: string | null): string {
  if (!iso) return 'Még nem lépett be';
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

function displayEmail(u: ManagedUser): string {
  if (u.email.endsWith('@facebook.local')) {
    return u.hasFacebook ? 'Facebook-fiók' : '';
  }
  return u.email;
}

function renderAvatar(u: ManagedUser): string {
  if (u.picture) {
    return `<img class="social-avatar" src="${escapeHtml(u.picture)}" alt="" referrerpolicy="no-referrer" />`;
  }
  return `<span class="social-avatar">${escapeHtml((u.name || u.email).charAt(0).toUpperCase())}</span>`;
}

export async function mountAdminUsersView(
  container: HTMLElement,
  currentUser: UserInfo,
  onPendingCountChange?: (count: number) => void
): Promise<void> {
  let users = await fetchAdminUsers();
  let errorMsg: string | null = null;

  const notifyPending = () => {
    const count = users.filter((u) => !u.isAllowed && u.accessRequestedAt).length;
    onPendingCountChange?.(count);
  };

  const render = () => {
    notifyPending();

    const requests = users
      .filter((u) => !u.isAllowed && u.accessRequestedAt)
      .sort((a, b) => (b.accessRequestedAt || '').localeCompare(a.accessRequestedAt || ''));
    const regularUsers = users.filter((u) => u.isAllowed || !u.accessRequestedAt);

    const requestsHtml =
      requests.length > 0
        ? `
          <section class="requests-panel">
            <div class="requests-panel-head">
              <h2>Hozzáférési kérelmek (${requests.length})</h2>
            </div>
            <div class="users-list">
              ${requests
                .map(
                  (u) => `
                    <div class="user-row request-row">
                      <div class="user-row-main">
                        ${renderAvatar(u)}
                        <div class="user-row-info">
                          <div class="user-row-top">
                            <strong>${escapeHtml(u.name || u.email)}</strong>
                            <span class="status-badge badge-request">Kérelem</span>
                          </div>
                          <div class="user-row-meta">
                            ${displayEmail(u) ? `<span>${escapeHtml(displayEmail(u))}</span> • ` : ''}
                            <span>Kérve: ${escapeHtml(formatDate(u.accessRequestedAt))}</span>
                          </div>
                        </div>
                      </div>
                      <div class="user-row-actions">
                        <button type="button" class="btn btn-primary approve-request-btn" data-user-id="${u.id}">
                          Jóváhagyás
                        </button>
                        <button type="button" class="btn dismiss-request-btn" data-user-id="${u.id}">
                          Elutasítás
                        </button>
                      </div>
                    </div>
                  `
                )
                .join('')}
            </div>
          </section>
        `
        : '';

    container.innerHTML = `
      <a class="back-link" href="#/">&larr; Összes utazás</a>
      <div class="page-toolbar">
        <div>
          <h1 class="page-title">Felhasználók</h1>
          <p class="page-subtitle">Csak az itt engedélyezett Google-fiókok láthatják az oldalt.</p>
        </div>
      </div>

      ${errorMsg ? `<div class="error-banner" style="margin:0 0 1.25rem;">${escapeHtml(errorMsg)}</div>` : ''}

      ${requestsHtml}

      <form class="add-user-form" id="add-user-form">
        <input
          type="email"
          id="new-user-email"
          class="text-input"
          placeholder="uj.olvaso@gmail.com"
          required
        />
        <button type="submit" class="btn btn-primary" id="add-user-submit">Hozzáadás</button>
      </form>

      <div class="users-list">
        ${regularUsers
          .map((u) => {
            const badge = u.isSuperAdmin
              ? `<span class="status-badge badge-superadmin">Főadmin</span>`
              : u.isAdmin
                ? `<span class="status-badge badge-admin">Admin</span>`
                : u.isAllowed
                  ? `<span class="status-badge badge-active">Aktív</span>`
                  : `<span class="status-badge badge-blocked">Letiltva</span>`;

            const canModify = !u.isSuperAdmin && (!u.isAdmin || currentUser.isSuperAdmin);
            const canToggleRole = currentUser.isSuperAdmin && !u.isSuperAdmin;

            const controls =
              canModify || canToggleRole
                ? `
                  <div class="user-row-actions">
                    ${
                      canToggleRole
                        ? `<button
                            type="button"
                            class="btn toggle-admin-btn"
                            data-user-id="${u.id}"
                            data-next-admin="${u.isAdmin ? '0' : '1'}"
                          >
                            ${u.isAdmin ? 'Admin elvétele' : 'Adminná tétel'}
                          </button>`
                        : ''
                    }
                    ${
                      canModify
                        ? `<button
                            type="button"
                            class="btn toggle-user-btn"
                            data-user-id="${u.id}"
                            data-next-allowed="${u.isAllowed ? '0' : '1'}"
                          >
                            ${u.isAllowed ? 'Letiltás' : 'Engedélyezés'}
                          </button>
                          <button
                            type="button"
                            class="btn btn-danger-outline delete-user-btn"
                            data-user-id="${u.id}"
                            data-user-email="${escapeHtml(u.email)}"
                          >
                            Törlés
                          </button>`
                        : ''
                    }
                  </div>
                `
                : '';

            return `
              <div class="user-row">
                <div class="user-row-main">
                  ${renderAvatar(u)}
                  <div class="user-row-info">
                    <div class="user-row-top">
                      <strong>${escapeHtml(u.name || u.email)}</strong>
                      ${badge}
                    </div>
                    <div class="user-row-meta">
                      ${displayEmail(u) ? `<span>${escapeHtml(displayEmail(u))}</span> • ` : ''}
                      ${u.hasFacebook && !u.email.endsWith('@facebook.local') ? `<span>Facebook összekapcsolva</span> • ` : ''}
                      <span>Utolsó belépés: ${escapeHtml(formatDate(u.lastLoginAt))}</span>
                    </div>
                  </div>
                </div>
                ${controls}
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    bindEvents();
  };

  const bindEvents = () => {
    const form = container.querySelector('#add-user-form') as HTMLFormElement | null;
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = container.querySelector('#new-user-email') as HTMLInputElement;
      const submit = container.querySelector('#add-user-submit') as HTMLButtonElement;
      const email = input.value.trim();
      if (!email) return;

      submit.disabled = true;
      errorMsg = null;
      try {
        const added = await addAdminUser(email);
        const exists = users.some((u) => u.id === added.id);
        users = exists
          ? users.map((u) => (u.id === added.id ? added : u))
          : [added, ...users];
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Nem sikerült hozzáadni a felhasználót.';
      }
      render();
    });

    container.querySelectorAll<HTMLButtonElement>('.approve-request-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        btn.disabled = true;
        errorMsg = null;
        try {
          const updated = await updateAdminUser(userId, { isAllowed: true });
          users = users.map((u) => (u.id === userId ? updated : u));
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Sikertelen jóváhagyás.';
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.dismiss-request-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        btn.disabled = true;
        errorMsg = null;
        try {
          const updated = await updateAdminUser(userId, { dismissRequest: true });
          users = users.map((u) => (u.id === userId ? updated : u));
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Sikertelen elutasítás.';
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.toggle-admin-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        const nextAdmin = btn.dataset.nextAdmin === '1';
        btn.disabled = true;
        errorMsg = null;
        try {
          const updated = await updateAdminUser(userId, { isAdmin: nextAdmin });
          users = users.map((u) => (u.id === userId ? updated : u));
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Sikertelen szerepkör-módosítás.';
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.toggle-user-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        const nextAllowed = btn.dataset.nextAllowed === '1';
        btn.disabled = true;
        errorMsg = null;
        try {
          const updated = await updateAdminUser(userId, { isAllowed: nextAllowed });
          users = users.map((u) => (u.id === userId ? updated : u));
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Sikertelen módosítás.';
        }
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('.delete-user-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        const email = btn.dataset.userEmail || '';
        if (
          !window.confirm(
            `Biztosan törlöd ezt a felhasználót (${email})? A kedvelései és hozzászólásai is törlődnek.`
          )
        ) {
          return;
        }
        btn.disabled = true;
        errorMsg = null;
        try {
          await deleteAdminUser(userId);
          users = users.filter((u) => u.id !== userId);
        } catch (err) {
          errorMsg = err instanceof Error ? err.message : 'Sikertelen törlés.';
        }
        render();
      });
    });
  };

  render();
}
