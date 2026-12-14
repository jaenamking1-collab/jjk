// 설치 조건용 서비스 워커. 아무것도 저장하지 않고 요청을 그대로 넘긴다.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
