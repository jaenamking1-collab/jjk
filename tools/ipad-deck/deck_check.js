// 버튼판 자산 계산(deck_asset.js 출력)을 금액 없이 점검한다 — Actions 로그는 공개라 배수·% 만 찍는다(2026-12-20).
//   ⛔ 계좌 이름도 찍지 않는다 — '계좌 N'(이름 가나다순 번호)으로만(2026-12-30)
//   월별 분배금 12칸 ÷ 중앙값, 누적 수익률 그래프에서 앞뒤 날보다 5% 넘게 튀는 날
let raw = '';
process.stdin.setEncoding('utf8');   // 조각(64KB)마다 따로 풀면 경계에 걸린 한글이 깨진다 — 2026-12-20 한 계좌 줄이 딴 계좌가 돼 그날 그래프가 튐
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {
  const a = JSON.parse(raw), med = xs => { const s = xs.filter(v => v > 0).sort((p, q) => p - q); return s[Math.floor(s.length / 2)] || 1; };
  const m = a.month, mm = med(m.proj.concat(m.actual));
  console.log('월별 분배금 ÷ 중앙값 (예상/확정): ' + m.proj.map((p, i) => (i + 1) + '월 ' + (p / mm).toFixed(2) + '/' + (m.actual[i] / mm).toFixed(2)).join(' · '));
  let bad = 0;
  if (a.pl) {
    const { keys, pts, est } = a.pl, es = new Set(est || []);
    console.log('누적 수익률 점 ' + keys.length + '개 (' + keys[0] + ' ~ ' + keys[keys.length - 1] + ')');
    pts.forEach((v, i) => {
      if (v == null) return;
      const nb = [pts[i - 1], pts[i + 1]].filter(x => x > 0); if (!nb.length) return;
      const r = v / (nb.reduce((t, x) => t + x, 0) / nb.length);
      if (r > 1.05 || r < 0.95) { bad++; console.log('⚠ ' + keys[i] + ' 앞뒤 날 평균의 ' + (r * 100).toFixed(0) + '%' + (es.has(keys[i]) ? ' (이어 붙인 날)' : '')); }
    });
    let iMx = -1, iMn = -1, big = 0, iBig = 0, iL = -1;
    pts.forEach((v, i) => { if (!(v > 0)) return; if (iMx < 0 || v > pts[iMx]) iMx = i; if (iMn < 0 || v < pts[iMn]) iMn = i;
      if (iL >= 0 && Math.abs(v / pts[iL] - 1) > big) { big = Math.abs(v / pts[iL] - 1); iBig = i; } iL = i; });
    const last = pts[iL];
    const accNo = n => '계좌 ' + (Object.keys(a.pl.dbg.acc).sort().indexOf(n) + 1);
    console.log('최고점 ' + keys[iMx] + ' (마지막 점의 ' + (pts[iMx] / last * 100).toFixed(1) + '%) · 최저점 ' + keys[iMn] + ' (' + (pts[iMn] / last * 100).toFixed(1) + '%) · 하루 최대 변동 ' + keys[iBig] + ' ' + (big * 100).toFixed(1) + '%');
    console.log('  그 앞뒤: ' + keys.slice(Math.max(0, iBig - 4), iBig + 4).map((k, j) => { const v = pts[Math.max(0, iBig - 4) + j]; return k.slice(5) + ' ' + (v > 0 ? (v / last * 100).toFixed(1) : '빈칸') + (es.has(k) ? '(이음)' : ''); }).join(' · '));
    if (a.pl.dbg) {   // 하루 최대 변동 날 앞뒤의 현금 이벤트를 마지막 점 대비 % 로
      const lo = keys[Math.max(0, iBig - 1)], hi = keys[iBig];
      const D = a.pl.dbg, k0 = keys[Math.max(0, iBig - 1)], k1 = keys[iBig], k2 = keys[iBig + 1];
      // 그날만 다른 계좌(앞뒤 날 평균과 1%p 넘게 차이 나거나 그날만 있는 계좌)만 찍는다
      Object.keys(D.acc).forEach(n => { const g = k => D.acc[n][k], f = k => g(k) != null ? (g(k) / last * 100).toFixed(1) : '·';
        const nb = [g(k0), g(k2)].filter(x => x != null), dv = g(k1) == null ? 0 : nb.length ? Math.abs(g(k1) - nb.reduce((t, x) => t + x, 0) / nb.length) / last : 1;
        if (dv > 0.01) console.log('  ⚠ ' + accNo(n) + ' | ' + f(k0) + ' → ' + f(k1) + ' → ' + f(k2)); });
      Object.keys(D.cash).filter(k => { const d = k.split('|')[0]; return d > lo && d <= hi; }).sort()
        .forEach(k => console.log('  현금합 ' + k + ' ' + (D.cash[k] / last * 100).toFixed(2) + '%'));
    }
    if (process.env.WIN) {   // 구간 지정(예: WIN=2026-09-08:2026-09-30) — 날짜별 점과 계좌별 값(마지막 점 대비 %)
      const [w0, w1] = process.env.WIN.split(':'), D = a.pl.dbg || {};
      keys.forEach((k, i) => { if (k < w0 || k > w1) return;
        const ac = D.acc ? Object.keys(D.acc).filter(n => D.acc[n][k] != null).map(n => accNo(n) + ' ' + (D.acc[n][k] / last * 100).toFixed(1)).join(' ') : '';
        console.log('  ' + k + ' ' + (pts[i] > 0 ? (pts[i] / last * 100).toFixed(1) : '빈칸') + (es.has(k) ? '(이음)' : '') + ' | ' + ac); });
    }
    const byM = {}; keys.forEach((k, i) => { if (pts[i] > 0) byM[k.slice(0, 7)] = pts[i]; });
    const ms = Object.keys(byM), b0 = byM[ms[0]];
    console.log('달 마지막 점 ÷ 첫 달: ' + ms.map(k => k.slice(2) + ' ' + (byM[k] / b0 * 100).toFixed(0)).join(' · '));
  }
  console.log(bad ? '튀는 날 ' + bad + '곳' : '튀는 날 없음');
  if (bad) process.exitCode = 3;   // 워크플로가 알림을 보낸다
});
