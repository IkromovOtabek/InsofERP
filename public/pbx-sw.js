/*
 * Insof ERP — brauzer telefoni bildirishnomalari. Kiruvchi qo'ng'iroq kompyuter ekranida kartochka bo'lib chiqadi
 * («Javob berish» / «Rad etish» tugmalari bilan); bosilgan amal ochiq ERP oynalariga yuboriladi (components/softphone.tsx).
 * Kesh yoki tarmoq so'rovlariga aralashmaydi.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick", (e) => {
  const action = e.action || "open";
  const data = e.notification.data || {};
  e.notification.close();
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) w.postMessage({ pbx: action, id: data.id });
    if (action === "reject") return;
    const w = wins.find((x) => x.focused) || wins[0];
    if (w) { try { await w.focus(); } catch (_) { /* fokus berilmadi */ } }
    else await self.clients.openWindow(data.url || "/crm");
  })());
});
