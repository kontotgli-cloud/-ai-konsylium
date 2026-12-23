// CACHE_VERSION is generated from this worker and all precached assets.
// Run python scripts/stamp_sw.py before packaging; --check rejects a stale stamp.
const CACHE_VERSION = '8061b76ad746c97e9d7abd73aa1800ef4c8498e4979a7521fb5f1d806080cafa';
const ASSETS = ["./","./index.html","./style.css","./manifest.webmanifest","./icons/icon-192.png","./icons/icon-512.png","./app/ui.js","./app/b2.js","./app/ui-state.js","./app/response-format.js","./app/session.js","./app/council.js","./app/store.js","./app/canon.js","./app/compose.js","./app/decision.js"];
const scope = new URL(self.registration.scope);
const PREFIX = 'konsylium-j:' + encodeURIComponent(scope.href) + ':';
const CACHE = PREFIX + CACHE_VERSION;
const URLS = ASSETS.map(x=>new URL(x,scope).href);
self.addEventListener('install',e=>e.waitUntil((async()=>{
  // The new cache is separate; addAll is atomic. Revalidate assets with network.
  // Don't skipWaiting: keep an existing tab on one coherent version.
  const cache=await caches.open(CACHE);
  await cache.addAll(URLS.map(url=>new Request(url,{cache:'reload'})));
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  // Only caches for this exact registration scope. Old dev1 global cache is
  // deliberately left untouched; it is no longer consulted by this worker.
  for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET'||!URLS.includes(e.request.url))return;
  e.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const hit=await cache.match(e.request);
    return hit||fetch(e.request);
  })());
});
