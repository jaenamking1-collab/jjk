// 새 공지가 뜬 운용사를 먼저 읽는 순서 점검. 실행: node tools/test_notice_order.js
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const i = src.indexOf('function _newNoticeFirst('), j = src.indexOf('\n}\n', i) + 3;
assert.ok(i >= 0 && j > i, '_newNoticeFirst 를 못 찾음');
const f = new Function(src.slice(i, j) + 'return _newNoticeFirst;')();
const ids = ['kodex', 'tiger', 'ace', 'rise', 'plus', 'sol', 'hanaro', 'kiwoom'];
// 2026-12-28 17시: HANARO 만 새 글, RISE 는 지급일 변경 안내가 더 새것이지만 분배금 공지는 그대로
const list = { kodex: [{ title: '분배금 공지', date: '2026.12.28' }], hanaro: [{ title: 'HANARO 12월 말 분배금 안내', date: '2026.12.28' }],
  rise: [{ title: '분배금 지급일 변경 안내', date: '2026.12.26' }, { title: '12월 말 분배금 지급 안내', date: '2026.12.24' }] };
const pub = { kodex: '12월 28일', hanaro: '12월 11일', rise: '12월 24일' };
assert.deepStrictEqual(f(ids, s => list[s] || [], s => pub[s]), ['hanaro', 'kodex', 'tiger', 'ace', 'rise', 'plus', 'sol', 'kiwoom']);
assert.deepStrictEqual(f(ids, () => [], () => ''), ids);
console.log('ok');
