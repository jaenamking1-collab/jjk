// 저장·삭제·엑셀 올리기가 안전한지 가짜 서버로 시험한다: node tools/ui/save.js <저장소 폴더>  (NODE_PATH 에 playwright-core)
const { chromium } = require('playwright-core'), http = require('http'), fs = require('fs'), path = require('path');
const root = process.argv[2], mk = require('./fake.js');
let bad = 0; const ok = (n, c, x) => { if (!c) bad++; console.log((c ? '통과 ' : '실패 ') + n + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 260) : '')); };
const srv = http.createServer((q, r) => { const x = path.join(root, q.url.split('?')[0]); if (!fs.existsSync(x) || !fs.statSync(x).isFile()) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', x.endsWith('html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8'); r.end(fs.readFileSync(x)); }).listen(0, async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const open = async f => {
    const p = await b.newPage(), S = { posts: [], dlg: [], err: null, delay: 0, yes: true }, reply = mk(root, '2026-12-25T10:00:00+09:00');
    p.on('dialog', d => { S.dlg.push(d.message()); S.yes ? d.accept() : d.dismiss(); }); p.on('pageerror', e => S.dlg.push('JS오류 ' + e.message));
    await p.addInitScript(() => sessionStorage.setItem('jjk_token', 'x'));
    await p.route('**/macros/**', async r => { const u = new URL(r.request().url()), h = { 'access-control-allow-origin': '*' };
      if (r.request().method() === 'POST') { S.posts.push(JSON.parse(r.request().postData())); if (S.delay) await new Promise(k => setTimeout(k, S.delay)); return r.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify(S.err ? { error: S.err } : { success: true, id: 'n1' }) }); }
      r.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify(reply(u.searchParams.get('action'), u.searchParams)) }); });
    await p.goto('http://127.0.0.1:' + srv.address().port + '/' + f + '?pc=1'); await p.waitForFunction(f === 'm.html' ? () => D.holdings.length : () => state.holdings.length); return [p, S];
  };
  const clr = S => { S.posts.length = 0; S.dlg.length = 0; };
  await Promise.all([(async () => {
    const [p, S] = await open('portfolio.html');
    const rows = () => p.evaluate(() => state.holdings.map(h => ({ '계좌명': state.accounts.find(a => a.id === h.account_id).name, '티커': h.ticker, '종목명': h.name, '평균단가': h.avg_price, '수량': h.quantity, '통화': h.currency, '배당주기': h.div_cycle })));
    let R = await rows();
    await p.evaluate(r => confirmUpload(r), R); ok('같은 파일 → 저장 0건', S.posts.length === 0, S.dlg); clr(S);
    R[0]['수량'] = '1,234'; const cut = R.splice(3, 1)[0]; R.push({ '계좌명': R[0]['계좌명'], '티커': 'NEW1', '종목명': '새 종목', '평균단가': 100, '수량': 5 });
    await p.evaluate(r => confirmUpload(r), R); const a = S.posts.map(x => x.action + ':' + (x.name || x.id) + ':' + x.quantity);
    ok('고침 1·추가 1·빠진 것 수량 0, 삭제 요청 없음', S.posts.length === 3 && !S.posts.some(x => /delete/.test(x.action)) && S.posts[0].quantity === 1234 && S.posts[2].quantity === 0, [a, S.dlg[0]]); clr(S);
    await p.evaluate(() => confirmUpload([{ a: 1 }, { a: 2 }])); ok('다른 양식 → 거절', S.posts.length === 0, S.dlg); clr(S);
    S.err = '시험 거절'; await p.evaluate(r => confirmUpload(r), R); ok('서버 거절 → 못 올린 것 표시', /못 올린 3개/.test(await p.evaluate(() => document.getElementById('excelPreview').textContent))); clr(S); S.err = null;
    const usd = await p.evaluate(() => { const h = state.holdings.find(x => x.currency === 'USD'); return { '계좌명': state.accounts.find(a => a.id === h.account_id).name, '티커': h.ticker, '1월': '$4.55', '2월': 3 }; });
    const krw = { '계좌명': R[0]['계좌명'], '티커': R[0]['티커'], '1월': '12,345' };
    await p.evaluate(r => confirmDividendUpload(r), [usd, krw]); ok('분배금: 달러는 달러, 쉼표 숫자', S.posts[0].amount === 4.55 && S.posts[0].currency === 'USD' && S.posts[2].amount === 12345 && S.posts[2].currency === 'KRW', S.posts.map(x => x.amount + x.currency)); clr(S);
    await p.evaluate(() => deleteHolding(state.holdings[0].id)); ok('분배금 있는 종목 삭제 → 수량 0', S.posts.length === 1 && S.posts[0].action === 'updateHolding' && S.posts[0].quantity === 0, S.dlg); clr(S);
    S.delay = 300; await p.evaluate(() => { showTab.call; document.getElementById('holdingId').value = ''; document.getElementById('holdingTicker').value = 'AAA'; saveHolding(); saveHolding(); saveHolding(); }); await p.waitForTimeout(50); const badge = await p.evaluate(() => document.getElementById('refreshBadge').textContent + document.getElementById('refreshBadge').style.opacity); await p.waitForTimeout(500);
    ok('저장 세 번 눌러도 한 번만, 표시 뜸', S.posts.length === 1 && /저장 중.*1/.test(badge), badge); clr(S); S.delay = 0;
    S.err = '시험 거절'; await p.evaluate(() => { document.getElementById('modal-holding').classList.add('open'); document.getElementById('holdingTicker').value = 'BBB'; saveHolding(); }); await p.waitForTimeout(300);
    ok('저장 거절 → 안내, 창은 그대로', /저장하지 못했습니다/.test(S.dlg.join()) && await p.evaluate(() => document.getElementById('modal-holding').classList.contains('open')), S.dlg); clr(S);
    await p.evaluate(() => { const i = document.createElement('input'); i.value = '1000'; document.body.appendChild(i); svData = [{ id: 's1', name: 'x' }]; try { svSet('s1', 'principal', i); } catch (e) {} }); await p.waitForTimeout(200); ok('저축 칸 저장 거절 → 안내', /저장하지 못했습니다/.test(S.dlg.join()), S.dlg);
    clr(S); await p.evaluate(() => { S0 = _ppSaved; ppCfg = ppDefaultCfg(); ppSave(); }); await p.waitForTimeout(1100); ok('연금 설정 저장 거절 → 안내', /연금 설정을 서버에 저장하지 못했습니다/.test(S.dlg.join()), S.dlg); clr(S);
    S.err = null; await p.evaluate(() => ppSave()); await p.waitForTimeout(1100); ok('연금 설정 다시 저장 → 저장됨으로 바뀜', S.dlg.length === 0 && await p.evaluate(() => _ppSeq === _ppSaved), S.posts.map(x => x.action));
  })(), (async () => {
    const [p, S] = await open('m.html');
    await p.evaluate(() => delHolding(D.holdings[0].id)); ok('폰: 분배금 있는 종목 삭제 → 수량 0', S.posts.length === 1 && S.posts[0].quantity === 0, S.dlg); clr(S);
    S.err = '시험 거절'; await p.evaluate(() => { window.prompt = () => '10'; return editHolding(D.holdings[1].id); }); ok('폰: 수정 거절 → 안내', /저장하지 못했습니다/.test(S.dlg.join()), S.dlg); clr(S);
    await p.evaluate(() => { go('divs'); const i = document.querySelector('.dv input'); i.value = '777'; return saveDiv(i); }); ok('폰: 분배금 거절 → 안내', /저장하지 못했습니다/.test(S.dlg.join()), S.dlg);
  })()]).catch(e => { bad++; console.log('실패 시험 자체 오류', e.message.split('\n').slice(0, 3).join(' ')); });
  await b.close(); srv.close(); console.log(bad ? `■ 실패 ${bad}` : '■ 모두 통과');
});
