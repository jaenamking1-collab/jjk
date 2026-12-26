// 큰 번역기 답 거르기 시험: node test/big.test.mjs
import assert from 'node:assert/strict';
import { isLong, wrong, retag, names, best } from '../big.js';
const S = 'Welcome to <a1>Season 1</a1>. You have 12 days.', K = '<a1>시즌 1</a1>에 오신 것을 환영합니다. 12일 남았습니다.';
assert.equal(wrong(S, K, K), '');
assert.equal(wrong(S, '시즌 1에 오신 것을 환영합니다. 12일 남았습니다.', K), '꼬리표');
assert.equal(wrong('Get your free key before it ends.', '- 끝나기 전에 무료 키를 받으세요.', ''), '글머리표');
assert.equal(wrong('Get your free key before it ends.', '끝나기 전에\n키를 받으세요.', ''), '줄바꿈');
assert.equal(wrong('Ends in 12 days, hurry up please.', '20일 뒤에 끝납니다. 서두르세요.', '12일 뒤에 끝납니다.'), '숫자');
assert.equal(wrong('A model that wrote poetry resumes.', '詩를 쓴 모델이 재개됩니다.', ''), '다른 언어');
const J = 'Yesterday the chief executive Jensen Huang said chips are coming.';
assert.deepEqual(names(J), ['Jensen Huang']);
assert.deepEqual(names('Further information is available in our Cookie Notice.'), []);
assert.equal(wrong(J, '어제 제인 휴 최고경영자가 칩이 나온다고 말했습니다.', '어제 젠슨 황 최고경영자는 말했습니다.', { 'Jensen Huang': '젠슨 황' }), '이름');
assert.equal(wrong(J, '어제 젠슨황 최고경영자가 칩이 나온다고 말했습니다.', '어제 젠슨 황 최고경영자는 말했습니다.', { 'Jensen Huang': '젠슨 황' }), '');
assert.equal(retag('시즌1에 오신 것을 환영합니다.', K), '<a1>시즌1</a1>에 오신 것을 환영합니다.');
assert.equal(retag('시즌 1과 시즌 1을 환영합니다.', K), '');      // 어느 쪽인지 모르면 붙이지 않는다
assert.deepEqual(await best(S, K, async () => ({ ko: '길다', cut: true })), { no: '길이 제한' });
assert.ok(isLong(J) && !isLong('Add to cart') && !isLong('利用規約'));
console.log('통과');
