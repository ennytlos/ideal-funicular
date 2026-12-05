'use client';

export interface WebPushSubscriptionResult {
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}

const SYNC_CACHE_KEY = 'noor_web_push_sync_v1';
const SYNC_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Re-sync at most once per 7 days unless user/endpoint changes

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isClassicIos = /iPad|iPhone|iPod/i.test(ua);
  // iPadOS 13+ reports Macintosh with multi-touch
  const isIpadOs = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
  return isClassicIos || isIpadOs;
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

export function isIosSafari(): boolean {
  if (!isIosDevice() || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  // Exclude Chrome (CriOS), Firefox (FxiOS), Edge (EdgiOS), Opera (OPiOS), Facebook/Instagram/Twitter in-app browsers
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|FBAN|FBAV|Instagram|Line\/|Twitter|WhatsApp/i.test(ua);
  return /Safari/i.test(ua) && !isOtherIosBrowser;
}

export function isRunningAsInstalledPwa(): boolean {
  if (typeof window === 'undefined') return false;
  const displayModeStandalone =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches);
  const iosStandalone = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
  return displayModeStandalone || iosStandalone;
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * Ensures `/sw.js` is registered and returns the active ServiceWorkerRegistration.
 */
async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  let reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg) {
    reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  }
  return navigator.serviceWorker.ready;
}

/**
 * Persists a Web Push subscription to `/api/notifications/subscribe`, throttled via localStorage
 * so repeated visits don't cause redundant Firestore writes.
 */
async function syncSubscriptionWithServer(
  subscription: PushSubscription,
  userId?: string | null,
  force = false
): Promise<boolean> {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return false;
  }

  const platform = isIosDevice() ? 'ios-pwa' : 'web';
  const normalizedUid = userId || null;

  if (!force) {
    try {
      const raw = localStorage.getItem(SYNC_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw);
        if (
          cached?.endpoint === json.endpoint &&
          cached?.userId === normalizedUid &&
          typeof cached?.syncedAt === 'number' &&
          Date.now() - cached.syncedAt < SYNC_TTL_MS
        ) {
          return true;
        }
      }
    } catch {
      // Ignore cache read error
    }
  }

  const res = await fetch('/api/notifications/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: json,
      platform,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    }),
  });

  if (!res.ok) {
    return false;
  }

  try {
    localStorage.setItem(
      SYNC_CACHE_KEY,
      JSON.stringify({
        endpoint: json.endpoint,
        userId: normalizedUid,
        syncedAt: Date.now(),
      })
    );
  } catch {
    // Non-fatal
  }

  return true;
}

/**
 * Must be triggered from a direct user gesture (button tap) on iOS 16.4+ PWA.
 * Requests Notification permission, subscribes to PushManager with VAPID public key,
 * and saves the subscription to Firestore via `/api/notifications/subscribe`.
 */
export async function subscribeToWebPush(
  userId?: string | null
): Promise<WebPushSubscriptionResult> {
  if (!isWebPushSupported()) {
    return {
      subscribed: false,
      permission: 'unsupported',
      reason: isIosDevice() && !isRunningAsInstalledPwa()
        ? 'On iPhone/iPad, add Noor Library to your Home Screen first to enable notifications.'
        : 'Push notifications are not supported in this browser.',
    };
  }

  const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidPublicKey) {
    return {
      subscribed: false,
      permission: Notification.permission,
      reason: 'Web push VAPID public key is not configured yet.',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      subscribed: false,
      permission,
      reason:
        permission === 'denied'
          ? 'Notifications are blocked in your device or browser settings.'
          : 'Notification permission was dismissed.',
    };
  }

  const reg = await getServiceWorkerRegistration();
  let subscription = await reg.pushManager.getSubscription();

  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }

  const saved = await syncSubscriptionWithServer(subscription, userId, true);
  return {
    subscribed: saved,
    permission: 'granted',
    reason: saved ? undefined : 'Could not save push subscription to server.',
  };
}

/**
 * Silently syncs an already-granted Web Push subscription (e.g. after sign-in or returning to iOS PWA).
 * Never prompts the user for permission.
 */
export async function syncExistingWebPushSubscription(userId?: string | null): Promise<void> {
  if (!isWebPushSupported()) return;
  if (Notification.permission !== 'granted') return;

  const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidPublicKey) return;

  try {
    const reg = await getServiceWorkerRegistration();
    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
    }
    await syncSubscriptionWithServer(subscription, userId, false);
  } catch (err) {
    console.warn('Silent web push sync failed:', err);
  }
}
