// 브렐 메신저 — 휴대폰 앱 설치용 서비스 워커. 아무것도 저장하지 않고 그대로 통과시킨다.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',()=>{});

// 휴대폰 전용 알림: PC가 빈 푸시를 보내면 내용을 받아서 띄운다
self.addEventListener('push',e=>e.waitUntil((async()=>{
 let notes=[];
 try{const s=await self.registration.pushManager.getSubscription();
  const j=await fetch('/api/push/latest?ep='+encodeURIComponent(s?s.endpoint:''),{cache:'no-store',credentials:'same-origin'}).then(r=>r.json());notes=j.notes||[]}catch(x){}
 if(!notes.length)notes=[{title:'브렐 메신저',body:'새 답이 왔어요',room:''}];
 for(const n of notes.slice(-5))await self.registration.showNotification(n.title||'브렐 메신저',{body:n.body||'',tag:'bm-'+(n.room||'x'),renotify:true,icon:'/icon-192.png',badge:'/icon-192.png',data:{room:n.room||''}});
})()));
self.addEventListener('notificationclick',e=>{e.notification.close();const room=e.notification.data?.room||'';
 e.waitUntil((async()=>{const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const c of cs){try{c.postMessage({bmOpen:room});await c.focus();return}catch(x){}}
  await self.clients.openWindow('/'+(room?'?room='+encodeURIComponent(room):''))})())});
