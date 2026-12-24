import { mediaUrl } from './api';
import { CONFIG } from './config';
import type { MediaRef, PhotoItem } from './types';

const CACHE_NAME = 'utirany-full-media-v1';
const MAX_CACHED_IMAGES = 150;
const MAX_MEMORY_OBJECT_URLS = 80;
const PRELOAD_CONCURRENCY = 2;
const THUMB_WAIT_TIMEOUT_MS = 8000;

const objectUrls = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

let activePreloadController: AbortController | null = null;

function cacheKeyFor(ref: MediaRef): string {
  const path = `/__media_cache__/full/${encodeURIComponent(ref.id)}?v=${encodeURIComponent(ref.v)}`;
  try {
    return new URL(path, window.location.origin).toString();
  } catch {
    return `https://utiranyonline.hu${path}`;
  }
}

function rememberObjectUrl(key: string, url: string): string {
  if (objectUrls.has(key)) {
    const existing = objectUrls.get(key)!;
    objectUrls.delete(key);
    objectUrls.set(key, existing);
    if (existing !== url) {
      URL.revokeObjectURL(url);
    }
    return existing;
  }
  objectUrls.set(key, url);
  while (objectUrls.size > MAX_MEMORY_OBJECT_URLS) {
    const oldestKey = objectUrls.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = objectUrls.get(oldestKey);
    objectUrls.delete(oldestKey);
    if (oldestUrl) {
      URL.revokeObjectURL(oldestUrl);
    }
  }
  return url;
}

async function openMediaCache(): Promise<Cache | null> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return null;
  }
  try {
    return await window.caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function pruneCache(cache: Cache): Promise<void> {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_CACHED_IMAGES) return;
    const toDelete = keys.slice(0, keys.length - MAX_CACHED_IMAGES);
    await Promise.all(toDelete.map((req) => cache.delete(req)));
  } catch {
    // Ignore storage eviction failures
  }
}

export function getCachedFullImageUrlSync(ref: MediaRef): string | null {
  if (CONFIG.demoMode) {
    return mediaUrl(ref, 'full');
  }
  const key = cacheKeyFor(ref);
  const existing = objectUrls.get(key);
  if (!existing) return null;
  // Refresh LRU position
  objectUrls.delete(key);
  objectUrls.set(key, existing);
  return existing;
}

async function readFromPersistentCache(key: string): Promise<string | null> {
  const cache = await openMediaCache();
  if (!cache) return null;
  try {
    const match = await cache.match(key);
    if (!match) return null;
    const blob = await match.blob();
    if (blob.size === 0) return null;
    return rememberObjectUrl(key, URL.createObjectURL(blob));
  } catch {
    return null;
  }
}

async function fetchAndStoreFullImage(
  ref: MediaRef,
  key: string,
  signal?: AbortSignal
): Promise<string | null> {
  const existingPromise = inFlight.get(key);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<string | null> => {
    try {
      const fullUrl = mediaUrl(ref, 'full');
      if (!fullUrl) return null;
      const res = await fetch(fullUrl, {
        method: 'GET',
        signal,
      });
      if (!res.ok) return null;
      const contentType = res.headers.get('Content-Type') || 'image/jpeg';
      const blob = await res.blob();
      if (blob.size === 0) return null;

      const cache = await openMediaCache();
      if (cache) {
        try {
          await cache.put(
            key,
            new Response(blob, {
              status: 200,
              headers: {
                'Content-Type': contentType,
              },
            })
          );
          void pruneCache(cache);
        } catch {
          // Quota exceeded or private browsing — in-memory URL still works
        }
      }

      return rememberObjectUrl(key, URL.createObjectURL(blob));
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, run);
  return run;
}

/**
 * Resolve a full-resolution image URL for the lightbox, preferring:
 * 1. In-memory object URL (instant, 0ms)
 * 2. Persistent Cache Storage entry (token-independent across reloads)
 * 3. Live fetch (deduplicated with any in-flight background preload) & cache
 * Falls back to the direct Worker URL if caching/fetch fails.
 */
export async function resolveFullImageUrl(ref: MediaRef): Promise<string> {
  if (CONFIG.demoMode) {
    return mediaUrl(ref, 'full');
  }

  const syncHit = getCachedFullImageUrlSync(ref);
  if (syncHit) return syncHit;

  const key = cacheKeyFor(ref);
  const persistentHit = await readFromPersistentCache(key);
  if (persistentHit) return persistentHit;

  const fetched = await fetchAndStoreFullImage(ref, key);
  if (fetched) return fetched;

  // If a deduplicated background fetch was aborted right as the user clicked, retry once cleanly
  const retry = await fetchAndStoreFullImage(ref, key);
  return retry || mediaUrl(ref, 'full');
}

function waitForThumbnails(images: HTMLImageElement[], signal: AbortSignal): Promise<void> {
  const pending = images.filter((img) => !img.complete);
  if (pending.length === 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let remaining = pending.length;
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal.removeEventListener('abort', cleanup);
      for (const img of pending) {
        img.removeEventListener('load', onOneDone);
        img.removeEventListener('error', onOneDone);
      }
      resolve();
    };

    const onOneDone = () => {
      remaining -= 1;
      if (remaining <= 0) {
        cleanup();
      }
    };

    const timer = window.setTimeout(cleanup, THUMB_WAIT_TIMEOUT_MS);
    signal.addEventListener('abort', cleanup, { once: true });

    for (const img of pending) {
      if (img.complete) {
        onOneDone();
      } else {
        img.addEventListener('load', onOneDone, { once: true });
        img.addEventListener('error', onOneDone, { once: true });
      }
    }
  });
}

function waitForIdle(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => resolve();
    signal.addEventListener('abort', onAbort, { once: true });

    const done = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(done, { timeout: 600 });
    } else {
      globalThis.setTimeout(done, 150);
    }
  });
}

export function cancelFullImagePreload(): void {
  if (activePreloadController) {
    activePreloadController.abort();
    activePreloadController = null;
  }
}

/**
 * After all post thumbnails (photos + video thumbnails) finish loading,
 * download and cache full-resolution photos in the background.
 * Videos are intentionally skipped (their thumbnails are already loaded,
 * and full video streams only load when opened in the lightbox).
 */
export function schedulePostFullImagePreload(
  photos: PhotoItem[],
  thumbImages: HTMLImageElement[]
): void {
  cancelFullImagePreload();

  if (CONFIG.demoMode) return;

  // Strictly preload images only — never preload full video files
  const imageItems = photos.filter((p) => p.type === 'image');
  if (imageItems.length === 0) return;

  const controller = new AbortController();
  activePreloadController = controller;
  const { signal } = controller;

  void (async () => {
    await waitForThumbnails(thumbImages, signal);
    if (signal.aborted) return;

    await waitForIdle(signal);
    if (signal.aborted) return;

    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (!signal.aborted) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= imageItems.length) return;

        const photo = imageItems[idx];
        const key = cacheKeyFor(photo);

        if (objectUrls.has(key)) {
          continue;
        }

        // If already in persistent Cache Storage from an earlier visit, warm in-memory URL without network I/O
        const cached = await readFromPersistentCache(key);
        if (cached || signal.aborted) {
          continue;
        }

        await fetchAndStoreFullImage(photo, key, signal);
      }
    };

    const workers = Array.from(
      { length: Math.min(PRELOAD_CONCURRENCY, imageItems.length) },
      () => worker()
    );
    await Promise.all(workers);
  })();
}
