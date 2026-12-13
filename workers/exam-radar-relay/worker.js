// 시험감독 레이더: 태블릿끼리 자료를 6자리 번호로 옮기는 중계(2026-12-14)
// POST /      본문(자료) → {"code":"123456"}  10분 보관
// GET  /123456 → 자료 한 번 내주고 바로 지움(두 번 못 받음)
// 자료 = 기기 주소·등록 이름·기록. 학생 이름은 없다. 오래 두지 않는다.
const TTL = 600, MAX = 5 * 1024 * 1024;

export async function handle(req, env) {
  const url = new URL(req.url);
  if (req.method === 'POST' && url.pathname === '/') {
    const body = await req.text();
    if (!body || body.length > MAX || !body.includes('"exam-radar"')) return new Response('bad', { status: 400 });
    for (let i = 0; i < 5; i++) {
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
      if (await env.BOX.get(code) !== null) continue;
      await env.BOX.put(code, body, { expirationTtl: TTL });
      return Response.json({ code });
    }
    return new Response('busy', { status: 503 });
  }
  const m = url.pathname.match(/^\/(\d{6})$/);
  if (req.method === 'GET' && m) {
    const v = await env.BOX.get(m[1]);
    if (v === null) return new Response('none', { status: 404 });
    await env.BOX.delete(m[1]);
    return new Response(v, { headers: { 'content-type': 'application/json; charset=utf-8' } });
  }
  return new Response('no', { status: 404 });
}

export default { fetch: handle };
