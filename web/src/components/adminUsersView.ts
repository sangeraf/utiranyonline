import { addAdminUser, deleteAdminUser, fetchAdminUsers, setAdminUserAllowed } from '../api';
import type { ManagedUser } from '../types';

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

export async function mountAdminUsersView(container: HTMLElement): Promise<void> {
  let users = await fetchAdminUsers();
  let errorMsg: string | null = null;

  const render = () => {
    container.innerHTML = `
      <a class="back-link" href="#/">&larr; Összes utazás</a>
      <div class="page-toolbar">
        <div>
          <h1 class="page-title">Felhasználók</h1>
          <p class="page-subtitle">Csak az itt engedélyezett Google-fiókok láthatják az oldalt.</p>
        </div>
      </div>

      ${errorMsg ? `<div class="error-banner" style="margin:0 0 1.25rem;">${escapeHtml(errorMsg)}</div>` : ''}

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
        ${users
          .map((u) => {
            const avatar = u.picture
              ? `<img class="social-avatar" src="${escapeHtml(u.picture)}" alt="" referrerpolicy="no-referrer" />`
              : `<span class="social-avatar">${escapeHtml((u.name || u.email).charAt(0).toUpperCase())}</span>`;
            const badge = u.isAdmin
              ? `<span class="status-badge badge-admin">Admin</span>`
              : u.isAllowed
                ? `<span class="status-badge badge-active">Aktív</span>`
                : `<span class="status-badge badge-blocked">Letiltva</span>`;
            const controls = u.isAdmin
              ? ''
              : `
                <div class="user-row-actions">
                  <button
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
                  </button>
                </div>
              `;
            return `
              <div class="user-row">
                <div class="user-row-main">
                  ${avatar}
                  <div class="user-row-info">
                    <div class="user-row-top">
                      <strong>${escapeHtml(u.name || u.email)}</strong>
                      ${badge}
                    </div>
                    <div class="user-row-meta">
                      ${u.name ? `<span>${escapeHtml(u.email)}</span> • ` : ''}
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

    container.querySelectorAll<HTMLButtonElement>('.toggle-user-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = Number(btn.dataset.userId);
        const nextAllowed = btn.dataset.nextAllowed === '1';
        btn.disabled = true;
        errorMsg = null;
        try {
          const updated = await setAdminUserAllowed(userId, nextAllowed);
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
        if (!window.confirm(`Biztosan törlöd ezt a felhasználót (${email})? A kedvelései és hozzászólásai is törlődnek.`)) {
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
