// PLUS 글자 표 일정·RISE 그림 일정(월 없는 새 디자인) 점검. 실행: node tools/test_notice_sched.js
// 2026-12-24: PLUS 월말 공지가 그림→글자 표로 바뀌어 22종목 일정이 비었고, RISE 그림은 월이 빠져 자사 공지를 못 읽었다.
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a + ' 를 못 찾음'); return src.slice(i, j); };
const { plusTableSched, riseOcrSched } = new Function(cut('function plusTableSched', '\nfunction _plusMirrorGet') + '\nreturn { plusTableSched, riseOcrSched };')();

// ① PLUS 2026-12-24 월말 공지의 표 줄(달력 표 + '구분|일정|내용' 표)
const s = { '공시일': '12월 24일' };
[['월', '화', '수', '목', '금'], ['12.28 분배락전일', '12.29 분배락일', '12.30 지급기준일', '12.31', '1.1'],
 ['1.4', '1.5 분배금 지급일(예정)', '1.6', '1.7', '1.8'], ['구분', '일정', '내용'],
 ['12.28(월)', '분배락전일', '* 분배락전일(12/28)까지 매수 시'], ['12.29(화)', '분배락일', '* 장시작전'],
 ['12.30(수)', '분배금 지급기준일', ''], ['1.5(화)', '분배금 지급일', '* 현금분배금 지급 예정일']].forEach(r => plusTableSched(r, s));
assert.deepStrictEqual(s, { '공시일': '12월 24일', '분배락일': '12월 29일', '기준일': '12월 30일', '지급일': '1월 5일' });

// ② RISE 그림 글자 원문 두 장(서버 _diagOcrText 로 받은 것)
const L = ' RISE ETF 분배락 전일 분배락 당일 분배금 지급기준일 분배금 지급예정일 장 마감 전까지 ETF 매수 시 분배금 수령 가능';
const end = 'KB자산운용 12월 월말 분배금 일정 안내 SUN MON TUE WED THU FRI SAT 27 28 29 30 30 31 1 2 3 4 5 6 7 8 9 " 28 29 30 5 월요일 화요일 수요일 화요일' + L;
const mid = 'KB자산운용 12월 중순 분배금 일정 안내 SUN MON TUE WED THU FRI SAT 6 7 8 9 10 11 12 13 14 15 16 17 18 19 "1 " 11 14 15 금요일 월요일 화요일 17 목요일' + L;
assert.deepStrictEqual(riseOcrSched(end, 12, 12, 2026), { '분배락일': '12월 29일', '기준일': '12월 30일', '지급일': '1월 5일' });
assert.deepStrictEqual(riseOcrSched(mid, 12, 12, 2026), { '분배락일': '12월 14일', '기준일': '12월 15일', '지급일': '12월 17일' });
// ③ 숫자를 하나라도 잘못 읽으면 요일이 어긋난다 → 쓰지 않는다(블로그로 넘어감). 월을 모를 때도 마찬가지.
assert.strictEqual(riseOcrSched(end.replace('28 29 30 5 월', '28 29 30 6 월'), 12, 12, 2026), null);
assert.strictEqual(riseOcrSched(end.replace('28 29 30 5 월', '28 29 30 월'), 12, 12, 2026), null);
assert.strictEqual(riseOcrSched(end, 11, 12, 2026), null);
assert.strictEqual(riseOcrSched(end), null);
// ④ 해 넘김: 12월에 올라온 1월 공지(1/13 수·14 목·15 금·18 월, KB 2027년 1월 중순 일정)
assert.deepStrictEqual(riseOcrSched('13 14 15 18 수요일 목요일 금요일 월요일' + L, 1, 12, 2026), { '분배락일': '1월 14일', '기준일': '1월 15일', '지급일': '1월 18일' });
// ⑤ 예전 그림(날짜 뒤에 이름)
assert.deepStrictEqual(riseOcrSched('11/11(수) 분배락 전일 11/12(목) 분배락 당일 11/13(a) 분배금 지급 기준일 11/17(화) 분배금 지급일'),
  { '분배락일': '11월 12일', '기준일': '11월 13일', '지급일': '11월 17일' });

// ⑥ 게시판↔데이터 대조: KODEX 종목 하나짜리 공지만 빠지고 묶음 공지는 그대로 본다
const re = new RegExp(src.match(/!\/(월\\\)\\s\*KODEX.*?)\/i\.test/)[1], 'i');
assert.ok(re.test('(&#39;26.12월) KODEX 미국S&amp;P500배당귀족커버드콜(합성 H) 분배금 공지'));
['(&#39;26.12월_월중배당) Kodex ETF 분배금 공지 (32종)', "('26.12월) Kodex ETF 분배금 공지", 'RISE ETF 12월 말 분배금 지급 안내', 'PLUS ETF 12월 분배금 공지(월말)']
  .forEach(t => assert.ok(!re.test(t), t));
console.log('OK — PLUS 표 일정·RISE 그림 일정·KODEX 대조 제외 통과');
