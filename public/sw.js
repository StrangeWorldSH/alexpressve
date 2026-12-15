/* AlExpressVE Service Worker — Push & Mobile Cellular Notifications */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let title = 'AlExpressVE';
  let body = 'Tienes una nueva actualización en tu cuenta.';
  let url = './';
  let tag = 'alexpressve-alert';

  if (event.data) {
    try {
      const payload = event.data.json();
      if (payload && typeof payload === 'object') {
        if (payload.title) title = String(payload.title);
        if (payload.body) body = String(payload.body);
        if (payload.url) url = String(payload.url);
        if (payload.tag) tag = String(payload.tag);
      }
    } catch {
      try {
        const text = event.data.text();
        if (text) body = text;
      } catch {
        // ignore payload parse error
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: './favicon-192x192.png',
      badge: './favicon-192x192.png',
      tag,
      renotify: true,
      vibrate: [140, 60, 140],
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
