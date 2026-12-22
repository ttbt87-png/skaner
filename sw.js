// Офлайн-кэш сканера. Кэш общий на домен с домашней бухгалтерией, поэтому чистим только свои ключи («scan-»).
const C='scan-v6',L='scan-lib-1',F=['./','index.html','engine.js','manifest.webmanifest','icon.svg','icon-192.png','icon-512.png','fonts/inter-latin.woff2','fonts/inter-cyrillic.woff2','fonts/manrope-latin.woff2','fonts/manrope-cyrillic.woff2'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(F)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('scan-')&&k!==C&&k!==L).map(k=>caches.delete(k)))));self.clients.claim()});
// Языки OCR и библиотеки не меняются: берём из кэша. Остальное — сначала сеть.
self.addEventListener('fetch',e=>{if(e.request.method!=='GET'||!e.request.url.startsWith('http'))return;
 const lib=/\.traineddata|\/lib\/|cdn\.jsdelivr|cdnjs\.cloudflare/.test(e.request.url),old=()=>caches.match(e.request,{ignoreSearch:true});
 const net=fetch.bind(self,e.request),get=()=>net().then(r=>{if(r.ok||r.type==='opaque'){const c=r.clone();e.waitUntil(caches.open(lib?L:C).then(x=>x.put(e.request,c)))}return r});
 if(lib)return e.respondWith(old().then(r=>r||get()));
 // слабая сеть: не ждём дольше 3 секунд, если копия уже есть
 e.respondWith(new Promise((ok,no)=>{const t=setTimeout(()=>old().then(r=>r&&ok(r)),3000);get().then(r=>{clearTimeout(t);ok(r)},x=>{clearTimeout(t);old().then(r=>r?ok(r):no(x))})}))});
