// 브렐 메신저 — 휴대폰 앱 설치용 서비스 워커. 아무것도 저장하지 않고 그대로 통과시킨다.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',()=>{});
