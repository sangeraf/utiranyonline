import { mediaUrl } from '../api';
import { getCachedFullImageUrlSync, resolveFullImageUrl } from '../mediaCache';
import type { PhotoItem } from '../types';

export class Lightbox {
  private overlay: HTMLDivElement | null = null;
  private photos: PhotoItem[] = [];
  private index = 0;
  private touchStartX: number | null = null;
  private viewToken = 0;

  open(photos: PhotoItem[], startIndex: number): void {
    this.photos = photos;
    this.index = Math.max(0, Math.min(startIndex, photos.length - 1));
    this.render();
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', this.handleKeyDown);
  }

  close(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    document.body.style.overflow = '';
    if (this.overlay) {
      const video = this.overlay.querySelector('.lightbox-video') as HTMLVideoElement | null;
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      this.overlay.remove();
      this.overlay = null;
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      this.close();
    } else if (e.key === 'ArrowRight') {
      this.step(1);
    } else if (e.key === 'ArrowLeft') {
      this.step(-1);
    }
  };

  private step(delta: number): void {
    if (this.photos.length <= 1) return;
    this.index = (this.index + delta + this.photos.length) % this.photos.length;
    this.updateView();
  }

  private render(): void {
    if (this.overlay) this.overlay.remove();

    const overlay = document.createElement('div');
    overlay.className = 'lightbox-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    overlay.innerHTML = `
      <div class="lightbox-topbar">
        <span class="lightbox-counter"></span>
        <button type="button" class="lightbox-close" aria-label="Bezárás">&times;</button>
      </div>
      <div class="lightbox-stage">
        <button type="button" class="lightbox-nav lightbox-prev" aria-label="Előző kép">&#8249;</button>
        <figure class="lightbox-figure">
          <img class="lightbox-img" alt="" />
          <video class="lightbox-video" controls playsinline preload="metadata"></video>
          <figcaption class="lightbox-caption"></figcaption>
        </figure>
        <button type="button" class="lightbox-nav lightbox-next" aria-label="Következő kép">&#8250;</button>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || (e.target as HTMLElement).classList.contains('lightbox-stage')) {
        this.close();
      }
    });

    overlay.querySelector('.lightbox-close')?.addEventListener('click', () => this.close());
    overlay.querySelector('.lightbox-prev')?.addEventListener('click', () => this.step(-1));
    overlay.querySelector('.lightbox-next')?.addEventListener('click', () => this.step(1));

    overlay.addEventListener(
      'touchstart',
      (e) => {
        this.touchStartX = e.changedTouches[0]?.clientX ?? null;
      },
      { passive: true }
    );
    overlay.addEventListener(
      'touchend',
      (e) => {
        if (this.touchStartX === null) return;
        const endX = e.changedTouches[0]?.clientX ?? this.touchStartX;
        const diff = endX - this.touchStartX;
        this.touchStartX = null;
        if (Math.abs(diff) > 45) {
          this.step(diff < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );

    this.overlay = overlay;
    document.body.appendChild(overlay);
    this.updateView();
  }

  private updateView(): void {
    if (!this.overlay) return;
    const photo = this.photos[this.index];
    if (!photo) return;

    const img = this.overlay.querySelector('.lightbox-img') as HTMLImageElement;
    const video = this.overlay.querySelector('.lightbox-video') as HTMLVideoElement;
    const caption = this.overlay.querySelector('.lightbox-caption') as HTMLElement;
    const counter = this.overlay.querySelector('.lightbox-counter') as HTMLElement;
    const prevBtn = this.overlay.querySelector('.lightbox-prev') as HTMLButtonElement;
    const nextBtn = this.overlay.querySelector('.lightbox-next') as HTMLButtonElement;

    const token = ++this.viewToken;
    const thumbSrc = mediaUrl({ id: photo.id, v: photo.v }, 'thumb');
    if (photo.type === 'video') {
      img.style.display = 'none';
      img.removeAttribute('src');
      video.style.display = 'block';
      video.poster = thumbSrc;
      video.src = mediaUrl({ id: photo.id, v: photo.v }, 'full');
      video.load();
    } else {
      video.pause();
      video.style.display = 'none';
      video.removeAttribute('src');
      video.removeAttribute('poster');
      video.load();
      img.style.display = 'block';
      img.alt = photo.caption || photo.name;

      const cachedSync = getCachedFullImageUrlSync({ id: photo.id, v: photo.v });
      if (cachedSync) {
        img.src = cachedSync;
      } else {
        // Show already-loaded thumbnail immediately while full resolution loads from cache/network
        img.src = thumbSrc;
        void resolveFullImageUrl({ id: photo.id, v: photo.v }).then((resolvedUrl) => {
          if (!this.overlay || this.viewToken !== token) return;
          if (img.src !== resolvedUrl) {
            img.src = resolvedUrl;
          }
        });
      }
    }

    caption.textContent = photo.caption || '';
    caption.style.display = photo.caption ? 'block' : 'none';

    counter.textContent = `${this.index + 1} / ${this.photos.length}`;
    const multi = this.photos.length > 1;
    prevBtn.style.visibility = multi ? 'visible' : 'hidden';
    nextBtn.style.visibility = multi ? 'visible' : 'hidden';
  }
}
