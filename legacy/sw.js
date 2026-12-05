const NEW = 'https://trip-gether.web.app';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
    for (const k of await caches.keys()) await caches.delete(k);
    const cs = await self.clients.matchAll({ type: 'window' });
    await self.registration.unregister();
    cs.forEach((c) => { const u = new URL(c.url); c.navigate(NEW + u.pathname + u.search + u.hash).catch(() => { }); });
})()));
