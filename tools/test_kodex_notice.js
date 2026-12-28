// KODEX 공지 목록에 다른 분류의 분배 변경 글 끼우기 점검. 실행: node tools/test_kodex_notice.js
const fs = require('fs'), assert = require('assert'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const cut = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i) + 3; assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j); };
const { rows, add } = new Function(cut('_kodexNoticeRows') + cut('_kodexAddChanges') + 'return { rows: _kodexNoticeRows, add: _kodexAddChanges };')();
// 2026-12-28 실제 목록 모양
const li = (no, t, d) => `<li>\n<a href="notice-view.do?no=${no}" target="_blank">\n<h3 class="title_21-14 tit ">\n${t}\n</h3>\n<span class="category_15-12 date">${d}</span>\n</a>\n</li>`;
const all = rows([li(81497, 'Kodex ETF 분배금 공지 (119종)', '2026.12.28'), li(81496, '홈페이지 점검에 따른 접속 제한 안내', '2026.12.24'),
  li(81495, 'Kodex ETF 분배금 지급일 변경 안내', '2026.12.24'), li(81494, 'KODEX 밸류PLUS 상장폐지 관련 투자 유의 사항 해소 안내', '2026.12.24')].join(''));
assert.strictEqual(all.length, 4);
const div = [all[0], { title: 'KODEX 미국S&P500배당귀족커버드콜(합성 H) 분배금 공지', date: '2026.12.21', url: 'x81435' }];
const now = new Date(2026, 11, 28).getTime(), got = add(div, all, now);
assert.deepStrictEqual(got.map(x => x.date + x.title.slice(-8)), [div[0], all[2], div[1]].map(x => x.date + x.title.slice(-8)));
assert.strictEqual(add(got, all, now).length, 3, '두 번 넣지 않는다');
assert.strictEqual(add(div, all, now + 60 * 864e5).length, 2, '45일 지난 글은 뺀다');
console.log('ok');
