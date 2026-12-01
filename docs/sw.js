// Minimal service worker: makes the site installable as an app.
// No cache on purpose: every update of the site is used right away.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
