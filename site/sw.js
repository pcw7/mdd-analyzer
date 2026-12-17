// 서비스 워커. 경로는 모두 상대 경로(GitHub Pages 하위 폴더 대응).
// - 앱 파일(셸): 네트워크 먼저, 안 되면 캐시
// - Chart.js(주소에 버전이 있다)·글꼴: 캐시 먼저, 없으면 네트워크
// - 데이터(data/): 캐시가 있으면 바로 주고 뒤에서 새로 받아 둔다(stale-while-revalidate). 새 것이 다르면 열린 페이지에 알려 조용히 갈아 끼운다(app.js).
//   캐시가 6시간보다 오래됐으면 새 것을 4초까지 먼저 기다린다
// - 공유 페이지(s/)는 캐시하지 않는다
// VERSION 은 배포 때 워크플로가 커밋 해시로 바꿔 넣는다(deploy.yml). 바뀌면 옛 캐시를 지운다. 로컬에서는 'dev'
const VERSION = 'dev';
const CACHE = `mdd-${VERSION}`;
const CHART_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
const SHELL = [
  './', 'index.html', 'app.js', 'mdd.js', 'format.js', 'mode.js', 'style.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png', 'icons/icon.svg', 'icons/favicon-32.png',
  'fonts/Geist-sub.woff2', 'fonts/NotoSansKR-sub.woff2', 'data/index.json', CHART_CDN,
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

// 응답이 바뀌었는지는 ETag·Last-Modified 로 본다. 둘 다 없으면 모른다고 보고 알리지 않는다(알림 → 다시 받기 → 알림의 되풀이를 막는다)
function signature(res) {
  return res.headers.get('etag') || res.headers.get('last-modified') || '';
}

function store(req, res) {
  if (res && (res.ok || res.type === 'opaque')) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

function networkFirst(req) {
  return fetch(req).then((res) => store(req, res))
    .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || Response.error()));
}

function cacheFirst(req) {
  return caches.match(req).then((hit) => hit || fetch(req).then((res) => store(req, res)));
}

// 캐시된 데이터가 이보다 오래됐으면(받은 때의 date 머리글 기준) 새 것을 먼저 잠깐 기다린다 — 오랜만에 열었을 때 지난 데이터가 보이지 않게.
// 데이터는 하루 두 번(한국 아침) 바뀌니, 몇 시간 안에 다시 열면 캐시로 바로 그린다
const MAX_AGE = 6 * 3600 * 1000;
const NET_WAIT = 4000;
function ageOf(res) {
  const d = Date.parse(res.headers.get('date') || '');
  return Number.isNaN(d) ? Infinity : Date.now() - d;
}

async function staleWhileRevalidate(event, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  let servedHit = false; // 캐시를 내줬을 때만, 새 것이 다르면 페이지에 알린다(새 것을 바로 내줬으면 알릴 필요 없음)
  const refresh = fetch(req).then(async (res) => {
    if (!res || !res.ok) return res;
    await cache.put(req, res.clone());
    const before = servedHit && hit ? signature(hit) : '';
    const after = signature(res);
    if (before && after && before !== after) {
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const c of clients) c.postMessage({ type: 'data-updated', url: req.url });
    }
    return res;
  }).catch(() => null);
  if (hit && ageOf(hit) < MAX_AGE) {
    servedHit = true;
    event.waitUntil(refresh);
    return hit;
  }
  if (hit) { // 오래된 캐시: 네트워크를 NET_WAIT 까지 기다리고, 늦거나 실패하면 캐시(새 것이 오면 알림으로 갈아 끼운다)
    const res = await Promise.race([refresh, new Promise((r) => setTimeout(r, NET_WAIT, null))]);
    if (res && res.ok) return res;
    servedHit = true;
    event.waitUntil(refresh);
    return hit;
  }
  const res = await refresh;
  return res || Response.error();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    if (req.url === CHART_CDN) event.respondWith(cacheFirst(req));
    return;
  }
  const scopePath = (rel) => new URL(rel, self.registration.scope).pathname;
  if (url.pathname.startsWith(scopePath('s/'))) return;
  if (url.pathname.startsWith(scopePath('fonts/'))) event.respondWith(cacheFirst(req)); // 글꼴은 바뀌지 않는다(바뀌면 배포가 SW 버전을 올려 셸을 다시 담는다)
  else if (url.pathname.startsWith(scopePath('data/'))) event.respondWith(staleWhileRevalidate(event, req));
  else event.respondWith(networkFirst(req));
});
