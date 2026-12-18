// 은경 전용 중계 입구(2026-12-18). 은경 Claude(해외 서버)가 막히는 국내 주소를 집 탭이 대신 열어 준다.
//   은경 Claude: GET /get?url=<주소>[&referer=<주소>]  머리 X-Key: <은경 열쇠> (또는 &k=)
//                → 탭이 받아 올 때까지 최대 100초 기다렸다가 받은 내용 그대로 돌려준다. 원래 상태코드는 X-Status.
//                GET /health → 탭이 마지막으로 다녀간 시각.
//   탭(tools/ek_relay.py): GET /tab/next → 할 일 하나, POST /tab/put?id= → 결과. 머리 X-Key: <탭 열쇠>(숙소 중계 열쇠와 같다).
// 재남 중계(tab-fetch 브랜치)는 공개라 따로 만들었다 — 여기 요청·결과는 어디에도 공개되지 않고 받아 가면 지운다.
const WAIT_MS = 100e3, CHUNK = 1 << 20, MAX_B64 = 14 << 20, OLD_MS = 10 * 60e3;

export function authed(req, url, key) {
  const k = req.headers.get('x-key') || url.searchParams.get('k') || '';
  if (!key || k.length !== key.length) return false;
  let d = 0;
  for (let i = 0; i < k.length; i++) d |= k.charCodeAt(i) ^ key.charCodeAt(i);
  return d === 0;
}

export function validTarget(u) {
  try {
    const x = new URL(u);
    return (x.protocol === 'http:' || x.protocol === 'https:') && !!x.hostname;
  } catch { return false; }
}

const txt = (s, status = 200, h = {}) => new Response(s, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...h } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const hub = env.HUB.get(env.HUB.idFromName('main'));
    const p = url.pathname;
    if (p.startsWith('/tab/')) {
      if (!authed(req, url, env.TAB_KEY)) return txt('열쇠가 틀립니다', 403);
      return hub.fetch(req);
    }
    if (!authed(req, url, env.EK_KEY)) return txt('열쇠가 틀립니다', 403);
    if (p === '/health') return hub.fetch(new Request('https://x/health'));
    if (p !== '/get') return txt('쓰는 법: /get?url=<주소> (머리 X-Key)', 404);
    const target = url.searchParams.get('url') || '';
    if (!validTarget(target)) return txt('url 이 http(s) 주소가 아닙니다', 400);
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await hub.fetch(new Request('https://x/add', { method: 'POST', body: JSON.stringify({ id, url: target, referer: url.searchParams.get('referer') || '' }) }));
    const end = Date.now() + WAIT_MS;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await hub.fetch(new Request('https://x/take?id=' + id));
      if (r.status === 200) {
        const m = await r.json();
        if (m.error) return txt('중계기가 그 주소를 못 열었습니다: ' + m.error, 502, { 'x-status': String(m.status || '오류') });
        const bin = Uint8Array.from(atob(m.b64), (c) => c.charCodeAt(0));
        return new Response(bin, { status: 200, headers: {
          'content-type': m.type || 'application/octet-stream', 'x-status': String(m.status), 'x-final': m.final || '', ...(m.cut ? { 'x-cut': m.cut } : {}) } });
      }
    }
    await hub.fetch(new Request('https://x/drop?id=' + id));
    const h = await (await hub.fetch(new Request('https://x/health'))).text();
    return txt('중계기 응답 없음(100초). ' + h, 504);
  },
};

export class Hub {
  constructor(state) { this.s = state.storage; }

  async fetch(req) {
    const url = new URL(req.url), p = url.pathname, s = this.s, now = Date.now();
    if (p === '/add') {
      const j = await req.json();
      await s.put('q:' + j.id, { ...j, t: now });
      return txt('ok');
    }
    if (p === '/take') {
      const id = url.searchParams.get('id');
      const m = await s.get('r:' + id);
      if (!m) return txt('', 204);
      let b64 = '';
      for (let i = 0; i < m.n; i++) b64 += await s.get(`c:${id}:${i}`);
      await s.delete(['r:' + id, ...Array.from({ length: m.n }, (_, i) => `c:${id}:${i}`)]);
      return Response.json({ ...m, b64 });
    }
    if (p === '/drop') {
      await s.delete('q:' + url.searchParams.get('id'));
      return txt('ok');
    }
    if (p === '/health') {
      const t = await s.get('seen');
      if (!t) return txt('탭이 아직 한 번도 안 왔습니다');
      const ago = Math.round((now - t) / 1000);
      return txt(`탭 마지막 확인 ${ago}초 전 (${new Date(t + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ')} 한국시각)` + (ago > 120 ? ' — 탭이 멈춘 것 같습니다' : ''));
    }
    if (p === '/tab/next') {
      await s.put('seen', now);
      const q = await s.list({ prefix: 'q:' });
      let pick = null;
      for (const [k, v] of q) {
        if (now - v.t > OLD_MS) { await s.delete(k); continue; }
        if (!pick) pick = v;
      }
      for (const k of (await s.list({ prefix: 'r:' })).keys()) {  // 아무도 안 받아 간 결과 정리
        const m = await s.get(k);
        if (now - m.t > OLD_MS) await s.delete([k, ...Array.from({ length: m.n }, (_, i) => `c:${k.slice(2)}:${i}`)]);
      }
      if (!pick) return txt('', 204);
      await s.delete('q:' + pick.id);
      return Response.json({ id: pick.id, url: pick.url, referer: pick.referer });
    }
    if (p === '/tab/put' && req.method === 'POST') {
      const id = url.searchParams.get('id') || '';
      if (!/^[a-z0-9]{6,20}$/.test(id)) return txt('id?', 400);
      const j = await req.json();
      let b64 = j.b64 || '';
      if (b64.length > MAX_B64) { b64 = b64.slice(0, MAX_B64 - (MAX_B64 % 4)); j.cut = '약 10MB 넘어 잘림'; }
      const n = Math.ceil(b64.length / CHUNK);
      for (let i = 0; i < n; i++) await s.put(`c:${id}:${i}`, b64.slice(i * CHUNK, (i + 1) * CHUNK));
      await s.put('r:' + id, { status: j.status, type: j.type || '', final: j.final || '', error: j.error || '', cut: j.cut || '', n, t: now });
      return txt('ok');
    }
    return txt('?', 404);
  }
}
