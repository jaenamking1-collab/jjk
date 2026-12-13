// node worker.test.mjs
import assert from 'node:assert';
import { handle } from './worker.js';
const mem = new Map();
const env = { BOX: { get: async k => mem.has(k) ? mem.get(k) : null, put: async (k, v) => mem.set(k, v), delete: async k => mem.delete(k) } };
const data = '{"app":"exam-radar","v":1}';
const r = await handle(new Request('https://x/', { method: 'POST', body: data }), env);
const { code } = await r.json();
assert.match(code, /^\d{6}$/);
assert.equal(await (await handle(new Request('https://x/' + code), env)).text(), data, '받기');
assert.equal((await handle(new Request('https://x/' + code), env)).status, 404, '두 번째는 없음');
assert.equal((await handle(new Request('https://x/', { method: 'POST', body: '{"a":1}' }), env)).status, 400, '다른 자료는 거절');
console.log('exam-radar-relay 시험 통과');
