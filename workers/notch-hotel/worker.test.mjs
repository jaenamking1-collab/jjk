// node --test worker.test.mjs — 가격 규칙 시험(네트워크 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { money, kst, quiet, unique, providerKey, pending, mrtMatches, parseTrivago, parseMrt, prices, apply, note, valid, rpcParse, payload, active, parseNaver, parseCpc, parseNaverSearch, relayAlert, validCoupon, liveCoupons, couponPrice } from './worker.js';

test('네이버 중계가 3시간 끊기면 한 번 알리고, 돌아오면 한 번 알린다(10시 전엔 안 봄)', () => {
  const H = 3600e3, at = (h) => Date.UTC(2026, 11, 10, h - 9, 30); // 한국 h:30
  assert.equal(relayAlert(at(11) - 2 * H, false, at(11))[1], null);                     // 2시간 전 값 → 괜찮다
  const [w, a] = relayAlert(at(11) - 4 * H, false, at(11));
  assert.equal(w, true); assert.match(a.title, /안 들어옵니다/); assert.equal(a.t, at(11));
  assert.deepEqual(relayAlert(at(12) - 5 * H, true, at(12)), [true, null]);           // 이미 알렸다
  assert.deepEqual(relayAlert(at(8) - 9 * H, false, at(8)), [false, null]);            // 아침 8시: 밤새 비는 게 정상
  assert.equal(relayAlert(null, false, at(10))[0], true);                              // 한 번도 안 왔다
  const [w2, b] = relayAlert(at(13) - 60e3, true, at(13));
  assert.equal(w2, false); assert.match(b.title, /다시/);
});
const tv = JSON.parse(fs.readFileSync(new URL('../../notch-cat/tests/fixtures/trivago.json', import.meta.url)));
const mrt = JSON.parse(fs.readFileSync(new URL('../../notch-cat/tests/fixtures/myrealtrip.json', import.meta.url)));
const B = () => ({ id: 1, name: '롯데호텔 서울', arrival: '2027-01-20', departure: '2027-01-22', adults: 2, ages: [], rooms: 1, paid: 900000, currency: 'KRW', min_drop: 1000, trivago_id: '100-155465', mrt_id: 2680934, enabled: true });
const at = (h, m) => Date.UTC(2027, 0, 10, h - 9, m); // 한국 시각 h:m

test('금액·시각', () => {
  assert.equal(money('12,345.67', 'USD'), 1234567); assert.equal(money('1.1', 'KRW'), null); assert.equal(money('-1', 'USD'), null);
  assert.deepEqual([7*60+59, 480, 22*60+59, 1380].map(quiet), [true, false, false, true]);
  assert.equal(kst(at(23, 5))[1], 23 * 60 + 5);
});
test('비슷한 이름은 자동으로 고르지 않는다', () => {
  const cs = [{ provider: 'trivago', id: 'a', name: '롯데 호텔 서울' }, { provider: 'trivago', id: 'b', name: '롯데호텔 서울 이그제큐티브' }];
  assert.equal(unique(['롯데호텔 서울'], 'trivago', cs).id, 'a');
  assert.equal(unique(['롯데호텔'], 'trivago', cs), null);
  assert.equal(unique(['롯데호텔 서울'], 'trivago', [...cs, { provider: 'trivago', id: 'c', name: '롯데호텔서울' }]), null);
  // 옛 이름으로 등록해도 '새 이름(구: 옛 이름)' 후보 하나면 맞춘다
  assert.equal(unique(['그랜드 호텔'], 'trivago', [{ provider: 'trivago', id: 'n', name: '뉴 호텔(구: 그랜드 호텔)' }]).id, 'n');
  assert.deepEqual(pending({ trivago_id: '', mrt_id: 5 }, [...cs, { provider: '마이리얼트립', id: '5', name: 'x' }]).map(c => c.id), ['a', 'b']);
});
test('trivago 는 참고가, 날짜·호텔이 다르면 버린다', () => {
  const [, os] = parseTrivago(tv, B());
  assert.equal(os.length, 3); assert.ok(os.every(o => !o.confirmed));
  assert.equal(prices(os, 'KRW')[0].total, 720154);
  assert.equal(parseTrivago(tv, { ...B(), arrival: '2027-01-21' })[1].length, 0);
  assert.equal(parseTrivago(tv, { ...B(), trivago_id: 'x' })[1].length, 0);
  assert.equal(parseTrivago(tv, { ...B(), currency: 'USD' })[1].length, 0);
});
test('업체 이름이 달라도 같은 업체는 하나로', () => {
  assert.equal(providerKey('Trip.com'), providerKey('트립닷컴'));
  const ranked = prices([{ provider: 'Trip.com', total: 3, currency: 'KRW' }, { provider: '트립닷컴', total: 2, currency: 'KRW' }, { provider: 'Klook', total: 5, currency: 'KRW' }], 'KRW');
  assert.deepEqual(ranked.map(o => o.total), [2, 5]);
  assert.ok(mrtMatches(mrt, B())); assert.ok(!mrtMatches(mrt, { ...B(), ages: [3] }));
});
test('마이리얼트립은 같은 조건일 때만 세금 포함 총액', () => {
  const os = parseMrt(mrt, B());
  assert.equal(os[0].total, 781426); assert.ok(os[0].confirmed);
  for (const w of [{ adults: 3 }, { rooms: 2, adults: 2 }, { ages: [5] }, { departure: '2027-01-23' }, { mrt_id: 1 }]) assert.equal(parseMrt(mrt, { ...B(), ...w }).length, 0);
});
test('첫 값은 기준만, 밤엔 알리지도 적지도 않고, 아침에 알린다, 같은 값은 다시 안 알린다', () => {
  const offers = [...parseTrivago(tv, B())[1], ...parseMrt(mrt, B())];
  let [b, a] = apply({ ...B(), paid: 0 }, offers, at(12, 0));
  assert.equal(a, null); assert.equal(b.paid, 720154); assert.ok(b.paid_auto); assert.equal(b.paid_by, 'roomsXXL');
  const cheap = [{ ...offers[0], total: 700000 }];
  [b, a] = apply(b, cheap, at(23, 0)); assert.equal(a, null); assert.equal(b.alerted, undefined);
  [b, a] = apply(b, cheap, at(7, 59)); assert.equal(a, null);
  [b, a] = apply(b, cheap, at(8, 0)); assert.ok(a); assert.equal(b.alerted, 700000);
  assert.ok(!a.title.includes('하락') && a.body.includes('20,154 KRW 낮음') && a.body.includes('조건 확인 필요'));
  [b, a] = apply(b, cheap, at(9, 0)); assert.equal(a, null);
  [b, a] = apply(b, [{ ...cheap[0], total: 699500 }], at(10, 0)); assert.equal(a, null); // 하락액 1,000 미만
  [b, a] = apply(b, [{ ...cheap[0], total: 650000 }], at(22, 59)); assert.ok(a);
});
test('응답 형식·입력 검사·감시 기간', () => {
  assert.deepEqual(payload(rpcParse('event: message\ndata: {"id":2,"result":{"structuredContent":{"a":1}}}\n\n', 2)), { a: 1 });
  assert.throws(() => rpcParse('{"id":3,"result":{}}', 2)); assert.throws(() => rpcParse('{"id":2,"error":{}}', 2));
  assert.throws(() => payload(rpcParse('{"id":2,"result":{"isError":true}}', 2))); assert.deepEqual(rpcParse('{"id":1,"result":{"protocolVersion":"x"}}', 1), { protocolVersion: 'x' });
  assert.ok(valid(B())); assert.ok(!valid({ ...B(), rooms: 3 })); assert.ok(!valid({ ...B(), original: 'http://x' })); assert.ok(!valid({ ...B(), ages: [18] }));
  assert.ok(active(B(), at(12, 0))); assert.ok(!active({ ...B(), stop: '2027-01-17 18:00' }, Date.UTC(2027, 0, 17, 9, 0)));
});
test('네이버 호텔: 업체별 세금 포함 총액, 원화·1객실만, 검색 후보', () => {
  const nv = JSON.parse(fs.readFileSync(new URL('../../notch-cat/tests/fixtures/naver-rates.json', import.meta.url), 'utf8'));
  const b = { ...B(), naver_id: '18822159' };
  const os = parseNaver(nv, b);
  assert.equal(os.length, 6); assert.equal(os[0].provider, '트립비토즈'); assert.equal(os[0].total, 1395774); assert.ok(os[0].confirmed);
  assert.ok(os[0].url.includes('18822159') && os[0].detail.includes('무료 취소'));
  assert.equal(parseNaver(nv, { ...b, currency: 'USD' }).length, 0); assert.equal(parseNaver(nv, { ...b, rooms: 2 }).length, 0);
  assert.equal(prices([...os, { ...os[0], provider: 'Agoda', total: 1 }], 'KRW').filter(o => providerKey(o.provider) === 'agoda').length, 1);
  const cp = parseCpc({ data: { singleHotelCpcRates: { cpcRates: [{ bookUrl: 'https://www.agoda.com/x', rate: 1856594, ota: { code: 'NAGD' } }, { bookUrl: 'javascript:1', rate: '2107980', ota: { code: 'IAN' } }, { rate: null }] } } }, b);
  assert.deepEqual(cp.map(o => [o.provider, o.total, o.url.slice(0, 20)]), [['아고다', 1856594, 'https://www.agoda.co'], ['호텔스닷컴', 2107980, 'https://hotels.naver']]);
  assert.equal(prices([...os, ...cp], 'KRW').find(o => o.provider === '아고다').total, 1856594); // 광고 칸이 더 싸면 그 값
  assert.equal(parseCpc({ data: { singleHotelCpcRates: { cpcRates: [{ rate: 1 }] } } }, { ...b, rooms: 2 }).length, 0);
  const cs = parseNaverSearch('x"__typename":"TravelHotelDomesticSearchItem","id":"18822159","title":"더글라스 \\"하우스\\"","rank":1');
  assert.deepEqual(cs.map(c => [c.id, c.name]), [['18822159', '더글라스 "하우스"']]);
  assert.deepEqual(pending({}, cs).length, 1); assert.deepEqual(pending({ naver_id: '1' }, cs).length, 0);
});
test('쿠폰 구간 첫 진입·5% 급락은 알리고, 밤 값은 급락 비교에 쓰지 않는다(2026-12-04)', () => {
  const o = t => [{ provider: '아고다', total: t, currency: 'KRW', confirmed: true }];
  let b = { ...B(), currency: 'KRW', paid: 1317192, min_drop: 1000 }, a;
  [b, a] = apply(b, o(1688697), at(10, 0)); assert.equal(a, null);
  [b, a] = apply(b, o(1650000), at(11, 0)); assert.equal(a, null);            // 2% 하락
  [b, a] = apply(b, o(1500000), at(23, 30)); assert.equal(a, null);           // 밤
  [b, a] = apply(b, o(1500000), at(8, 0)); assert.ok(a && a.title.includes('9% 내림'));
  [b, a] = apply(b, o(1420000), at(9, 0)); assert.ok(a && a.title.includes('쿠폰'));
  [b, a] = apply(b, o(1415000), at(10, 0)); assert.equal(a, null);           // 구간 안, 같은 상태
  [b, a] = apply(b, o(1300000), at(11, 0)); assert.ok(a && a.body.includes('낮음'));
});
test('잠깐 올랐다 돌아온 같은 값은 다시 알리지 않는다(2026-12-31)', () => {
  const o = t => [{ provider: '아고다', total: t, currency: 'KRW', confirmed: true }];
  let b = { ...B(), paid: 1300000, seen_low: 2000000 }, a;
  [b, a] = apply(b, o(1900000), at(19, 0)); assert.ok(a && a.title.includes('직전보다 5% 내림'));
  [b, a] = apply(b, o(2043000), at(20, 0)); assert.equal(a, null);
  [b, a] = apply(b, o(1900000), at(21, 0)); assert.equal(a, null);             // 예전엔 '7% 내림'
  [b, a] = apply(b, o(1800000), at(22, 0)); assert.ok(a && a.title.includes('지난 알림보다 5% 내림'));
  // 쿠폰 구간도 들락날락하면 하루 한 번만
  [b, a] = apply(b, o(1400000), at(12, 0)); assert.ok(a && a.title.includes('쿠폰'));
  [b, a] = apply(b, o(1500000), at(13, 0)); assert.equal(a, null);
  [b, a] = apply(b, o(1400000), at(14, 0)); assert.equal(a, null);
  [b, a] = apply(b, o(1500000), at(15, 0)); assert.equal(a, null);
  [b, a] = apply(b, o(1400000), at(15, 0) + 864e5); assert.ok(a);              // 하루 지나 다시 들어오면 알린다
});
test('쿠폰: 형식 검사·기한·최소결제·최대할인, 찾은 업체는 그 율로 알린다(2026-12-10)', () => {
  const at = (m, d, h) => Date.UTC(2026, m - 1, d, h - 9, 0);
  const C = { provider: '아고다', name: '12월 국내숙소', rate: 0.07, until: '2026-12-31', url: 'https://example.com/a' };
  assert.ok(validCoupon(C));
  for (const w of [{ rate: 0.6 }, { rate: 0, off: 0 }, { off: 10000 }, { until: '12/31' }, { url: 'http://x.com/a' }, { provider: '' }, { cap: -1 }]) assert.equal(validCoupon({ ...C, ...w }), false);
  assert.ok(validCoupon({ ...C, rate: 0, off: 20000 }));
  assert.equal(liveCoupons([C], at(12, 31, 23)).length, 1); assert.equal(liveCoupons([C], at(1, 1, 0) + 365 * 864e5).length, 0);
  const o = { provider: 'Agoda', total: 800000, currency: 'KRW' };
  assert.equal(couponPrice(o, [C], at(12, 10, 12)).price, 744000);
  assert.equal(couponPrice(o, [{ ...C, cap: 30000 }], at(12, 10, 12)).price, 770000);
  assert.equal(couponPrice(o, [{ ...C, min: 900000 }], at(12, 10, 12)), null);
  assert.equal(couponPrice({ ...o, provider: '트립닷컴' }, [C], at(12, 10, 12)), null);
  assert.equal(couponPrice({ ...o, currency: 'JPY' }, [C], at(12, 10, 12)), null);
  // 기준 760,000: 아고다 쿠폰 7%면 744,000 → 기준 아래(8% 가정은 아고다엔 안 쓴다)
  let b = { ...B(), paid: 760000, seen_low: 800000 }, a;
  [b, a] = apply(b, [{ ...o, confirmed: true }], at(12, 10, 12), [C]);
  assert.ok(a && a.title.includes('Agoda 쿠폰 7%') && a.body.includes('744,000'));
  // 찾은 쿠폰이 2%뿐이면 8% 가정 대신 2% → 기준 아래 아님
  [b, a] = apply({ ...B(), paid: 760000, seen_low: 800000 }, [{ ...o }], at(12, 10, 12), [{ ...C, rate: 0.02 }]);
  assert.equal(a, null); assert.equal(b.coupon_zone, false);
});
