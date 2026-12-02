// Service worker: ให้แอพเปิดได้แม้ไม่มีเน็ต และจำตัวอ่านสลิป (OCR) ไว้หลังโหลดครั้งแรก
const VERSION = 'v2';
const APP_CACHE = 'app-' + VERSION;
const LIB_CACHE = 'libs-v1'; // ไฟล์จาก CDN (tesseract, jsQR, ข้อมูลภาษาไทย) — ไม่ล้างเมื่ออัปเดตแอพ
const APP_FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('app-') && k !== APP_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    // ไฟล์ของแอพ: ลองเน็ตก่อน (ได้เวอร์ชันใหม่เสมอ) ถ้าไม่มีเน็ตใช้ที่เก็บไว้
    e.respondWith(
      fetch(req, { cache: 'no-cache' }).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(APP_CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
    );
    return;
  }

  // ไฟล์จากภายนอก (CDN): ใช้ที่เก็บไว้ก่อน ถ้าไม่มีค่อยโหลดแล้วเก็บ
  e.respondWith(
    caches.open(LIB_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    })
  );
});
