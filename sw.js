/* ليزر تاج — offline shell */
const CACHE = 'lasertag-v26';
const FILES = [
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./assets/characters/Character_Soldier.glb",
  "./assets/environment/Container_Long.glb",
  "./assets/environment/Crate.glb",
  "./assets/environment/Debris_Tires.glb",
  "./assets/environment/ExplodingBarrel.glb",
  "./assets/environment/StreetLight.glb",
  "./assets/environment/TrafficCone.glb",
  "./assets/weapons/AK.glb",
  "./assets/weapons/Grenade.glb",
  "./assets/weapons/Pistol.glb",
  "./assets/weapons/Shotgun.glb"
];
self.addEventListener('install', e => {
  /* كل ملف لوحده: لو واحد فشل الباقي يتحفظ والمتصفح يفضل شغال أوفلاين */
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => c.add(f).catch(() => 0)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const nav = e.request.mode === 'navigate';
  if (nav) {
    /* الصفحة: الشبكة الأول (عشان أي تحديث يبان)، ولو مفيش نت ارجع للكاش */
    e.respondWith(fetch(e.request).then(res => {
      if (res && res.status === 200) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, {ignoreSearch: true}).then(h => h || caches.match('./index.html'))));
    return;
  }
  e.respondWith(
    caches.match(e.request, {ignoreSearch: true}).then(hit => hit || fetch(e.request).then(res => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
