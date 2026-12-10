// 새 방 열기 개수 제한 시험: node worker.test.mjs (workers-deploy 가 배포 전에 돌린다)
import assert from 'node:assert';
import { Gate } from './worker.js';
const mem = new Map();
const g = new Gate({ storage: { get: async k => mem.get(k), put: async (k, v) => mem.set(k, v) } });
for (let i = 0; i < 20; i++) assert.equal((await g.fetch()).status, 200, `열기 ${i + 1}`);
assert.equal((await g.fetch()).status, 429, '21번째는 막힘');
mem.set('c', { hour: 0, n: 99 });               // 지난 시간 기록은 새 시간에 0부터
assert.equal((await g.fetch()).status, 200, '시간이 바뀌면 다시 열림');
console.log('notch-drop 시험 통과');
