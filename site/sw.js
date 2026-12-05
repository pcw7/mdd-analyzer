// 서비스 워커: 네트워크 먼저, 실패하면 마지막으로 받아 둔 캐시를 쓴다. 경로는 모두 상대 경로(GitHub Pages 하위 폴더 대응).
// 앱 파일을 바꿔 배포할 때는 VERSION을 올려 옛 캐시를 지운다.
const VERSION = 'v4'; // 디자인 7단계(살아 있는 느낌: 그려지는 선·맥박·모핑·알약·드래그 구간·배경 흐름, 2026-12-05) 반영
const CACHE = `mdd-${VERSION}`;
const CHART_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
const SHELL = [
  './', 'index.html', 'app.js', 'mdd.js', 'terrain.js', 'format.js', 'mode.js', 'style.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(SHELL.map((u) => cache.add(u).catch(() => {}))))
      .catch(() => {})
      .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('mdd-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && req.url !== CHART_CDN) return;
  // 공유 페이지(s/)는 캐시하지 않고 그대로 네트워크에 맡긴다
  if (sameOrigin && url.pathname.startsWith(new URL('s/', self.registration.scope).pathname)) return;

  event.respondWith(
    fetch(req).then((res) => {
      if (res && (res.ok || res.type === 'opaque')) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || Response.error())));
});
