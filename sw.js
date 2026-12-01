const CACHE_NAME = 'kathabarta-v3.7';
const FONT_CACHE_NAME = 'kathabarta-fonts-v3.7';

const APP_SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './sw.js',
  './kathabarta-glass-mark.svg'
];

const GOOGLE_FONTS_CSS =
  'https://fonts.googleapis.com/css2?family=Noto+Sans+Oriya:wght@400;600;700&family=Noto+Sans:wght@400;500;600;700&display=swap';

const SHEETJS_URL =
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';

async function precacheExternal(cache, url) {
  try {
    const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (response && (response.ok || response.type === 'opaque')) {
      await cache.put(url, response.clone());
      return response;
    }
  } catch (_err) {
    try {
      const opaqueRes = await fetch(url, { mode: 'no-cors' });
      if (opaqueRes) {
        await cache.put(url, opaqueRes.clone());
        return opaqueRes;
      }
    } catch (_nestedErr) {
      // Offline during install; runtime cache will populate when online
    }
  }
  return null;
}

async function precacheGoogleFonts() {
  const fontCache = await caches.open(FONT_CACHE_NAME);
  const cssResponse = await precacheExternal(fontCache, GOOGLE_FONTS_CSS);
  if (!cssResponse || cssResponse.type === 'opaque') {
    return;
  }
  try {
    const cssText = await cssResponse.text();
    const fontUrls = [];
    const regex = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g;
    let match;
    while ((match = regex.exec(cssText)) !== null) {
      if (fontUrls.indexOf(match[1]) === -1) {
        fontUrls.push(match[1]);
      }
    }
    await Promise.allSettled(
      fontUrls.map((fontUrl) => precacheExternal(fontCache, fontUrl))
    );
  } catch (_err) {
    // Ignore CSS parse failure; runtime cache-first handler covers fonts.gstatic.com
  }
}

async function precacheAppShell(appCache) {
  await Promise.all(
    APP_SHELL_FILES.map(async (assetPath) => {
      const headers = {};
      if (assetPath.endsWith('.css')) {
        headers.Accept = 'text/css,*/*;q=0.1';
      } else if (assetPath === './' || assetPath.endsWith('.html')) {
        headers.Accept = 'text/html,application/xhtml+xml,*/*;q=0.8';
      }
      const response = await fetch(assetPath, { headers });
      if (response && response.ok) {
        await appCache.put(assetPath, response);
      }
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const appCache = await caches.open(CACHE_NAME);
      await precacheAppShell(appCache);
      await Promise.allSettled([
        precacheExternal(appCache, SHEETJS_URL),
        precacheGoogleFonts()
      ]);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== FONT_CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Never intercept or cache backend API endpoints (/api/*) — always network-only
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    return;
  }

  if (request.method !== 'GET') {
    return;
  }

  // Runtime cache-first handler for Google Fonts CSS and fonts.gstatic.com (.woff2)
  if (
    url.origin === 'https://fonts.googleapis.com' ||
    url.origin === 'https://fonts.gstatic.com'
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(FONT_CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        try {
          const networkRes = await fetch(request);
          if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
            cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch (_err) {
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // SheetJS CDN: cache-first
  if (url.origin === 'https://cdn.sheetjs.com') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        try {
          const networkRes = await fetch(request);
          if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
            cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch (_err) {
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // Same-origin app shell: cache-first with background refresh + offline fallback
  if (url.origin === self.location.origin) {
    if (
      url.pathname.startsWith('/@') ||
      url.pathname.startsWith('/node_modules/')
    ) {
      return;
    }
    const expectsCss =
      request.destination === 'style' || url.pathname.endsWith('.css');
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        const cachedType = cached
          ? (cached.headers.get('content-type') || '').toLowerCase()
          : '';
        const cacheValid =
          Boolean(cached) && (!expectsCss || cachedType.includes('text/css'));
        if (cacheValid) {
          event.waitUntil(
            fetch(request)
              .then((res) => {
                const resType = (
                  (res && res.headers && res.headers.get('content-type')) ||
                  ''
                ).toLowerCase();
                if (res && res.ok && (!expectsCss || resType.includes('text/css'))) {
                  return cache.put(request, res.clone());
                }
              })
              .catch(() => {})
          );
          return cached;
        }
        try {
          const networkRes = await fetch(request);
          const netType = (
            (networkRes &&
              networkRes.headers &&
              networkRes.headers.get('content-type')) ||
            ''
          ).toLowerCase();
          if (
            networkRes &&
            networkRes.ok &&
            (!expectsCss || netType.includes('text/css'))
          ) {
            cache.put(request, networkRes.clone());
          }
          return networkRes;
        } catch (_err) {
          if (request.mode === 'navigate') {
            const fallback = await cache.match('./index.html');
            if (fallback) {
              return fallback;
            }
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        }
      })()
    );
  }
});
