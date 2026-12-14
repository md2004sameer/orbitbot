// Cache only the public offline notepad. Workspace data always goes to the server.
const cacheName = "orbitbot-offline-v1";
const assets = ["/offline.html", "/offline.js"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("orbitbot-offline-") && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || event.request.method !== "GET") return;
  if (assets.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.pathname)));
  } else if (event.request.mode === "navigate" && ["/","/index.html"].includes(url.pathname)) {
    event.respondWith(fetch(event.request).catch(async () => (await caches.open(cacheName)).match("/offline.html")));
  }
});
