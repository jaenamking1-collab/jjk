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
    const byM = {}; keys.forEach((k, i) => { if (pts[i] > 0) byM[k.slice(0, 7)] = pts[i]; });
    const ms = Object.keys(byM), b0 = byM[ms[0]];
    console.log('달 마지막 점 ÷ 첫 달: ' + ms.map(k => k.slice(2) + ' ' + (byM[k] / b0 * 100).toFixed(0)).join(' · '));
  }
  console.log(bad ? '튀는 날 ' + bad + '곳' : '튀는 날 없음');
});
