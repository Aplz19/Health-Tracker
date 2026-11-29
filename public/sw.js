const CACHE_NAME = "health-tracker-static-v3";
const OLD_CACHES = new Set(["health-tracker-v1", "health-tracker-static-v2"]);
const PRECACHE_ASSETS = ["/manifest.json", "/icon-192.png", "/icon-512.png"];
const STATIC_ASSETS = new Set([...PRECACHE_ASSETS, "/apple-touch-icon.png", "/favicon.ico"]);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => OLD_CACHES.has(name)).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    STATIC_ASSETS.has(url.pathname)
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // HTML, auth, APIs, and user data are always network-only. Caching an
  // authenticated page can expose stale data after sign-out or a deployment.
  if (request.mode === "navigate" || url.pathname.startsWith("/api/")) return;
  if (!isStaticAsset(url)) return;

  const cache = caches.open(CACHE_NAME).catch(() => null);
  const network = fetch(request);
  event.waitUntil(network.then(async (response) => {
    if (!response.ok || response.type !== "basic") return;
    const copy = response.clone();
    await (await cache)?.put(request, copy);
  }).catch(() => {}));
  event.respondWith(cache
    .then((store) => store?.match(request))
    .catch(() => undefined)
    .then((cached) => cached ?? network));
});
