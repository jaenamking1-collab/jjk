// 일정 그림 글자 → 날짜 점검. 실행: node tools/test_ocr_sched.js (Code.gs 의 실제 함수를 떼어 돌린다)
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const i = src.indexOf('function parseScheduleFromOcr'), j = src.indexOf('\n}\n', i) + 3;
assert.ok(i >= 0 && j > i, 'parseScheduleFromOcr 를 못 찾음');
const f = new Function(src.slice(i, j) + '\nreturn parseScheduleFromOcr;')();
// ACE 2026-12-28: 비고의 '(지급기준일 다음 영업일로 변경)'을 기준일 칸으로 읽어 기준일이 1/4 이 됐다.
const table = '12월 28일(월) 분배락 전일 (분배금 공시일) 12월 29일(화) 분배락일 12월 30일(수) 분배금 지급기준일 1월 4일(월) 분배금 지급일';
const want = { 공시일: '12월 28일', 분배락일: '12월 29일', 기준일: '12월 30일', 지급일: '1월 4일' };
assert.deepStrictEqual(f('이번 지급일 : 1월 5일(화) → 1월 4일(월) ' + table + " ※ 현금 분배금 지급 '예정'일 (지급기준일 다음 영업일로 변경)"), want);
assert.deepStrictEqual(f(table), want);
// 기준일 = 지급일은 있을 수 없다 — 둘 다 버려 계산값을 쓰게 한다.
assert.deepStrictEqual(f('12월 29일(화) 분배락일 1월 4일(월) 분배금 지급일 비고 지급기준일'), { 분배락일: '12월 29일' });
console.log('ok');
