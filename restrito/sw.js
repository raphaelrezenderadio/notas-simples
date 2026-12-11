// Notas Simples 3.0 — guarda só os arquivos do app (nunca notas) para abrir sem internet.
const CACHE = 'notas-restrito-v31';
const FILES = ['./', './index.html', './style.css?v=30', './app.js?v=30', './core.js?v=30', './manifest.webmanifest', './apple-touch-icon.png?v=31', './icon-192.png?v=31', './icon-512.png?v=31', './icon-maskable-512.png?v=31',
  './fontes/NotasSimplesSans-Regular.woff2', './fontes/NotasSimplesSans-Bold.woff2'];
const assets = new Set(FILES.map(p => new URL(p, self.registration.scope).href));
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  await c.addAll(FILES.map(p => new Request(p, {cache: 'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const n of await caches.keys()) if (n.startsWith('notas-') && n !== CACHE) await caches.delete(n);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || !r.url.startsWith(self.registration.scope)) return;
  const nav = r.mode === 'navigate';
  if (!nav && !assets.has(r.url)) return;
  e.respondWith((async () => {
    try { const res = await fetch(r, {cache: 'no-cache'}); if (res.ok) return res; } catch {}
    const c = await caches.open(CACHE);
    return (await c.match(nav ? './index.html' : r)) || Response.error();
  })());
});
