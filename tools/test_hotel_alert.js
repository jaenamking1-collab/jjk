// 숙소 텔레그램 알림 판단 시험. 실행: node tools/test_hotel_alert.js [Code.gs 경로]
// 2026-12-31: 잠깐 올랐다 돌아온 같은 값을 '7% 내렸습니다'로 또 보냈다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const from = src.indexOf('const _won ='), to = src.indexOf('function _hotelAlertTest');
assert.ok(from > 0 && to > from, '숙소 알림 코드를 못 찾음');
const T0 = Date.UTC(2026, 11, 30, 1, 0), H = 3600e3;
/** 실제 hotelAlertTick 을 시간·가격 순서대로 돌리고 보낸 글을 돌려준다 */
function play(steps, paid = 1300000, props = { HOTEL_KEY: 'k' }) {
  const sent = [];
  for (const [h, low, arrival] of steps) {
    const now = T0 + h * H;
    class D extends Date { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } }
    const st = { bookings: [{ id: 1, name: '시험', enabled: true, arrival: arrival || '2027-03-10', departure: '2027-03-12', adults: 2, rooms: 1, paid, currency: 'KRW' }],
      reports: { 1: { offers: [{ provider: '아고다', total: low, currency: 'KRW' }] } } };
    new Function('PropertiesService', 'Utilities', 'UrlFetchApp', '_sendTelegram', '_logSent', 'HOTEL_W', 'HOTEL_COUPON', 'Date', src.slice(from, to) + '\nreturn hotelAlertTick();')(
      { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
      { formatDate: (d, z, f) => { const s = new Date(+d + 9 * H).toISOString(); return f === 'H' ? String(+s.slice(11, 13)) : s.slice(0, 10); } },
      { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(st) }) },
      t => { sent.push([h, t.split('\n')[1]]); return true; }, () => {}, '', 0.08, D);
  }
  return sent;
}
// ① 그날 있던 일: 내려서 한 번 알림 → 잠깐 오름 → 같은 값으로 복귀(조용)
let s = play([[8, 2000000], [9, 1900000], [10, 2043000], [23, 1900000]]);
assert.deepStrictEqual(s, [[9, '직전 확인보다 5% 내렸습니다.']]);
// ② 고치기 전 저장값(nat·cond 없음)에서 이어져도 조용하다
assert.deepStrictEqual(play([[10, 1900000]], 1300000, { HOTEL_KEY: 'k', hotelLast_1: '{"low":2043000,"lvl":0,"nlow":1900000}' }), []);
// ③ 알린 값보다 정말 5% 넘게 내리면 알린다(조금씩 내려도)
s = play([[1, 2000000], [2, 1900000], [3, 1850000], [4, 1800000]]);
assert.deepStrictEqual(s.map(x => x[0]), [2, 4]); assert.strictEqual(s[1][1], '지난번 알린 1,900,000원보다 5% 내렸습니다.');
// ④ 예약가 아래: 처음 한 번, 하루 안에 들락날락하면 조용, 하루 지나 다시 오면 알림
s = play([[1, 1400000], [2, 1290000], [3, 1500000], [4, 1290000], [5, 1500000], [33, 1290000]]);
assert.deepStrictEqual(s.map(x => x[0]), [1, 2, 33]); assert.match(s[2][1], /예약가보다 싸졌습니다/);
// ⑤ 날짜를 바꾸면 전에 알린 값과 비교하지 않는다
s = play([[1, 2000000], [2, 1900000], [3, 3000000, '2027-03-09'], [4, 2800000, '2027-03-09']]);
assert.deepStrictEqual(s.map(x => x[0]), [2, 4]);
// ⑥ 원본 대조: 같으면 조용, 한 번 어긋나면 다음 시간에 다시 보고, 두 번째에 한 번만 알린다. 같아지면 다시 알릴 수 있다
const a = src.indexOf('function _hotelSrcTick'), body = src.slice(a, src.indexOf('\n}\n', a) + 3);
const pp = { HOTEL_KEY: 'k' }, memo = [];
const tick = (h, bad) => { const now = T0 + h * H;
  class D extends Date { constructor(...x) { x.length ? super(...x) : super(now); } static now() { return now; } }
  return new Function('PropertiesService', 'Utilities', '_hotelSrcCheck', 'sendKakaoMemo', 'Date', body + 'return _hotelSrcTick();')(
    { getScriptProperties: () => ({ getProperty: k => pp[k] ?? null, setProperty: (k, v) => { pp[k] = v; } }) },
    { formatDate: (d, z, f) => { const s = new Date(+d + 9 * H).toISOString(); return f === 'H' ? String(+s.slice(11, 13)) : s.slice(0, 10); } },
    () => bad, () => memo.push(h), D); };
tick(0, ['x']); assert.strictEqual(tick(0.5, ['x']), '쉼'); assert.deepStrictEqual(memo, []);
tick(1, ['x']); tick(2, ['x']); assert.deepStrictEqual(memo, [1]);          // 첫날: 두 번째에 한 번
tick(24, ['x']); tick(25, ['x']); assert.deepStrictEqual(memo, [1]);         // 이튿날에도 어긋나면 또 보내지 않는다
assert.strictEqual(tick(48, []), '같음'); assert.strictEqual(tick(50, ['x']), '쉼');
tick(72, ['x']); tick(73, ['x']); assert.deepStrictEqual(memo, [1, 73]);
console.log('숙소 알림 판단 시험 통과');
