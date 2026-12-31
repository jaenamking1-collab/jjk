// 노치 숙소 가격 감시(공유). 노치 여러 대가 같은 목록을 보고, 가격 조회·알림 판단·기록은 여기서 한 번만 한다.
// 주소: /<공유 열쇠>/state · put · del/<id> · pause · check · import · jobs · naver · coupons
// coupons 는 하루 한 번 PC 예약 작업(notch-hotel-coupons)이 웹 검색으로 찾은 업체 쿠폰. 확정가가 아니라 '≈ 예상'에만 쓴다.
// jobs·naver 는 집 태블릿(tools/hotel_relay.py)용: Cloudflare(해외)에선 네이버 가격 주소가 500 이라 태블릿이 국내망으로 받아 올린다.
// 열쇠는 그대로 저장하지 않고 sha256 으로 Durable Object 이름만 정한다.
// 조회 규칙은 notch-cat/src/hotel.rs 를 옮긴 것: 업체별 참고 최저가, 한국 시각 08~23시에만 알림.

const TRIVAGO = 'https://mcp.trivago.com/mcp';
const MRT = 'https://mcp-servers.myrealtrip.com/mcp';
// 네이버 호텔: 공개 API가 아니라 hotels.naver.com 화면이 쓰는 주소(사용자 승인 2026-12-03, 숙소당 1시간에 한 번만)
const NAVER = 'https://hermes-hotel-svc-api.naver.com/graphql';
const NAVER_UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/131'; // 검색 화면용. 가격 주소는 긴 브라우저·휴대폰 이름표에 500 을 낸다(tools/hotel_relay.py)
const OTA = { TBZ: '트립비토즈', IAN: '호텔스닷컴', NAGD: '아고다', NBDC: '부킹닷컴', NGDC: '여기어때', NYNJ: 'NOL(야놀자)', NTTP: '시크릿몰', HPA: '호텔패스',
  CTE: '트립닷컴', NCTE: '트립닷컴', KYK: '호텔스컴바인', BOO: '호텔스컴바인', NBOK: '네이버예약', HNJ: '호텔엔조이', HNT: '하나투어', MDT: '모두투어', PKG: '호텔패키지',
  ACC: '아코르', HLT: '힐튼', HYT: '하얏트', IHG: '인터콘티넨탈', MRO: '메리어트' };
const HOUR = 3600e3, RETRY = 1800e3, TICK = 5 * 60e3;
const PER_TICK = 4;        // 한 번 깰 때 조회할 숙소 수(무료 요청 50개 한도 안)
const MAX = 30, HIST = 24 * 120, ALERTS = 50;

export default {
  async fetch(req, env) {
    // 노치 상태 보고(2026-12-16, notch-cat/src/diag.rs): 클라우드 창이 PC 안을 못 봐서. 쓰기는 PC 이름별 덮어쓰기(최대 20대),
    // 읽기는 비밀값 DIAG_READ 가 있어야 한다(wrangler secret).
    const u0 = new URL(req.url);
    if (u0.pathname === '/diag' && req.method === 'POST') {
      const raw = await req.text();
      if (raw.length > 40000) return new Response('too big', { status: 413 });
      return env.HOME.get(env.HOME.idFromName('diag-box')).fetch(new Request('https://x/x/diagput', { method: 'POST', body: raw }));
    }
    if (u0.pathname.startsWith('/diag/') && req.method === 'GET') {
      if (!env.DIAG_READ || u0.pathname.slice(6) !== env.DIAG_READ) return new Response('노치 숙소 가격', { status: 404 });
      return env.HOME.get(env.HOME.idFromName('diag-box')).fetch(new Request('https://x/x/diagget'));
    }
    const key = new URL(req.url).pathname.split('/')[1] || '';
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(key)) return new Response('노치 숙소 가격', { status: 404 });
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map(b => b.toString(16).padStart(2, '0')).join('');
    return env.HOME.get(env.HOME.idFromName(h)).fetch(req);
  },
};

const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// ── 순수 규칙(시험 대상) ─────────────────────────────
export const DIGITS = { KRW: 0, JPY: 0, VND: 0, CLP: 0, KWD: 3, BHD: 3, JOD: 3, OMR: 3, TND: 3, USD: 2, EUR: 2, GBP: 2, CNY: 2, HKD: 2, TWD: 2, AUD: 2, CAD: 2, CHF: 2, SGD: 2, THB: 2, MYR: 2, NZD: 2, PHP: 2, IDR: 2, INR: 2 };
/** "12,345.67" → 최소 단위 정수. 소수 자리가 통화보다 많거나 숫자가 아니면 null */
export function money(s, cur) {
  const d = DIGITS[cur];
  if (d === undefined) return null;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(s).trim().replace(/,/g, ''));
  if (!m || (m[2] || '').length > d) return null;
  const n = Number(m[1]) * 10 ** d + Number((m[2] || '').padEnd(d, '0') || 0);
  return Number.isSafeInteger(n) ? n : null;
}
/** 한국 시각 [날(에포크 일), 분] — 서버 시간대와 무관 */
export const kst = (t = Date.now()) => { const k = t + 9 * HOUR; return [Math.floor(k / 864e5), Math.floor((k % 864e5) / 60e3)]; };
export const quiet = min => !(min >= 480 && min < 1380);
const day = s => /^\d{4}-\d\d-\d\d$/.test(s || '') ? Math.floor(Date.parse(s + 'T00:00:00Z') / 864e5) : NaN;
const stopMin = s => { const m = /^(\d{4}-\d\d-\d\d) (\d\d):(\d\d)$/.exec(s || ''); return m ? day(m[1]) * 1440 + +m[2] * 60 + +m[3] : NaN; };
export const active = (b, t = Date.now()) => { const [d, m] = kst(t); return b.enabled !== false && day(b.arrival) >= d && stopMin(b.stop || `${b.arrival} 00:00`) > d * 1440 + m; };
const nameKey = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** 이름과 옛 이름 "새 이름(구: 옛 이름)" 을 모두 비교 열쇠로 */
const aliases = name => {
  const out = [nameKey(name)];
  const m = /^(.*?)\(구:([^)]*)\)/.exec(name || '') ;
  if (m) out.push(nameKey(m[1]), nameKey(m[2]));
  else if ((name || '').includes('구:')) out.push(nameKey(name.split('구:')[1].split(')')[0]));
  return [...new Set(out.filter(Boolean))];
};
/** 이름(별칭 포함)이 정확히 하나만 같을 때만 고른다(비슷한 이름은 사용자가 고른다) */
export function unique(names, provider, cs) {
  const keys = new Set(names.flatMap(aliases));
  const hit = new Map();
  for (const c of cs) if (c.provider === provider && aliases(c.name).some(k => keys.has(k))) hit.set(c.id, c);
  return hit.size === 1 ? [...hit.values()][0] : null;
}
const PROVIDERS = { agoda: 'agoda', agodacom: 'agoda', 아고다: 'agoda', tripcom: 'tripcom', 트립닷컴: 'tripcom', hotelscom: 'hotelscom', 호텔스닷컴: 'hotelscom',
  bookingcom: 'bookingcom', 부킹닷컴: 'bookingcom', expedia: 'expedia', expediacom: 'expedia', 익스피디아: 'expedia', myrealtrip: 'myrealtrip', myrealtripcom: 'myrealtrip', 마이리얼트립: 'myrealtrip' };
export const providerKey = n => PROVIDERS[nameKey(n)] || nameKey(n);
/** 아직 호텔이 연결되지 않은 서비스의 후보(사용자가 한 번 고른다) */
export const pending = (b, cands) => cands.filter(c => c.provider === 'trivago' ? !b.trivago_id : c.provider === '마이리얼트립' ? !b.mrt_id : c.provider === '네이버호텔' ? !b.naver_id : false);
export function parseTrivago(v, b) {
  const cs = [], os = [];
  for (const a of v?.accommodations || []) {
    if (!a.accommodation_id) continue;
    cs.push({ provider: 'trivago', id: a.accommodation_id, name: a.accommodation_name || '', detail: a.country_city || '' });
    if (a.accommodation_id !== b.trivago_id || a.arrival !== b.arrival || a.departure !== b.departure) continue;
    for (const d of a.deals || []) {
      if (d.currency !== b.currency) continue; // 다른 통화는 환산하지 않는다
      const total = money(String(d.price_per_stay || '').replace(/[^\d.,]/g, ''), d.currency);
      if (!total) continue;
      os.push({ provider: d.advertiser || '', room: '대표 최저가 · 객실 미확인', detail: (d.price_attributes || []).map(p => p.name).filter(Boolean).join(' · '),
        total, currency: d.currency, url: d.deal_url || '', confirmed: false });
    }
  }
  return [cs, os];
}
export function parseMrt(v, b) {
  if (b.rooms !== 1 || (b.ages || []).length || b.currency !== 'KRW') return [];
  const p = v?.searchParams || {};
  if (v?.success !== true || v?.property?.gid !== b.mrt_id || p.checkIn !== b.arrival || p.checkOut !== b.departure
    || p.adultCount !== b.adults || p.childCount !== 0 || v.noRoomsAvailable === true) return [];
  const out = [];
  for (const r of v.rooms || []) {
    const rp = r.ratePlan || {};
    if (rp.status !== 'ON_SALE') continue;
    const total = money(String(rp.totalPrice ?? ''), 'KRW');
    if (!total) continue;
    const attrs = (r.attributes || []).map(a => a.title).filter(Boolean).sort();
    // 2026-12-12 사용자: 마이리얼트립 화면의 '제로마진가'(1박 세금 전 × 박수)도 보이게. total 은 그 할인이 이미 들어간 세금 포함가.
    const nights = Math.round((Date.parse(b.departure) - Date.parse(b.arrival)) / 864e5);
    const pre = Number(rp.averagePrice) > 0 && nights > 0 ? Math.round(rp.averagePrice) * nights : 0;
    if (rp.priceLabel && pre) attrs.unshift(`${rp.priceLabel} 적용 · 세금 전 ${pre.toLocaleString('en-US')}원`);
    out.push({ provider: '마이리얼트립', room: r.roomName || '', detail: attrs.join(' · '), total, ...(pre ? { pre } : {}), currency: 'KRW', url: v.property?.shareWebLink || '',
      confirmed: String(rp.priceDescription || '').includes('세금포함') && r.isFreeCancellation != null });
  }
  return out;
}
/** 네이버 호텔 검색 화면(SSR)에서 후보 호텔 */
export function parseNaverSearch(html) {
  const out = [];
  for (const m of html.matchAll(/"__typename":"TravelHotelDomesticSearchItem","id":"(\d+)","title":"((?:[^"\\]|\\.)*)"/g))
    if (!out.some(c => c.id === m[1])) out.push({ provider: '네이버호텔', id: m[1], name: JSON.parse(`"${m[2]}"`), detail: '' });
  return out;
}
/** 네이버 호텔 업체별 가격(세금 포함, 객실 단위) */
export function parseNaver(v, b) {
  const r = v?.data?.domesticHotelRates;
  if (!r || b.currency !== 'KRW' || b.rooms !== 1) return [];
  const page = `https://hotels.naver.com/accommodation/search/detail/domestic/${b.naver_id}?checkIn=${b.arrival}&checkOut=${b.departure}&adultCnt=${b.adults}`;
  const out = [];
  for (const x of r.rates || []) {
    const total = money(String(x?.rate?.userRate ?? ''), 'KRW');
    if (!total) continue;
    const f = x.productFeatures || {};
    out.push({ provider: OTA[x.ota?.code] || x.ota?.code || '네이버', room: (x.roomName || '').trim(), total, currency: 'KRW', url: page, confirmed: true,
      detail: ['네이버 호텔', f.isFreeCancel ? '무료 취소' : '취소 조건 확인', f.freeBreakfast ? '조식 포함' : ''].filter(Boolean).join(' · ') });
  }
  return out;
}
/** 네이버 화면 맨 위 '트립어드바이저 광고' 칸(singleHotelCpcRates). 여기 가격이 일반 목록보다 쌀 때가 있다
 *  (2026-12-14: 더글라스 아고다 1,856,594 — 광고 경유 쿠폰 AGODASPONSORED 적용가, 결제 화면에서 같은 값 확인). 누르면 그 광고 주소로 간다. */
export function parseCpc(v, b) {
  const r = v?.data?.singleHotelCpcRates;
  if (!r || b.currency !== 'KRW' || b.rooms !== 1) return [];
  const page = `https://hotels.naver.com/accommodation/search/detail/domestic/${b.naver_id}?checkIn=${b.arrival}&checkOut=${b.departure}&adultCnt=${b.adults}`;
  const out = [];
  for (const x of r.cpcRates || []) {
    const total = money(String(x?.rate ?? ''), 'KRW');
    if (!total) continue;
    const url = /^https:\/\/\S+$/.test(x.bookUrl || '') ? x.bookUrl : page;
    out.push({ provider: OTA[x.ota?.code] || x.ota?.code || '네이버', room: '', total, currency: 'KRW', url, confirmed: true, detail: '네이버 호텔 · 트립어드바이저 광고 경유' });
  }
  return out;
}
/** 업체마다 가장 싼 것 하나, 싼 순서 */
export function prices(offers, cur) {
  const best = new Map();
  for (const o of offers) {
    if (o.currency !== cur || !(o.total > 0)) continue;
    const k = providerKey(o.provider), old = best.get(k);
    if (!old || o.total < old.total) best.set(k, o);
  }
  return [...best.values()].sort((a, b) => a.total - b.total);
}
export const COUPON = 0.08; // 찾은 쿠폰이 없는 업체에 쓰는 가정
// ── 쿠폰(웹에서 찾은 것. 조건이 다 맞는지는 모른다 → 예상가로만) ──
/** 올라온 쿠폰 하나가 쓸 만한지: 업체, 율(0~50%) 또는 정액 중 하나, 기한 YYYY-MM-DD, 출처 https */
export function validCoupon(c) {
  if (!c || typeof c.provider !== 'string' || !c.provider.trim() || c.provider.length > 30) return false;
  const rate = c.rate ?? 0, off = c.off ?? 0;
  if (!(typeof rate === 'number' && rate >= 0 && rate <= 0.5) || !(Number.isInteger(off) && off >= 0 && off <= 1e6) || (rate > 0) === (off > 0)) return false;
  for (const k of ['cap', 'min']) if (c[k] != null && !(Number.isInteger(c[k]) && c[k] >= 0)) return false;
  return !isNaN(day(c.until)) && /^https:\/\/\S{4,400}$/.test(c.url || '') && typeof c.name === 'string' && c.name.length <= 60;
}
/** 기한(한국 날짜, 그날까지) 안 쿠폰만 */
export const liveCoupons = (cs, t = Date.now()) => (cs || []).filter(c => day(c.until) >= kst(t)[0]);
/** 이 판매가에 쓸 수 있는 쿠폰 중 가장 싼 값 {price, coupon} 또는 null(원화만) */
export function couponPrice(o, cs, t = Date.now()) {
  if (o.currency !== 'KRW') return null;
  let best = null;
  for (const c of liveCoupons(cs, t)) {
    if (providerKey(c.provider) !== providerKey(o.provider) || o.total < (c.min || 0)) continue;
    const cut = Math.min(c.rate ? Math.round(o.total * c.rate) : c.off, c.cap || Infinity);
    if (!best || o.total - cut < best.price) best = { price: o.total - cut, coupon: c };
  }
  return best;
}
const couponLabel = c => c.rate ? `${Math.round(c.rate * 1000) / 10}%` : amount(c.off, 'KRW');
export const lower = (b, o) => o.currency === b.currency && o.total > 0 && (b.alerted ?? b.paid) - o.total >= b.min_drop;
export function amount(n, cur) {
  const d = DIGITS[cur] ?? 2, f = 10 ** d;
  const main = Math.floor(n / f).toLocaleString('en-US');
  return `${main}${d ? '.' + String(n % f).padStart(d, '0') : ''} ${cur}`;
}
/** 알림 글. 같은 객실 확정가가 아니므로 '하락'이라 하지 않는다 */
export function note(b, o) {
  return { app: '숙소 가격 · 참고 최저가', title: `${b.name} · 참고 최저가 ${amount(o.total, o.currency)}`,
    body: `기준보다 ${amount((b.alerted ?? b.paid) - o.total, b.currency)} 낮음 · ${o.provider} · 객실·취소·세금 조건 확인 필요` };
}
/** 한 번 조회한 결과를 예약에 반영한다. 돌려주는 것: [새 예약, 알림 또는 null] */
export function apply(b, offers, t = Date.now(), coupons = []) {
  const n = { ...b };
  const ranked = prices(offers, b.currency);
  if (!ranked.length) return [n, null];
  n.last_price = ranked[0].total;
  if (!b.paid) { n.paid = ranked[0].total; n.paid_auto = true; n.paid_by = ranked[0].provider; return [n, null]; } // 첫 값은 기준만 잡고 어느 업체 값인지 남긴다
  if (quiet(kst(t)[1])) return [n, null]; // 밤에는 알린 것으로 적지 않는다 → 아침에 다시 판단
  const o = ranked.find(o => lower(b, o));
  const low = ranked[0], prevSeen = b.seen_low;
  n.seen_low = low.total; // 낮에 본 최저가(밤 값은 적지 않는다 → 밤사이 내린 것도 아침에 '급락'으로 잡힌다)
  if (o) {
    n.alerted = o.total; n.coupon_zone = true; n.told_low = low.total;
    return [n, { ...note(b, o), t, bid: b.id, total: o.total, provider: o.provider }];
  }
  // 2026-12-04 사용자: 쿠폰(보통 7~8%)은 매번 달라 못 찾는다 → 표시가에서 COUPON 을 빼면 기준 아래인 구간에 처음 들어오면 알린다.
  //                    숙소값은 갑자기 내릴 수 있다 → 마지막으로 알린 값보다 5% 넘게 내리면 알린다. 텔레그램(jjk Code.gs _hotelJudge)과 같은 기준.
  // 2026-12-31: 직전 값과 비교하면 잠깐 올랐다 돌아온 같은 값을 또 '내림'으로 알린다 → 알린 적이 없을 때만 직전(낮) 최저가와 비교.
  // 2026-12-10: 웹에서 찾은 업체 쿠폰이 있으면 그 값, 없는 업체는 COUPON 가정
  const base = b.alerted ?? b.paid;
  const g = ranked.map(o => { const c = couponPrice(o, coupons, t);
    return c ? { o, price: c.price, label: `${o.provider} 쿠폰 ${couponLabel(c.coupon)}` } : { o, price: Math.round(o.total * (1 - COUPON)), label: `쿠폰 ${COUPON * 100}%` }; })
    .sort((x, y) => x.price - y.price)[0];
  const zone = g.price <= base;
  n.coupon_zone = zone;
  const ref = b.told_low ?? prevSeen, drop = ref && low.total <= ref * 0.95;
  const again = b.zone_price != null && g.price >= b.zone_price && t - b.zone_at < 24 * HOUR; // 하루 안에 이미 알린 쿠폰가로 되돌아온 것
  const enter = zone && !b.coupon_zone && !again;
  if (!enter && !drop) return [n, null];
  n.told_low = low.total;
  if (zone) { n.zone_price = g.price; n.zone_at = t; }
  const why = enter ? `${g.label}면 기준 아래 가능` : `${b.told_low ? '지난 알림' : '직전'}보다 ${Math.round((1 - low.total / ref) * 100)}% 내림`;
  return [n, { app: '숙소 가격 · 참고 최저가', title: `${b.name} · ${why}`,
    body: `${amount(g.o.total, g.o.currency)} · ${g.o.provider} · ${g.label} 적용 시 약 ${amount(g.price, g.o.currency)} · 기준 ${amount(base, b.currency)}`,
    t, bid: b.id, total: low.total, provider: low.provider }];
}

// ── MCP 호출 ─────────────────────────────────────
function rpcParse(raw, id) {
  const pick = s => { try { const v = JSON.parse(s); return v.id === id ? v : null; } catch { return null; } };
  let v = raw.trimStart().startsWith('{') ? pick(raw) : null;
  if (!v) for (const ev of raw.replace(/\r\n/g, '\n').split('\n\n')) {
    const data = ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
    if ((v = pick(data))) break;
  }
  if (!v) throw new Error('가격 응답 형식을 읽지 못했습니다');
  if (v.error) throw new Error('가격 서비스가 요청을 처리하지 못했습니다');
  return v.result || {};
}
/** 도구 결과에서 데이터만 꺼낸다 */
export function payload(r) {
  if (r.isError) throw new Error('가격 서비스가 조회 오류를 반환했습니다');
  if (r.structuredContent && typeof r.structuredContent === 'object') return r.structuredContent;
  for (const c of r.content || []) if (c.type === 'text') try { return JSON.parse(c.text); } catch {}
  throw new Error('가격 서비스가 읽을 수 있는 데이터를 반환하지 않았습니다');
}
export { rpcParse };
async function mcp(url) {
  let sid = null, next = 0;
  const send = async (method, params, note) => {
    const body = { jsonrpc: '2.0', method }; if (!note) body.id = ++next; if (params) body.params = params;
    const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26', 'user-agent': 'notch-cat' };
    if (sid) h['mcp-session-id'] = sid;
    const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(40e3) });
    if (r.status === 429) throw new Error('조회가 많아 서비스가 잠시 제한했습니다');
    if (r.status === 403) throw new Error('서비스가 접속을 거절했습니다');
    if (r.status < 200 || r.status > 299) throw new Error(`가격 서비스가 정상 응답하지 않았습니다 (${r.status})`);
    sid = r.headers.get('mcp-session-id') || sid;
    if (note) return null;
    const raw = await r.text();
    if (raw.length > 12 << 20) throw new Error('가격 응답이 너무 큽니다');
    return rpcParse(raw, body.id);
  };
  await send('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'notch-cat', version: '0.1.0' } });
  await send('notifications/initialized', null, true);
  return async (name, args) => payload(await send('tools/call', { name, arguments: args }));
}
export const mrtMatches = (v, b) => { const p = v?.searchParams || {};
  return v?.success === true && v?.property?.gid === b.mrt_id && p.checkIn === b.arrival && p.checkOut === b.departure && p.adultCount === b.adults && p.childCount === (b.ages || []).length; };
/** trivago 결과를 담는다. 호텔이 아직 안 정해졌으면 이름(별칭 포함)이 하나만 맞을 때 정한다 */
function addTrivago(r, n, v, names) {
  const [cs] = parseTrivago(v, n);
  if (!n.trivago_id) { const c = unique(names, 'trivago', cs); if (c) { n.trivago_id = c.id; n.trivago_query = c.name; } }
  else { const c = cs.find(c => c.id === n.trivago_id); if (c) n.trivago_query = c.name; }
  for (const o of parseTrivago(v, n)[1]) if (!r.offers.some(x => x.provider === o.provider && x.total === o.total)) r.offers.push(o); // 같은 결과를 두 번 담지 않는다
  for (const c of cs) if (!r.candidates.some(o => o.provider === c.provider && o.id === c.id)) r.candidates.push(c);
}
const NAVER_Q = `query domesticHotelRates($adultCnt:Int!,$checkIn:String!,$checkOut:String!,$id:String!,$includeTax:Boolean!,$impArea:SingleImpArea!,$childrenAges:[Int]){
 domesticHotelRates(adultCnt:$adultCnt,checkIn:$checkIn,checkOut:$checkOut,id:$id,includeTax:$includeTax,childrenAges:$childrenAges,impArea:$impArea){
  totalCount rates{ roomName ota{code} productFeatures{isFreeCancel freeBreakfast} rate{userRate} } } }`;
const CPC_Q = `query singleHotelCpcRates($id:String!,$checkIn:String!,$checkOut:String!,$adultCnt:Int!,$childrenAges:[Int],$includeTax:Boolean!){
 singleHotelCpcRates(id:$id,checkIn:$checkIn,checkOut:$checkOut,adultCnt:$adultCnt,childrenAges:$childrenAges,includeTax:$includeTax){
  cpcRates{ bookUrl rate ota{code} } } }`;
export const cpcVars = b => ({ id: b.naver_id, checkIn: b.arrival, checkOut: b.departure, adultCnt: b.adults, childrenAges: b.ages || [], includeTax: true });
/** 태블릿에 맡길 네이버 가격 질의(이 값이 그대로 돌아와야 결과를 받는다) */
export const naverVars = b => ({ adultCnt: b.adults, checkIn: b.arrival, checkOut: b.departure, id: b.naver_id, includeTax: true, impArea: 'renewalSingle', childrenAges: b.ages || [] });
const RELAY_FRESH = 3 * HOUR;
/** 네이버 가격(집 태블릿 중계)이 3시간 넘게 안 들어오면 한 번 알리고, 다시 들어오면 한 번 알린다. → [알린 상태, 알림 또는 null]
 *  태블릿은 07~23시에만 돌므로 10시 전엔 끊김으로 보지 않는다(2026-12-10: 밤새 실패 2 를 아무도 못 봤다) */
export function relayAlert(last, warned, t = Date.now()) {
  const stale = last == null || t - last > RELAY_FRESH;
  if (stale && !warned && kst(t)[1] >= 600)
    return [true, { app: '숙소 가격 · 중계', title: '네이버 호텔 가격이 3시간째 안 들어옵니다', body: '집 태블릿 중계를 확인해 주세요. 그동안은 다른 업체 가격만 비교합니다.', t }];
  if (!stale && warned) return [false, { app: '숙소 가격 · 중계', title: '네이버 호텔 가격이 다시 들어옵니다', body: '', t }];
  return [warned, null];
}
/** 네이버 호텔: 호텔 번호가 없으면 이름으로 찾고(하나만 맞을 때), 가격은 태블릿이 올린 것 중 조건이 같고 3시간 안 것만 */
async function naver(r, n, names, query, relay, cpc) {
  if (n.currency !== 'KRW' || n.rooms !== 1) return;
  const h = { 'user-agent': NAVER_UA, cookie: 'sessionId=' + crypto.randomUUID(), origin: 'https://hotels.naver.com', referer: 'https://hotels.naver.com/' };
  if (!n.naver_id) {
    const res = await fetch(`https://hotels.naver.com/accommodation/search/${encodeURIComponent(query)}/domestic`, { headers: h, signal: AbortSignal.timeout(20e3) });
    if (!res.ok) throw new Error('검색 ' + res.status);
    const cs = parseNaverSearch(await res.text()).slice(0, 8);
    n.naver_id = unique(names, '네이버호텔', cs)?.id || '';
    for (const c of cs) if (!r.candidates.some(o => o.provider === c.provider && o.id === c.id)) r.candidates.push(c);
    if (!n.naver_id) return;
  }
  // 직접 부르면 Cloudflare 에서는 500(이름표를 바꿔도 같음, 2026-12-03) → 태블릿이 올린 것만 쓴다
  if (relay && Date.now() - relay.t < RELAY_FRESH && JSON.stringify(relay.vars) === JSON.stringify(naverVars(n))) r.offers.push(...parseNaver(relay.data, n));
  if (cpc && Date.now() - cpc.t < RELAY_FRESH && JSON.stringify(cpc.vars) === JSON.stringify(cpcVars(n))) r.offers.push(...parseCpc(cpc.data, n));
}
// 순서(Codex c46b59d 와 같다): trivago 이름 검색 → 마이리얼트립(호텔 이름·위치 확인) → 그 이름으로 trivago 다시 맞추기 → 3곳 미만이면 위치 주변 검색
async function check(b, relay = null, cpc = null) {
  const r = { candidates: [], offers: [], errors: [] };
  const n = { ...b };
  const names = [b.name, ...(b.trivago_query ? [b.trivago_query] : [])];
  const query = b.trivago_query || b.name;
  const common = { arrival: b.arrival, departure: b.departure, adults: b.adults, children: (b.ages || []).length, children_ages: (b.ages || []).join('-'), rooms: b.rooms, country: 'KR', currency: b.currency, language: 'KO_KR' };
  let tv = null, first = null, identity = null;
  try {
    tv = await mcp(TRIVAGO);
    first = await tv('trivago-accommodation-search', { ...common, query });
    addTrivago(r, n, first, names);
  } catch (e) { r.errors.push('트리바고: ' + e.message); }
  try {
    const call = await mcp(MRT);
    if (!n.mrt_id) {
      const v = await call('searchStays', { keyword: query, checkIn: b.arrival, checkOut: b.departure, adultCount: b.adults, childCount: (b.ages || []).length, isDomestic: !!b.domestic, size: 5 });
      const cs = (v?.stays || []).filter(s => Number.isSafeInteger(s.gid)).map(s => ({ provider: '마이리얼트립', id: String(s.gid), name: s.name || '', detail: s.description || '' }));
      n.mrt_id = Number(unique(names, '마이리얼트립', cs)?.id) || 0;
      for (const c of cs) if (!r.candidates.some(o => o.provider === c.provider && o.id === c.id)) r.candidates.push(c);
    }
    if (n.mrt_id) {
      const v = await call('getStayDetail', { gid: n.mrt_id, checkIn: b.arrival, checkOut: b.departure, adultCount: b.adults, childCount: (b.ages || []).length });
      if (mrtMatches(v, n)) {
        if (v.property?.name) names.push(v.property.name);
        r.offers.push(...parseMrt(v, n)); identity = v;
      }
    }
  } catch (e) { r.errors.push('마이리얼트립: ' + e.message); }
  if (first) addTrivago(r, n, first, names);
  try { await naver(r, n, names, query, relay, cpc); } catch (e) { r.errors.push('네이버 호텔: ' + e.message); }
  if (first && tv && identity && prices(r.offers, b.currency).filter(o => providerKey(o.provider) !== 'myrealtrip').length < 3) {
    const lat = identity.location?.latitude, lon = identity.location?.longitude;
    try {
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
        addTrivago(r, n, await tv('trivago-accommodation-radius-search', { ...common, latitude: lat, longitude: lon }), names);
      else if (lat == null && nameKey(names.at(-1)) !== nameKey(query))
        addTrivago(r, n, await tv('trivago-accommodation-search', { ...common, query: names.at(-1) }), names);
    } catch (e) { r.errors.push('트리바고 보조 검색: ' + e.message); }
  }
  r.offers.sort((a, b) => a.total - b.total);
  const ranked = prices(r.offers, b.currency), wait = pending(n, r.candidates);
  r.message = r.errors.length ? r.errors.join(' / ')
    : wait.length ? `현재 ${ranked.length}곳 · 미연결 가격 서비스의 호텔을 선택해 주세요`
    : !ranked.length ? '현재 조회 가능한 가격이 없습니다' : `현재 ${ranked.length}곳 비교 · 1시간마다 갱신 · 알림 08:00~23:00`;
  return [n, r];
}
async function usdKrw() {
  try {
    const v = await (await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(15e3) })).json();
    return typeof v?.rates?.KRW === 'number' ? v.rates.KRW : null;
  } catch { return null; }
}

// ── 저장소 ────────────────────────────────────────
export class Home {
  constructor(ctx) { this.ctx = ctx; this.st = ctx.storage; }
  async get(k, d) { return (await this.st.get(k)) ?? d; }

  async fetch(req) {
    const parts = new URL(req.url).pathname.split('/').slice(2);
    const op = parts[0] || 'state';
    if (req.method === 'GET' && op === 'state') return json(await this.state());
    if (req.method === 'GET' && op === 'diagget') return json(Object.fromEntries(await this.st.list({ prefix: 'diag:' })));
    if (req.method === 'POST' && op === 'diagput') {
      let d; try { d = JSON.parse(await req.text()); } catch { return json({ error: '형식 오류' }, 400); }
      const pc = String(d.pc || '').replace(/[^A-Za-z0-9가-힣_-]/g, '').slice(0, 40) || '?';
      const have = await this.st.list({ prefix: 'diag:' });
      if (!have.has('diag:' + pc) && have.size >= 20) return json({ error: '가득 참' }, 429);
      await this.st.put('diag:' + pc, { t: Date.now(), ...d, pc });
      return json({ ok: true });
    }
    if (req.method === 'GET' && op === 'jobs') {
      const now = Date.now();
      await this.st.put('relay_at', now); // 태블릿이 다녀간 시각(중계가 살아 있는지 밖에서 보려고)
      return json((await this.get('bookings', [])).filter(b => b.naver_id && b.currency === 'KRW' && b.rooms === 1 && active(b, now))
        .flatMap(b => [{ id: b.id, url: NAVER, body: { operationName: 'domesticHotelRates', query: NAVER_Q, variables: naverVars(b) } },
          { id: b.id, url: NAVER, body: { operationName: 'singleHotelCpcRates', query: CPC_Q, variables: cpcVars(b) } }]));
    }
    if (req.method !== 'POST') return json({ error: '없는 길' }, 404);
    let body = {};
    try { const raw = await req.text(); if (raw.length > 200000) throw 0; body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: '형식 오류' }, 400); }
    const bs = await this.get('bookings', []);
    const reports = await this.get('reports', {});
    if (op === 'put') {
      if (!valid(body)) return json({ error: '등록 정보를 확인해 주세요' }, 400);
      const i = bs.findIndex(b => b.id === body.id);
      if (i < 0 && bs.length >= MAX) return json({ error: `숙소는 ${MAX}개까지 등록할 수 있습니다` }, 400);
      if (i < 0) bs.push(body); else bs[i] = body;
      delete reports[body.id];
      await this.st.put({ bookings: bs, reports, ['due:' + body.id]: 0 });
      await this.wake();
    } else if (op === 'del') {
      const id = Number(parts[1]);
      delete reports[id];
      await this.st.put({ bookings: bs.filter(b => b.id !== id), reports });
      await this.st.delete(['hist:' + id, 'due:' + id, 'naver:' + id, 'cpc:' + id]);
    } else if (op === 'pause') {
      await this.st.put('paused', !!body.paused);
      if (!body.paused) await this.wake();
    } else if (op === 'check') {
      const due = {};
      for (const b of bs) due['due:' + b.id] = 0;
      if (bs.length) await this.st.put(due);
      await this.wake();
    } else if (op === 'naver') {
      // 태블릿이 받아 온 네이버 가격. 지금 숙소 조건과 같은 질의의 답만 받고, 바로 다시 판단한다.
      const b = bs.find(b => b.id === body.id);
      if (b && b.naver_id && body.data?.data?.singleHotelCpcRates && JSON.stringify(body.vars) === JSON.stringify(cpcVars(b))) {
        await this.st.put('cpc:' + b.id, { t: Date.now(), vars: body.vars, data: body.data }); // 광고 칸은 따로 받아 두고 다음 조회 때 합친다
        return json({ ok: true });
      }
      if (!b || !b.naver_id || JSON.stringify(body.vars) !== JSON.stringify(naverVars(b)) || !body.data?.data?.domesticHotelRates) return json({ error: '맞지 않는 결과' }, 409);
      await this.st.put({ ['naver:' + b.id]: { t: Date.now(), vars: body.vars, data: body.data }, ['due:' + b.id]: 0 });
      await this.wake();
      return json({ ok: true });
    } else if (op === 'coupons') {
      // 하루 한 번 통째로 바꾼다(국내 숙소에 쓸 수 있는 것만 올라온다). 형식이 틀리거나 기한 지난 것은 버린다.
      const list = (Array.isArray(body.coupons) ? body.coupons : []).filter(validCoupon).slice(0, 40)
        .map(({ provider, name, rate, off, cap, min, until, url }) => ({ provider: provider.trim(), name, rate: rate || 0, off: off || 0, cap: cap || 0, min: min || 0, until, url }));
      await this.st.put({ coupons: liveCoupons(list), coupons_at: Date.now() });
    } else if (op === 'import') {
      // 처음 한 번: PC에 남아 있던 목록을 올린다. 이미 목록이 있으면 받지 않는다(덮어쓰기 방지).
      if (bs.length) return json({ error: '이미 공유 목록이 있습니다' }, 409);
      const list = (body.bookings || []).filter(valid).slice(0, MAX);
      const due = {};
      for (const b of list) due['due:' + b.id] = 0;
      await this.st.put({ bookings: list, ...due });
      await this.wake();
    } else return json({ error: '없는 길' }, 404);
    return json(await this.state());
  }

  async state() {
    const bs = await this.get('bookings', []);
    const hist = {};
    for (const b of bs) hist[b.id] = (await this.get('hist:' + b.id, [])).slice(-200);
    return { bookings: bs, reports: await this.get('reports', {}), hist, alerts: await this.get('alerts', []), paused: await this.get('paused', false), relay_at: await this.get('relay_at', null), coupons: liveCoupons(await this.get('coupons', [])), coupons_at: await this.get('coupons_at', null), now: Date.now() };
  }

  async wake() {
    const a = await this.st.getAlarm();
    if (!a || a > Date.now() + 2000) await this.st.setAlarm(Date.now() + 1000);
  }

  async alarm() {
    try { await this.tick(); } finally {
      if ((await this.get('bookings', [])).length) await this.st.setAlarm(Date.now() + TICK);
    }
  }

  async tick() {
    if (await this.get('paused', false)) return;
    const now = Date.now();
    const bs = await this.get('bookings', []);
    const nvs = bs.filter(b => b.naver_id && b.currency === 'KRW' && b.rooms === 1 && active(b, now));
    if (nvs.length) {
      let last = null;
      for (const b of nvs) { const v = await this.get('naver:' + b.id, null); if (v && (last == null || v.t > last)) last = v.t; }
      const [warned, al] = relayAlert(last, await this.get('relay_warned', false), now);
      if (al) await this.st.put({ alerts: [...(await this.get('alerts', [])), { ...al, id: crypto.randomUUID() }].slice(-ALERTS), relay_warned: warned });
    }
    const due = [];
    for (const b of bs) if (active(b, now) && (await this.get('due:' + b.id, 0)) <= now) due.push(b);
    if (!due.length) return;
    const fx = await usdKrw();
    for (const snap of due.slice(0, PER_TICK)) {
      const [found, rep] = await check(snap, await this.get('naver:' + snap.id, null), await this.get('cpc:' + snap.id, null));
      const t = Date.now();
      // 조회 중 고쳐졌거나 지워졌으면 이 결과는 버린다
      const cur = await this.get('bookings', []);
      const i = cur.findIndex(b => b.id === snap.id);
      if (i < 0 || JSON.stringify(cur[i]) !== JSON.stringify(snap) || await this.get('paused', false)) continue;
      const [next, alert] = apply(found, rep.offers, t, await this.get('coupons', []));
      cur[i] = next;
      const reports = await this.get('reports', {});
      const ranked = prices(rep.offers, snap.currency);
      reports[snap.id] = { ...rep, checked: t, previous: snap.last_price ?? null };
      const put = { bookings: cur, reports, ['due:' + snap.id]: t + (rep.errors.length ? RETRY : HOUR) };
      if (ranked.length) {
        const h = await this.get('hist:' + snap.id, []);
        const conf = ranked.find(o => o.confirmed);
        h.push({ t, low: ranked[0].total, by: ranked[0].provider, conf: conf ? conf.total : null, fx, partial: rep.errors.length > 0 });
        put['hist:' + snap.id] = h.slice(-HIST);
      }
      if (alert) {
        const al = await this.get('alerts', []);
        al.push({ ...alert, id: crypto.randomUUID() });
        put.alerts = al.slice(-ALERTS);
        put.alertlog = [...(await this.get('alertlog', [])), { t, bid: snap.id, total: alert.total, base: snap.alerted ?? snap.paid, provider: alert.provider, fx }].slice(-2000);
      }
      await this.st.put(put);
    }
  }
}
function valid(b) {
  const ok = b && Number.isSafeInteger(b.id) && b.id > 0 && typeof b.name === 'string' && b.name.trim() && b.name.length <= 500
    && day(b.arrival) < day(b.departure) && day(b.departure) - day(b.arrival) <= 90
    && Number.isInteger(b.adults) && b.adults >= 1 && b.adults <= 32 && Number.isInteger(b.rooms) && b.rooms >= 1 && b.rooms <= 6 && b.rooms <= b.adults
    && Array.isArray(b.ages) && b.ages.length <= 32 && b.ages.every(a => Number.isInteger(a) && a >= 0 && a <= 17)
    && DIGITS[b.currency] !== undefined && Number.isSafeInteger(b.paid) && b.paid >= 0 && Number.isSafeInteger(b.min_drop) && b.min_drop > 0
    && (!b.original || /^https:\/\/[^/@\s]+/.test(b.original));
  return !!ok && JSON.stringify(b).length < 20000;
}
export { valid };

export { check }; // 시험·진단용(node 로 같은 조건을 다시 조회해 볼 때)
