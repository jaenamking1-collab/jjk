// 분배캐시 동시 저장(2026-12-25 PLUS 2026-12-말 3줄). 실행: node tools/test_dist_lock.js [Code.gs 경로]
// 실행마다 스레드 하나, 시트와 잠금은 공유 메모리. 읽기와 쓰기 사이를 벌려 잠금이 없으면 반드시 겹치게 한다.
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const fs = require('fs'), assert = require('assert'), path = require('path');
const SIZE = 1 << 16;

if (!isMainThread) {
  const { code, buf, source, payload, key, wait } = workerData;
  const ctl = new Int32Array(buf, 0, 4), len = new Int32Array(buf, 16, 1), mem = new Uint8Array(buf, 20);
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const load = () => JSON.parse(Buffer.from(mem.slice(0, len[0])).toString());
  const save = rows => { const b = Buffer.from(JSON.stringify(rows)); mem.set(b); len[0] = b.length; };
  const edit = f => { const rows = load(); f(rows); save(rows); };
  const logs = [];
  const sheet = {
    getDataRange: () => ({ getValues: () => { const r = load(); sleep(40); return r; } }),
    getRange: (row, c, n, w) => ({ setValues: v => edit(rows => { rows[row - 1] = v[0]; }) }),
    appendRow: r => edit(rows => rows.push(r)),
    deleteRow: n => edit(rows => rows.splice(n - 1, 1)),
  };
  const lock = {
    tryLock: ms => { const end = Date.now() + Math.min(ms, wait); do { if (Atomics.compareExchange(ctl, 0, 0, 1) === 0) return true; sleep(3); } while (Date.now() < end); return false; },
    releaseLock: () => Atomics.store(ctl, 0, 0),
  };
  const write = new Function('LockService', 'SpreadsheetApp', 'Utilities', 'console', '_distCacheSheet', code + '\nreturn writeDistCache;')(
    { getScriptLock: () => lock }, { flush() {} }, { formatDate: () => 'now' }, { log: m => logs.push(m) }, () => sheet);
  Atomics.add(ctl, 1, 1); Atomics.notify(ctl, 1);
  Atomics.wait(ctl, 2, 0);   // 모두 준비되면 한꺼번에 출발
  write(source, payload, key);
  parentPort.postMessage({ logs, payload });
  return;
}

const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r/g, '');
const fn = n => { const i = src.indexOf('function ' + n + '('), j = src.indexOf('\n}\n', i); assert.ok(i >= 0 && j > i, n + ' 를 못 찾음'); return src.slice(i, j + 3); };
const code = 'const DIST_KEEP_CYCLES = 24;\n' + ['cycleRank', '_mdOfSched', '_itemCycle', '_itemRoundMonth', '_carryMissingCycles', 'writeDistCache'].map(fn).join('\n');
const mid = { ticker: 'M', sched: { '기준일': '12월 15일' } }, end = { ticker: 'E', sched: { '기준일': '12월 30일' } };
const KEY = '2026-12-말', row = (s, k, ...items) => [s, JSON.stringify({ items }), 'old', k];

async function run(rows, jobs, { wait = 20000, held = false } = {}) {
  const buf = new SharedArrayBuffer(SIZE), ctl = new Int32Array(buf, 0, 4);
  const b = Buffer.from(JSON.stringify([['source', 'payload', 'savedAt', 'cycleKey'], ...rows]));
  new Uint8Array(buf, 20).set(b); new Int32Array(buf, 16, 1)[0] = b.length;
  if (held) ctl[0] = 1;
  const out = jobs.map(([source, key, ...items]) => new Promise((ok, no) =>
    new Worker(__filename, { workerData: { code, buf, source, key, payload: { items }, wait } }).on('message', ok).on('error', no)));
  while (Atomics.load(ctl, 1) < jobs.length) await new Promise(r => setTimeout(r, 5));
  Atomics.store(ctl, 2, 1); Atomics.notify(ctl, 2);
  const res = await Promise.all(out), n = new Int32Array(buf, 16, 1)[0];
  return { res, lock: ctl[0], rows: JSON.parse(Buffer.from(new Uint8Array(buf, 20).slice(0, n)).toString()).slice(1) };
}
const tickers = raw => JSON.parse(raw).items.map(x => x.ticker).sort().join('');

(async () => {
  const [a, b, c, d] = await Promise.all([
    run([], Array(5).fill(['plus', KEY, end])),
    run([], [['plus', KEY, mid], ['plus', KEY, end], ['rise', KEY, end], ['sol', KEY, end]]),
    run([row('plus', KEY, mid)], [['plus', KEY, end]], { wait: 50, held: true }),
    run(Array.from({ length: 25 }, (_, i) => row('plus', (2024 + Math.floor(i / 24)) + '-' + String(Math.floor(i / 2) % 12 + 1).padStart(2, '0') + '-' + (i % 2 ? '말' : '중'), mid)), [['plus', KEY, end], ['plus', KEY, end]]),
  ]);
  // ① 같은 회차를 다섯이 동시에 처음 저장해도 한 줄
  assert.strictEqual(a.rows.length, 1, '같은 회차 줄이 ' + a.rows.length + '개');
  assert.strictEqual(a.lock, 0, '잠금을 안 풀었다');
  // ② 월중만 읽은 실행과 월말만 읽은 실행이 겹쳐도 둘 다 남고, 다른 운용사 줄도 안 사라진다
  assert.deepStrictEqual(b.rows.map(r => r[0]).sort(), ['plus', 'rise', 'sol']);
  assert.strictEqual(tickers(b.rows.find(r => r[0] === 'plus')[1]), 'EM');
  // ③ 잠금을 못 얻으면 시트는 그대로, 기록을 남기고, 돌려줄 값엔 빠진 회차를 잇는다. 남의 잠금은 안 푼다
  assert.deepStrictEqual(c.rows, [row('plus', KEY, mid)]);
  assert.match(c.res[0].logs.join(), /저장 건너뜀/);
  assert.strictEqual(tickers(JSON.stringify(c.res[0].payload)), 'EM');
  assert.strictEqual(c.lock, 1, '남의 잠금을 풀었다');
  // ④ 24회차 넘는 옛 줄 정리도 한 번만
  assert.strictEqual(d.rows.length, 25); assert.strictEqual(d.rows.filter(r => r[3] === KEY).length, 1); assert.ok(!d.rows.some(r => r[3] === '2024-01-중'));
  console.log('OK — 분배캐시 동시 저장 4가지 통과');
})().catch(e => { console.error(e.message); process.exit(1); });
