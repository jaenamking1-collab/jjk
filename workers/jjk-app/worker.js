// 앱 페이지 중계: 허용 목록의 파일만 GitHub Pages 에서 받아 넘긴다. 나머지는 404.
const ORIGIN = 'https://jaenamking1-collab.github.io/jjk/';
const ALLOW = new Set([
  'portfolio.html', 'm.html', 'calc.js', 'script_versions.json', 'dist_notice.html',
  'ticker.html', 'ticker.webmanifest', 'ticker-192.png', 'ticker-512.png', 'dist_snapshot.txt',
  'apt.html', 'apt_dong.json',
]);
// 노치 새 판: 학교 망이 GitHub 릴리스 파일 서버를 끊어서(2026-11-26) 여기로도 받게 한다. 받는 쪽이 GitHub 지문과 대조한다.
const NOTCH = 'https://github.com/jaenamking1-collab/jjk/releases/download/notch/NotchCat.exe';

export default {
  async fetch(req) {
    const url = new URL(req.url);
    let p = url.pathname.replace(/^\/+/, '');
    if (p === '') return Response.redirect(url.origin + '/m.html', 302);
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Not found', { status: 404 });
    if (p === 'NotchCat.exe') {
      const r = await fetch(NOTCH, { method: req.method, cf: { cacheTtl: 0 } });
      if (!r.ok) return new Response('Upstream error', { status: 502 });
      const h = new Headers({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="NotchCat.exe"',
        'Cache-Control': 'no-store',
      });
      const len = r.headers.get('Content-Length');
      if (len) h.set('Content-Length', len);
      return new Response(r.body, { headers: h });
    }
    // 노치 스팀 무료 쪽: 학교 망이 스팀 상점·GamerPower 연결을 끊어서(2026-12-14) 여기로 받는다. 네 곳의 GET 만(2026-12-18 에픽 무료 목록, 12-26 에일리언웨어·레노버 소식 세 곳 추가).
    if (p === 'steam') {
      const u = url.searchParams.get('u') || '';
      if (!/^https:\/\/(store\.steampowered\.com|www\.gamerpower\.com|store-site-backend-static-ipv4\.ak\.epicgames\.com|www\.alienwarearena\.com|squadtonight\.com|news\.google\.com|gg\.deals|keepfreegames\.com)\//.test(u)) return new Response('Not found', { status: 404 });
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) notch-cat', Cookie: 'birthtime=0; wants_mature_content=1; lastagecheckage=1-0-1990', 'Accept-Language': 'ko-KR,ko' }, cf: { cacheTtl: 0 } });
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': r.headers.get('Content-Type') || 'text/plain', 'Cache-Control': 'no-store' } });
    }
    if (!ALLOW.has(p)) return new Response('Not found', { status: 404 });
    const r = await fetch(ORIGIN + p + url.search, { cf: { cacheTtl: 60 } });
    const h = new Headers(r.headers);
    h.set('Cache-Control', 'no-cache');
    return new Response(r.body, { status: r.status, headers: h });
  },
};
