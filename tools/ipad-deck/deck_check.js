// 버튼판 자산 계산(deck_asset.js 출력)을 금액 없이 점검한다 — Actions 로그는 공개라 배수·% 만 찍는다(2026-12-20).
//   월별 분배금 12칸 ÷ 중앙값, 누적 수익률 그래프에서 앞뒤 날보다 10% 넘게 튀는 날
let raw = '';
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
      if (r > 1.1 || r < 0.9) { bad++; console.log('⚠ ' + keys[i] + ' 앞뒤 날 평균의 ' + (r * 100).toFixed(0) + '%' + (es.has(keys[i]) ? ' (이어 붙인 날)' : '')); }
    });
    let iMx = -1, iMn = -1, big = 0, iBig = 0, iL = -1;
    pts.forEach((v, i) => { if (!(v > 0)) return; if (iMx < 0 || v > pts[iMx]) iMx = i; if (iMn < 0 || v < pts[iMn]) iMn = i;
      if (iL >= 0 && Math.abs(v / pts[iL] - 1) > big) { big = Math.abs(v / pts[iL] - 1); iBig = i; } iL = i; });
    const last = pts[iL];
    console.log('최고점 ' + keys[iMx] + ' (마지막 점의 ' + (pts[iMx] / last * 100).toFixed(1) + '%) · 최저점 ' + keys[iMn] + ' (' + (pts[iMn] / last * 100).toFixed(1) + '%) · 하루 최대 변동 ' + keys[iBig] + ' ' + (big * 100).toFixed(1) + '%');
    console.log('  그 앞뒤: ' + keys.slice(Math.max(0, iBig - 4), iBig + 4).map((k, j) => { const v = pts[Math.max(0, iBig - 4) + j]; return k.slice(5) + ' ' + (v > 0 ? (v / last * 100).toFixed(1) : '빈칸') + (es.has(k) ? '(이음)' : ''); }).join(' · '));
    if (a.pl.dbg) {   // 하루 최대 변동 날 앞뒤의 현금 이벤트를 마지막 점 대비 % 로
      const lo = keys[Math.max(0, iBig - 1)], hi = keys[iBig];
      const D = a.pl.dbg, k0 = keys[Math.max(0, iBig - 1)], k1 = keys[iBig], k2 = keys[iBig + 1];
      Object.keys(D.acc).forEach(n => { const f = k => D.acc[n][k] != null ? (D.acc[n][k] / last * 100).toFixed(1) : '·';
        console.log('  계좌 ' + n + ' | ' + f(k0) + ' → ' + f(k1) + ' → ' + f(k2)); });
      Object.keys(D.ev).forEach(n => D.ev[n].filter(x => x.split('|')[0].slice(0, 10) >= k0 && x.split('|')[0].slice(0, 10) <= (k2 || k1))
        .forEach(x => { const p = x.split('|'); console.log('  현금 ' + n + ' ' + p[0] + ' ' + p[1] + ' ' + (+p[2] / last * 100).toFixed(2) + '%'); }));
      Object.keys(D.cash).filter(k => { const d = k.split('|')[0]; return d > lo && d <= hi; }).sort()
        .forEach(k => console.log('  현금합 ' + k + ' ' + (D.cash[k] / last * 100).toFixed(2) + '%'));
    }
    const byM = {}; keys.forEach((k, i) => { if (pts[i] > 0) byM[k.slice(0, 7)] = pts[i]; });
    const ms = Object.keys(byM), b0 = byM[ms[0]];
    console.log('달 마지막 점 ÷ 첫 달: ' + ms.map(k => k.slice(2) + ' ' + (byM[k] / b0 * 100).toFixed(0)).join(' · '));
  }
  console.log(bad ? '튀는 날 ' + bad + '곳' : '튀는 날 없음');
});
