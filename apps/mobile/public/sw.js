/**
 * Fako Ride's offline copy, for the browser version of the app.
 *
 * Three kinds of request, three rules:
 *
 *   the page itself      network first, the saved copy only when offline — so
 *                        a new release reaches her on the next open, never
 *                        hidden behind an old cached page
 *   the app's own files  cache first. Expo names them by their content hash
 *                        (/_expo/static/…, /assets/…), so a cached one is never
 *                        stale: a new release has new names. This includes the
 *                        2.8 MB Fako map, fetched once and kept.
 *   everything else      left alone — above all the API, which is another
 *                        origin and must always be live: a fare or a driver's
 *                        position from a cache would be a lie.
 *
 * Bump VERSION to drop every old copy on the next visit.
 */

const VERSION = "fako-web-3";
const PAGE = "/";

/**
 * Save the page and the code it loads, straight away.
 *
 * On the very first visit the app's code was fetched before this worker
 * existed, so nothing caught it, and opening the app offline the next time
 * found the page but not the app. The page names its own code
 * (/_expo/static/…), so read those names out of it and save them now. The map
 * and fonts are saved the first time they are used.
 */
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      const page = await fetch(PAGE, { cache: "no-store" });
      const html = await page.clone().text();
      await cache.put(PAGE, page);
      // Once each: the stylesheet is named twice (preload, then stylesheet),
      // and addAll refuses a list with the same file in it twice — which
      // failed the whole install.
      const code = [...new Set([...html.matchAll(/(?:src|href)="(\/_expo\/[^"]+)"/g)].map((m) => m[1]))];
      // The page alone is still worth having; never fail the install over this.
      await cache.addAll(code).catch(() => undefined);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

function isAppFile(url) {
  return (
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/_expo/") ||
      url.pathname.startsWith("/assets/") ||
      /\.(png|ico|ttf|woff2?)$/.test(url.pathname))
  );
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);

  // Opening the app, at any of its addresses: every route is the one page.
  if (request.mode === "navigate" && url.origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(PAGE, copy));
          return response;
        })
        .catch(() => caches.match(PAGE)),
    );
    return;
  }

  if (isAppFile(url)) {
    event.respondWith(
      caches.match(request).then(
        (saved) =>
          saved ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(VERSION).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
