// Lumina's service worker: shows notifications, and a plain page when Lumina cannot be reached. It never keeps app files or data,
// so there is no old version and no old number to get stuck on.
const OFFLINE = "/offline.html"; // fetched again whenever this file changes: version 3
self.addEventListener("install", (e) => { e.waitUntil(caches.open("lumina-offline").then((c) => c.add(new Request(OFFLINE, { cache: "reload" })))); self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(OFFLINE)) ?? Response.error()));
});

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { m = { title: "Lumina", body: e.data ? e.data.text() : "" }; }
  e.waitUntil((async () => {
    if (typeof m.open === "number" && self.navigator.setAppBadge) await (m.open ? self.navigator.setAppBadge(m.open) : self.navigator.clearAppBadge()).catch(() => undefined);
    // "fixed" takes the place of the problem it belongs to, without a sound
    await self.registration.showNotification(m.title || "Lumina", {
      body: m.body || "", tag: m.tag, renotify: Boolean(m.tag) && !m.resolved, silent: Boolean(m.resolved), icon: "/icon-192.png", badge: "/badge-96.png",
      requireInteraction: m.severity === "critical" && !m.resolved, data: m,
      actions: m.key ? [{ action: "ack", title: "I know" }] : [],
    });
  })());
});

// A page that is open already goes there itself, so half-typed settings are not lost; otherwise a new one is opened.
async function open(url) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const here = all.find((c) => c.visibilityState === "visible") || all[0];
  if (!here) { await self.clients.openWindow(url); return; }
  here.postMessage({ go: new URL(url, self.location.origin).hash || "#/overview" });
  await here.focus().catch(() => undefined);
}

self.addEventListener("notificationclick", (e) => {
  const m = e.notification.data || {};
  e.notification.close();
  if (e.action !== "ack") { e.waitUntil(open(m.url || "/")); return; }
  // "I know": the notification carries a code for this, so it works long after the sign-in on this phone has ended. If it does not work
  // after all, the problem is put back on the screen and the page opens: an "I know" that got lost must not look like one that counted.
  e.waitUntil((async () => {
    const r = await fetch(m.ack ? "/api/alerts/ack-code" : "/api/alerts/ack", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: m.key, instanceId: m.instanceId, hours: null, ...(m.ack ? { ack: m.ack } : {}) }) }).catch(() => null);
    if (r && r.ok) await self.registration.showNotification("Acknowledged", { body: m.title, tag: m.tag, silent: true, icon: "/icon-192.png", badge: "/badge-96.png", data: { url: m.url } });
    else if (r && r.status === 404) await self.registration.showNotification("Already over", { body: m.title, tag: m.tag, silent: true, icon: "/icon-192.png", badge: "/badge-96.png", data: { url: m.url } });
    else { await self.registration.showNotification(m.title || "Lumina", { body: "Your \"I know\" did not reach Lumina. Open it to try again.", tag: m.tag, icon: "/icon-192.png", badge: "/badge-96.png", data: { ...m, ack: undefined, key: undefined } }); await open(m.url || "/#/alerts"); }
  })());
});
