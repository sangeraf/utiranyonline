import {
  fetchPushConfig,
  removePushSubscription,
  savePushSubscription,
  sendTestPushNotification,
} from './api';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function initPwa(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    installListeners.forEach((cb) => cb());
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installListeners.forEach((cb) => cb());
  });

  if ('serviceWorker' in navigator) {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    swRegistrationPromise = navigator.serviceWorker
      .register(swUrl)
      .catch(() => null);
  }
}

export function onInstallAvailabilityChange(cb: () => void): () => void {
  installListeners.add(cb);
  return () => installListeners.delete(cb);
}

export function isRunningAsInstalledApp(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function canTriggerInstallPrompt(): boolean {
  return deferredInstallPrompt !== null;
}

export async function triggerInstallPrompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredInstallPrompt) return 'unavailable';
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  installListeners.forEach((cb) => cb());
  return choice.outcome;
}

export function isPushSupported(): boolean {
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

async function getSwRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  if (!swRegistrationPromise) {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    swRegistrationPromise = navigator.serviceWorker.register(swUrl).catch(() => null);
  }
  const reg = await swRegistrationPromise;
  if (!reg) return null;
  try {
    return await navigator.serviceWorker.ready;
  } catch {
    return reg;
  }
}

export interface PushStatus {
  supported: boolean;
  serverEnabled: boolean;
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!isPushSupported()) {
    return {
      supported: false,
      serverEnabled: false,
      subscribed: false,
      permission: 'unsupported',
    };
  }

  let serverEnabled = false;
  try {
    const cfg = await fetchPushConfig();
    serverEnabled = cfg.enabled;
  } catch {
    serverEnabled = false;
  }

  let subscribed = false;
  try {
    const reg = await getSwRegistration();
    if (reg) {
      const existing = await reg.pushManager.getSubscription();
      subscribed = existing !== null;
    }
  } catch {
    subscribed = false;
  }

  return {
    supported: true,
    serverEnabled,
    subscribed,
    permission: Notification.permission,
  };
}

export async function enablePushNotifications(): Promise<void> {
  if (!isPushSupported()) {
    throw new Error('Ez a böngésző nem támogatja a telefonos értesítéseket.');
  }

  const cfg = await fetchPushConfig();
  if (!cfg.enabled || !cfg.publicKey) {
    throw new Error('A telefonos értesítések még nincsenek beállítva a szerveren.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      'Az értesítések le vannak tiltva. Engedélyezd őket a böngésző címsorában vagy a telefon beállításaiban.'
    );
  }

  const reg = await getSwRegistration();
  if (!reg) {
    throw new Error('Nem sikerült elindítani az értesítési szolgáltatást. Frissítsd az oldalt.');
  }

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey),
    });
  }

  await savePushSubscription(subscription.toJSON());
}

export async function disablePushNotifications(): Promise<void> {
  if (!isPushSupported()) return;
  const reg = await getSwRegistration();
  if (!reg) return;
  const subscription = await reg.pushManager.getSubscription();
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe().catch(() => {});
  await removePushSubscription(endpoint).catch(() => {});
}

export async function testPushNotification(): Promise<void> {
  await sendTestPushNotification();
}
