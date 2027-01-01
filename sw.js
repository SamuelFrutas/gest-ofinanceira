// Abre o app sem internet. Arquivos do site: sempre a versão mais nova, com cópia de reserva.
// Bibliotecas do Firebase: têm versão no endereço e não mudam, então vêm direto da cópia.
const CACHE = 'gestao-financeira-v210';
const SDK = ['app', 'auth', 'firestore'].map(n => `https://www.gstatic.com/firebasejs/11.10.0/firebase-${n}.js`);
const SHELL = ['./', './css/app.css', './js/app.js', './js/core.js', './js/store.js', './js/ui.js', './js/firebase.js', './manifest.webmanifest', './icons/app-icon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })));
  await Promise.allSettled(SDK.map(url => cache.add(url)));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.href.startsWith('https://www.gstatic.com/firebasejs/')) {
    event.respondWith((async () => {
      const cached = await caches.match(request); if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then(c => c.put(request, copy))); }
      return response;
    })());
  } else if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'no-cache' });
        if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then(c => c.put(request, copy))); }
        return response;
      } catch (error) {
        const cached = await caches.match(request, { ignoreSearch: true }) || (request.mode === 'navigate' && await caches.match('./'));
        if (cached) return cached;
        throw error;
      }
    })());
  }
});
