const CACHE_NAME = 'noor-static-cache-v3';
const BOOKS_CACHE_NAME = 'noor-books-cache-v3';

const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/noor_logo.png',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png',
  '/icons/apple-touch-icon.png',
  '/icons/badge-96x96.png',
];

// Normalize mobile/canonical deep-link URLs into valid web routes
function normalizeNotificationUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '/dashboard';
  let url = rawUrl.trim();
  if (!url) return '/dashboard';

  // Keep same-origin absolute URLs as relative paths
  try {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      const parsed = new URL(url);
      if (parsed.origin === self.location.origin) {
        url = parsed.pathname + parsed.search + parsed.hash;
      } else {
        return url;
      }
    }
  } catch {
    return '/dashboard';
  }

  url = url.replace(/^noorlibrary:\/\//i, '/');
  if (!url.startsWith('/')) url = `/${url}`;

  // Remap Expo Router mobile tab routes to Next.js web routes
  if (url === '/(tabs)/home' || url === '/home') return '/';
  if (url.startsWith('/(tabs)/quran')) return url.replace('/(tabs)/quran', '/quran');
  if (url.startsWith('/(tabs)/support') || url === '/support') return '/tip';
  if (url.startsWith('/(tabs)/explore') || url === '/explore') return '/books';
  if (url.startsWith('/(tabs)/clips')) return '/media';
  if (url.startsWith('/(tabs)/account') || url === '/account' || url === '/profile') return '/dashboard';
  if (url.startsWith('/book/')) return url.replace('/book/', '/books/');
  if (url.startsWith('/course/')) return url.replace('/course/', '/courses/');
  if (url.startsWith('/society/')) return url.replace('/society/', '/societies/');
  if (url === '/notifications') return '/dashboard';

  return url;
}

// Install Event: Pre-cache static shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        STATIC_ASSETS.map((asset) => cache.add(asset).catch(() => null))
      );
    })
  );
  self.skipWaiting();
});

// Activate Event: Clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== BOOKS_CACHE_NAME) {
            return caches.delete(key);
          }
          return null;
        })
      );
    })
  );
  self.clients.claim();
});

// Push Event: Display native OS notification (iOS 16.4+ PWA, macOS, Windows, Android Web)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Noor Library',
    body: 'You have a new update from Noor Library.',
    url: '/dashboard',
    icon: '/icons/icon-192x192.png',
    badge: '/icons/badge-96x96.png',
    tag: 'noor-notification',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...parsed,
        body: parsed.body || parsed.message || payload.body,
        url: parsed.url || parsed.deepLink || parsed.data?.url || payload.url,
      };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const targetUrl = normalizeNotificationUrl(payload.url);

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Noor Library', {
      body: payload.body,
      icon: payload.icon || '/icons/icon-192x192.png',
      badge: payload.badge || '/icons/badge-96x96.png',
      tag: payload.tag || payload.notifId || 'noor-notification',
      renotify: true,
      data: {
        url: targetUrl,
        notifId: payload.notifId || null,
      },
    })
  );
});

// Notification Click Event: Focus existing PWA window or open target page
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl = event.notification?.data?.url || '/';
  const targetUrl = normalizeNotificationUrl(rawUrl);
  const fullTargetUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === self.location.origin) {
            if ('navigate' in client) {
              client.navigate(fullTargetUrl).catch(() => null);
            }
            return client.focus();
          }
        } catch {
          // Ignore malformed client URL
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullTargetUrl);
      }
      return null;
    })
  );
});

// Push Subscription Change Event: Re-sync if browser/iOS rotates push endpoint
self.addEventListener('pushsubscriptionchange', (event) => {
  const appServerKey = event.oldSubscription?.options?.applicationServerKey;
  if (!appServerKey) return;

  event.waitUntil(
    self.registration.pushManager
      .subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      })
      .then((newSub) =>
        fetch('/api/notifications/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subscription: newSub.toJSON(),
            platform: 'web',
          }),
        })
      )
      .catch(() => null)
  );
});

// Fetch Event: Network-First falling back to Cache (same-origin GET only)
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never intercept non-GET requests (POST, PUT, DELETE, OPTIONS, etc.)
  if (request.method !== 'GET') {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests (Firebase Auth, Firestore streams, Google OAuth, Bunny CDN, etc.)
  if (url.origin !== self.location.origin) {
    return;
  }

  // 1. Handle JSON books read APIs with Network-First and dynamic offline caching
  if (url.pathname.startsWith('/api/read/')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 200) {
            const responseClone = response.clone();
            caches.open(BOOKS_CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return response;
        })
        .catch(() => {
          return caches.match(request).then((cachedResponse) => {
            if (cachedResponse) {
              return cachedResponse;
            }
            return new Response(
              JSON.stringify({ error: 'Service Unavailable' }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            );
          });
        })
    );
    return;
  }

  // 2. Bypass Service Worker for all other /api/ routes and auth routes so live data & sessions are never stale
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/__/auth/') ||
    url.pathname.includes('/auth/') ||
    url.search.includes('auth=')
  ) {
    return;
  }

  // 3. Handle static page / assets caching with Network-First strategy
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 200) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone);
          });
        }
        return response;
      })
      .catch(() => {
        return caches.match(request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (request.mode === 'navigate') {
            return caches.match('/');
          }
          return new Response(
            'Service Unavailable',
            { status: 503, headers: { 'Content-Type': 'text/plain' } }
          );
        });
      })
  );
});
