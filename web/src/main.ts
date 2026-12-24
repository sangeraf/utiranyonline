import './styles.css';
import logoUrl from './assets/logo.jpg';
import {
  ApiError,
  clearTokens,
  fetchCurrentUser,
  fetchDayDetail,
  fetchTripDetail,
  fetchTrips,
  getSessionToken,
  mediaUrl,
} from './api';
import { Lightbox } from './components/lightbox';
import { mountAccountView } from './components/accountView';
import { mountAdminUsersView } from './components/adminUsersView';
import { mountAuthView } from './components/authView';
import { mountMyCommentsView } from './components/myCommentsView';
import { mountDaySocial } from './components/socialSection';
import { cancelFullImagePreload, schedulePostFullImagePreload } from './mediaCache';
import { initPwa } from './push';
import type { AccessRequestInfo, DayDetail, TripDetail, TripSummary, UserInfo } from './types';

const app = document.getElementById('app') as HTMLDivElement;
const lightbox = new Lightbox();

let currentUser: UserInfo | null = null;
let tripsReversed = localStorage.getItem('utirany_trips_reversed') === '1';
let daysReversed = localStorage.getItem('utirany_days_reversed') === '1';
let isRefreshing = false;
let cleanupProfileMenuListeners: (() => void) | null = null;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Route =
  | { name: 'trips' }
  | { name: 'trip'; tripId: string }
  | { name: 'day'; tripId: string; dayId: string; highlightCommentId?: number }
  | { name: 'myComments' }
  | { name: 'account' }
  | { name: 'adminUsers' }
  | { name: 'resetPassword'; token: string };

function parseRoute(): Route {
  const rawHash = window.location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = rawHash.split('?');
  const hash = pathPart || '/';
  const params = new URLSearchParams(queryPart || '');

  if (hash === '/jelszo-visszaallitas') {
    return { name: 'resetPassword', token: params.get('token') || '' };
  }
  if (hash === '/admin/felhasznalok') {
    return { name: 'adminUsers' };
  }
  if (hash === '/hozzaszolasaim') {
    return { name: 'myComments' };
  }
  if (hash === '/fiokom') {
    return { name: 'account' };
  }
  const dayMatch = hash.match(/^\/utazas\/([^/]+)\/nap\/([^/]+)$/);
  if (dayMatch) {
    const commentParam = Number(params.get('comment'));
    const highlightCommentId =
      Number.isInteger(commentParam) && commentParam > 0 ? commentParam : undefined;
    return {
      name: 'day',
      tripId: decodeURIComponent(dayMatch[1]),
      dayId: decodeURIComponent(dayMatch[2]),
      highlightCommentId,
    };
  }
  const tripMatch = hash.match(/^\/utazas\/([^/]+)$/);
  if (tripMatch) {
    return { name: 'trip', tripId: decodeURIComponent(tripMatch[1]) };
  }
  return { name: 'trips' };
}

function renderShell(contentHtml: string): HTMLElement {
  cleanupProfileMenuListeners?.();
  cleanupProfileMenuListeners = null;

  const user = currentUser!;
  const initial = (user.name || user.email || '?').charAt(0).toUpperCase();
  const pendingCount = user.isAdmin ? user.pendingRequestsCount || 0 : 0;
  const avatarHtml = user.picture
    ? `<img class="user-avatar profile-avatar" src="${escapeHtml(user.picture)}" alt="${escapeHtml(user.name)}" referrerpolicy="no-referrer" />`
    : `<span class="user-avatar profile-avatar">${escapeHtml(initial)}</span>`;

  app.innerHTML = `
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="#/">
          <img class="brand-logo" src="${logoUrl}" alt="Útirány Online" />
          <span>Útirány Online</span>
        </a>
        <div class="header-actions">
          <button type="button" class="btn" id="refresh-btn" ${isRefreshing ? 'disabled' : ''}>
            &#8635; Frissítés
          </button>
          <div class="profile-menu" id="profile-menu">
            <button
              type="button"
              class="profile-trigger"
              id="profile-menu-btn"
              aria-haspopup="menu"
              aria-expanded="false"
              title="${escapeHtml(user.name)}"
            >
              ${avatarHtml}
              ${
                pendingCount > 0
                  ? `<span class="profile-trigger-badge" id="profile-pending-badge">${pendingCount}</span>`
                  : ''
              }
            </button>
            <div class="profile-dropdown" id="profile-dropdown" role="menu" hidden>
              <a class="profile-menu-item" href="#/fiokom" role="menuitem">Fiókom</a>
              <a class="profile-menu-item" href="#/hozzaszolasaim" role="menuitem">Hozzászólásaim</a>
              ${
                user.isAdmin
                  ? `<hr class="profile-menu-divider" />
                     <a class="profile-menu-item" id="admin-users-nav" href="#/admin/felhasznalok" role="menuitem">
                       <span>Felhasználók</span>
                       ${
                         pendingCount > 0
                           ? `<span class="nav-badge" id="pending-requests-badge">${pendingCount}</span>`
                           : ''
                       }
                     </a>`
                  : ''
              }
              <hr class="profile-menu-divider" />
              <button type="button" class="profile-menu-item profile-menu-item-danger" id="logout-btn" role="menuitem">
                Kilépés
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-container" id="page-content">
      ${contentHtml}
    </main>
  `;

  document.getElementById('refresh-btn')?.addEventListener('click', () => {
    void renderCurrentRoute(true);
  });

  const menuRoot = document.getElementById('profile-menu');
  const menuBtn = document.getElementById('profile-menu-btn') as HTMLButtonElement | null;
  const dropdown = document.getElementById('profile-dropdown') as HTMLDivElement | null;

  const closeMenu = () => {
    if (!dropdown || !menuBtn) return;
    dropdown.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
  };

  menuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!dropdown) return;
    const willOpen = dropdown.hidden;
    dropdown.hidden = !willOpen;
    menuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  });

  dropdown?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => closeMenu());
  });

  const onDocClick = (e: MouseEvent) => {
    if (menuRoot && !menuRoot.contains(e.target as Node)) {
      closeMenu();
    }
  };
  const onDocKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeMenu();
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown);
  cleanupProfileMenuListeners = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeyDown);
  };

  document.getElementById('logout-btn')?.addEventListener('click', () => {
    closeMenu();
    clearTokens();
    currentUser = null;
    window.google?.accounts.id.disableAutoSelect();
    renderLogin();
  });

  return document.getElementById('page-content') as HTMLElement;
}

function renderLoading(message = 'Betöltés...'): void {
  renderShell(`
    <div class="state-box">
      <div class="spinner"></div>
      <div>${escapeHtml(message)}</div>
    </div>
  `);
}

function renderError(message: string): void {
  renderShell(`
    <div class="state-box">
      <div class="error-banner" style="max-width:520px;margin:0 auto 1rem;">${escapeHtml(message)}</div>
      <a class="btn" href="#/">Vissza az utazásokhoz</a>
    </div>
  `);
}

function renderLogin(
  errorMessage?: string,
  accessRequest?: AccessRequestInfo,
  requestSuccess?: string,
  resetToken?: string
): void {
  cleanupProfileMenuListeners?.();
  cleanupProfileMenuListeners = null;

  mountAuthView(app, {
    initialMode: resetToken ? 'reset' : 'login',
    resetToken,
    errorMessage,
    accessRequest,
    successMessage: requestSuccess,
    onAuthenticated: (user) => {
      currentUser = user;
      if (window.location.hash.startsWith('#/jelszo-visszaallitas')) {
        window.history.replaceState(null, '', '#/');
      }
      void renderCurrentRoute(false);
    },
  });
}

function renderTripsView(trips: TripSummary[]): void {
  const ordered = tripsReversed ? [...trips].reverse() : trips;
  const orderLabel = tripsReversed ? 'Sorrend: Legrégebbi elöl' : 'Sorrend: Legújabb elöl';

  const cardsHtml =
    ordered.length === 0
      ? `<div class="state-box">Még nincs utazás a Google Drive fő mappájában.</div>`
      : `<div class="card-grid">
          ${ordered
            .map((trip) => {
              const coverHtml = trip.cover
                ? `<img src="${escapeHtml(mediaUrl(trip.cover, 'thumb'))}" alt="${escapeHtml(trip.title)}" loading="lazy" />`
                : `<div class="card-placeholder">${escapeHtml(trip.title.charAt(0).toUpperCase())}</div>`;
              const postText = `${trip.dayCount} poszt`;
              const isPast = Boolean(trip.isPastTrip);
              const isSeen = Boolean(!currentUser?.isAdmin && trip.seen);
              const isUnseen = Boolean(!currentUser?.isAdmin && !trip.seen && !isPast && trip.dayCount > 0);
              const cardStateClass = isPast
                ? 'card-past'
                : isSeen
                  ? 'card-seen'
                  : isUnseen
                    ? 'card-unseen'
                    : '';
              const statusPill = isPast
                ? `<span class="seen-pill">Múltbeli</span>`
                : isSeen
                  ? `<span class="seen-pill">Láttad</span>`
                  : isUnseen
                    ? `<span class="unseen-pill">Új</span>`
                    : '';
              const detailLines = [
                trip.date ? `<div class="card-submeta">${escapeHtml(trip.date)}</div>` : '',
                trip.passengers
                  ? `<div class="card-passengers">Utasok: ${escapeHtml(trip.passengers)}</div>`
                  : '',
              ]
                .filter(Boolean)
                .join('');
              return `
                <a class="card ${cardStateClass}" href="#/utazas/${encodeURIComponent(trip.id)}">
                  <div class="card-media">${coverHtml}</div>
                  <div class="card-body">
                    <h2 class="card-title">${escapeHtml(trip.title)}</h2>
                    ${detailLines}
                    <div class="card-meta">
                      <span>${escapeHtml(postText)}</span>
                      ${statusPill}
                    </div>
                  </div>
                </a>
              `;
            })
            .join('')}
        </div>`;

  const container = renderShell(`
    <div class="page-toolbar">
      <div>
        <h1 class="page-title">Utazások</h1>
        <p class="page-subtitle">${ordered.length} utazás a naplóban</p>
      </div>
      <button type="button" class="btn" id="reverse-trips-btn">&#8645; ${escapeHtml(orderLabel)}</button>
    </div>
    ${cardsHtml}
  `);

  container.querySelector('#reverse-trips-btn')?.addEventListener('click', () => {
    tripsReversed = !tripsReversed;
    localStorage.setItem('utirany_trips_reversed', tripsReversed ? '1' : '0');
    renderTripsView(trips);
  });
}

function renderTripView(trip: TripDetail): void {
  const orderedDays = daysReversed ? [...trip.days].reverse() : trip.days;
  const orderLabel = daysReversed ? 'Sorrend: Utolsó nap elöl' : 'Sorrend: Első nap elöl';

  const heroHtml = trip.cover
    ? `<div class="trip-hero"><img src="${escapeHtml(mediaUrl(trip.cover, 'thumb'))}" alt="${escapeHtml(trip.title)}" /></div>`
    : '';

  const daysHtml =
    orderedDays.length === 0
      ? `<div class="state-box">Ebben az utazásban még nincsenek napok.</div>`
      : `<div class="card-grid">
          ${orderedDays
            .map((day) => {
              const coverHtml = day.cover
                ? `<img src="${escapeHtml(mediaUrl(day.cover, 'thumb'))}" alt="${escapeHtml(day.title)}" loading="lazy" />`
                : `<div class="card-placeholder">${escapeHtml(day.title.charAt(0).toUpperCase())}</div>`;
              const metaParts = [day.date, `${day.photoCount} fotó`].filter(Boolean);
              const isSeen = Boolean(!currentUser?.isAdmin && day.seen);
              const isUnseen = Boolean(!currentUser?.isAdmin && !day.seen);
              const cardStateClass = isSeen ? 'card-seen' : isUnseen ? 'card-unseen' : '';
              const statusPill = isSeen
                ? `<span class="seen-pill">Láttad</span>`
                : isUnseen
                  ? `<span class="unseen-pill">Új</span>`
                  : '';
              return `
                <a class="card ${cardStateClass}" href="#/utazas/${encodeURIComponent(trip.id)}/nap/${encodeURIComponent(day.id)}">
                  <div class="card-media">${coverHtml}</div>
                  <div class="card-body">
                    <h2 class="card-title">${escapeHtml(day.title)}</h2>
                    <div class="card-meta">
                      <span>${escapeHtml(metaParts.join(' • '))}</span>
                      ${statusPill}
                    </div>
                  </div>
                </a>
              `;
            })
            .join('')}
        </div>`;

  const subtitleParts = [trip.date, `${trip.days.length} poszt`].filter(Boolean);
  const tripMetaHtml = [
    trip.passengers
      ? `<p class="trip-passengers-line"><strong>Utasok:</strong> ${escapeHtml(trip.passengers)}</p>`
      : '',
    trip.isPastTrip ? `<span class="trip-past-badge">Múltbeli utazás</span>` : '',
  ]
    .filter(Boolean)
    .join('');

  const container = renderShell(`
    <a class="back-link" href="#/">&larr; Összes utazás</a>
    ${heroHtml}
    <div class="page-toolbar">
      <div>
        <h1 class="page-title">${escapeHtml(trip.title)}</h1>
        <p class="page-subtitle">${escapeHtml(subtitleParts.join(' • '))}</p>
        ${tripMetaHtml ? `<div class="trip-meta-row">${tripMetaHtml}</div>` : ''}
      </div>
      <button type="button" class="btn" id="reverse-days-btn">&#8645; ${escapeHtml(orderLabel)}</button>
    </div>
    ${daysHtml}
  `);

  container.querySelector('#reverse-days-btn')?.addEventListener('click', () => {
    daysReversed = !daysReversed;
    localStorage.setItem('utirany_days_reversed', daysReversed ? '1' : '0');
    renderTripView(trip);
  });
}

function formatVideoDuration(durationMs?: number | null): string | null {
  if (!durationMs || durationMs <= 0) return null;
  const totalSec = Math.round(durationMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function renderPhotoCardHtml(photo: DayDetail['photos'][number], lightboxIdx: number): string {
  const isVideo = photo.type === 'video';
  const isPortrait =
    photo.width !== null && photo.height !== null && photo.height > photo.width;
  const duration = isVideo ? formatVideoDuration(photo.durationMs) : null;
  return `
    <figure class="photo-card${isVideo ? ' is-video' : ''}${isPortrait ? ' is-portrait' : ''}" data-photo-idx="${lightboxIdx}">
      <div class="photo-thumb-wrap">
        <img
          src="${escapeHtml(mediaUrl({ id: photo.id, v: photo.v }, 'thumb'))}"
          alt="${escapeHtml(photo.caption || photo.name)}"
          decoding="async"
        />
        ${
          isVideo
            ? `<span class="video-play-badge" aria-hidden="true">&#9654;</span>${
                duration
                  ? `<span class="video-duration-badge">${escapeHtml(duration)}</span>`
                  : ''
              }`
            : ''
        }
      </div>
      ${
        photo.caption
          ? `<figcaption class="photo-caption">${escapeHtml(photo.caption)}</figcaption>`
          : ''
      }
    </figure>
  `;
}

function renderDayView(day: DayDetail, highlightCommentId?: number): void {
  const photoByName = new Map<string, DayDetail['photos'][number]>();
  for (const photo of day.photos) {
    photoByName.set(photo.name.trim().toLowerCase(), photo);
  }

  const inlinePhotoIds = new Set<string>();
  const lightboxPhotos: DayDetail['photos'] = [];
  const lightboxIndexById = new Map<string, number>();

  const getLightboxIndex = (photo: DayDetail['photos'][number]): number => {
    const existing = lightboxIndexById.get(photo.id);
    if (existing !== undefined) return existing;
    const idx = lightboxPhotos.length;
    lightboxPhotos.push(photo);
    lightboxIndexById.set(photo.id, idx);
    return idx;
  };

  const articleTemp = document.createElement('div');
  articleTemp.innerHTML =
    day.html || '<p><em>Ehhez a naphoz még nincs szöveges bejegyzés.</em></p>';

  articleTemp.querySelectorAll<HTMLElement>('.inline-media-block').forEach((block) => {
    const rawNames = (block.dataset.mediaNames || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const matched: DayDetail['photos'] = [];
    for (const name of rawNames) {
      const photo = photoByName.get(name.toLowerCase());
      if (photo) {
        matched.push(photo);
        inlinePhotoIds.add(photo.id);
      }
    }
    if (matched.length === 0) {
      block.remove();
      return;
    }
    const grid = document.createElement('div');
    grid.className = 'photo-grid inline-photo-grid';
    grid.innerHTML = matched
      .map((photo) => renderPhotoCardHtml(photo, getLightboxIndex(photo)))
      .join('');
    block.replaceWith(grid);
  });

  const remainingPhotos = day.photos.filter((p) => !inlinePhotoIds.has(p.id));
  for (const photo of remainingPhotos) {
    getLightboxIndex(photo);
  }

  const videoCount = remainingPhotos.filter((p) => p.type === 'video').length;
  const photoCount = remainingPhotos.length - videoCount;
  const galleryLabel =
    videoCount > 0 && photoCount > 0
      ? `Fotók és videók (${remainingPhotos.length})`
      : videoCount > 0
        ? `Videók (${videoCount})`
        : `Fotók (${photoCount})`;

  const galleryHtml =
    remainingPhotos.length === 0
      ? ''
      : `
        <section class="gallery-section">
          <h2 class="gallery-heading">${galleryLabel}</h2>
          <div class="photo-grid">
            ${remainingPhotos
              .map((photo) => renderPhotoCardHtml(photo, getLightboxIndex(photo)))
              .join('')}
          </div>
        </section>
      `;

  const navHtml =
    day.prevDay || day.nextDay
      ? `
        <nav class="day-nav" aria-label="Napok közötti léptetés">
          <div>
            ${
              day.prevDay
                ? `<a class="day-nav-link day-nav-prev" href="#/utazas/${encodeURIComponent(day.tripId)}/nap/${encodeURIComponent(day.prevDay.id)}">
                    <span class="day-nav-arrow" aria-hidden="true">&larr;</span>
                    <span class="day-nav-text">
                      <span class="day-nav-title">${escapeHtml(day.prevDay.title)}</span>
                      ${day.prevDay.date ? `<span class="day-nav-date">${escapeHtml(day.prevDay.date)}</span>` : ''}
                    </span>
                  </a>`
                : ''
            }
          </div>
          <div>
            ${
              day.nextDay
                ? `<a class="day-nav-link day-nav-next" href="#/utazas/${encodeURIComponent(day.tripId)}/nap/${encodeURIComponent(day.nextDay.id)}">
                    <span class="day-nav-text">
                      <span class="day-nav-title">${escapeHtml(day.nextDay.title)}</span>
                      ${day.nextDay.date ? `<span class="day-nav-date">${escapeHtml(day.nextDay.date)}</span>` : ''}
                    </span>
                    <span class="day-nav-arrow" aria-hidden="true">&rarr;</span>
                  </a>`
                : ''
            }
          </div>
        </nav>
      `
      : '';

  const container = renderShell(`
    <article class="article-wrap">
      <a class="back-link" href="#/utazas/${encodeURIComponent(day.tripId)}">&larr; ${escapeHtml(day.tripTitle)}</a>
      <header class="article-header">
        <h1 class="article-title">${escapeHtml(day.title)}</h1>
        ${day.date ? `<p class="article-date">${escapeHtml(day.date)}</p>` : ''}
      </header>
      <div class="article-content">
        ${articleTemp.innerHTML}
      </div>
      ${galleryHtml}
      <section class="social-section" id="day-social-root"></section>
      ${navHtml}
    </article>
  `);

  const thumbImgs: HTMLImageElement[] = [];
  container.querySelectorAll<HTMLElement>('.photo-card').forEach((card) => {
    card.addEventListener('click', () => {
      const idx = Number(card.dataset.photoIdx || 0);
      lightbox.open(lightboxPhotos, idx);
    });
    const thumbImg = card.querySelector('img');
    if (thumbImg) {
      thumbImgs.push(thumbImg);
      const syncOrientation = () => {
        if (thumbImg.naturalWidth > 0 && thumbImg.naturalHeight > 0) {
          card.classList.toggle('is-portrait', thumbImg.naturalHeight > thumbImg.naturalWidth);
        }
      };
      if (thumbImg.complete) {
        syncOrientation();
      } else {
        thumbImg.addEventListener('load', syncOrientation);
      }
      if (card.classList.contains('is-video')) {
        thumbImg.addEventListener('error', () => {
          thumbImg.style.display = 'none';
        });
      }
    }
  });

  schedulePostFullImagePreload(lightboxPhotos, thumbImgs);

  const socialRoot = container.querySelector('#day-social-root') as HTMLElement | null;
  if (socialRoot) {
    void mountDaySocial(
      socialRoot,
      day.id,
      day.tripId,
      Boolean(currentUser?.isAdmin),
      highlightCommentId,
      Boolean(day.tripIsPast)
    );
  }
}

async function renderCurrentRoute(forceRefresh: boolean): Promise<void> {
  cancelFullImagePreload();

  if (!currentUser) {
    renderLogin();
    return;
  }

  isRefreshing = forceRefresh;
  renderLoading(forceRefresh ? 'Frissítés a Google Drive-ról...' : 'Betöltés...');

  const route = parseRoute();
  try {
    if (route.name === 'adminUsers') {
      if (!currentUser.isAdmin) {
        isRefreshing = false;
        renderError('Csak adminisztrátorok számára elérhető.');
        return;
      }
      const container = renderShell('');
      isRefreshing = false;
      await mountAdminUsersView(container, currentUser, (count) => {
        if (currentUser) currentUser.pendingRequestsCount = count;
        const nav = document.getElementById('admin-users-nav');
        if (nav) {
          const existingBadge = document.getElementById('pending-requests-badge');
          if (count > 0) {
            if (existingBadge) {
              existingBadge.textContent = String(count);
            } else {
              const badge = document.createElement('span');
              badge.className = 'nav-badge';
              badge.id = 'pending-requests-badge';
              badge.textContent = String(count);
              nav.appendChild(badge);
            }
          } else {
            existingBadge?.remove();
          }
        }
        const triggerBtn = document.getElementById('profile-menu-btn');
        if (triggerBtn) {
          const triggerBadge = document.getElementById('profile-pending-badge');
          if (count > 0) {
            if (triggerBadge) {
              triggerBadge.textContent = String(count);
            } else {
              const badge = document.createElement('span');
              badge.className = 'profile-trigger-badge';
              badge.id = 'profile-pending-badge';
              badge.textContent = String(count);
              triggerBtn.appendChild(badge);
            }
          } else {
            triggerBadge?.remove();
          }
        }
      });
    } else if (route.name === 'myComments') {
      const container = renderShell('');
      isRefreshing = false;
      await mountMyCommentsView(container, forceRefresh);
    } else if (route.name === 'resetPassword') {
      isRefreshing = false;
      renderLogin(undefined, undefined, undefined, route.token);
      return;
    } else if (route.name === 'account') {
      const container = renderShell('');
      isRefreshing = false;
      mountAccountView(
        container,
        currentUser,
        (updated) => {
          currentUser = updated;
          const triggerBtn = document.getElementById('profile-menu-btn');
          if (triggerBtn) {
            triggerBtn.setAttribute('title', updated.name);
            const existingAvatar = triggerBtn.querySelector('.profile-avatar');
            if (existingAvatar) {
              const initial = (updated.name || updated.email || '?').charAt(0).toUpperCase();
              const wrapper = document.createElement('div');
              wrapper.innerHTML = updated.picture
                ? `<img class="user-avatar profile-avatar" src="${escapeHtml(updated.picture)}" alt="${escapeHtml(updated.name)}" referrerpolicy="no-referrer" />`
                : `<span class="user-avatar profile-avatar">${escapeHtml(initial)}</span>`;
              if (wrapper.firstElementChild) {
                existingAvatar.replaceWith(wrapper.firstElementChild);
              }
            }
          }
        },
        () => {
          clearTokens();
          currentUser = null;
          window.google?.accounts.id.disableAutoSelect();
          window.location.hash = '#/';
          renderLogin(undefined, undefined, 'A fiókod és minden aktivitásod véglegesen törlődött.');
        }
      );
    } else if (route.name === 'trips') {
      const trips = await fetchTrips(forceRefresh);
      isRefreshing = false;
      renderTripsView(trips);
    } else if (route.name === 'trip') {
      const trip = await fetchTripDetail(route.tripId, forceRefresh);
      isRefreshing = false;
      renderTripView(trip);
    } else {
      const day = await fetchDayDetail(route.tripId, route.dayId, forceRefresh);
      isRefreshing = false;
      renderDayView(day, route.highlightCommentId);
    }
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  } catch (err) {
    isRefreshing = false;
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      clearTokens();
      currentUser = null;
      renderLogin(err.message);
      return;
    }
    renderError(err instanceof Error ? err.message : 'Hiba történt a betöltés közben.');
  }
}

async function bootstrap(): Promise<void> {
  initPwa();
  window.addEventListener('hashchange', () => {
    lightbox.close();
    void renderCurrentRoute(false);
  });

  const initialRoute = parseRoute();
  if (initialRoute.name === 'resetPassword') {
    renderLogin(undefined, undefined, undefined, initialRoute.token);
    return;
  }

  if (!getSessionToken()) {
    renderLogin();
    return;
  }

  try {
    currentUser = await fetchCurrentUser(false);
    void renderCurrentRoute(false);
  } catch (err) {
    clearTokens();
    currentUser = null;
    const msg = err instanceof ApiError && err.status === 403 ? err.message : undefined;
    renderLogin(msg);
  }
}

void bootstrap();
