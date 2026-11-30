// PostToolUse 훅: 한도를 쓰는 코드(외부 요청·예약 실행·자동 새로고침·Actions 일정)가 새로 들어가면 알린다.
// 왜: 무료 Apps Script 외부 요청은 하루 2만 번이다. 대시보드 15분 갱신(2026-11-30)처럼 주기를 정할 때
//     다른 작업과 합쳐 따져야 하는데, 새 기능을 넣는 순간엔 그걸 떠올리지 못한다(사용자 요청으로 건 훅).
// 남은 한도를 재지는 못한다(구글이 알려 주지 않음) — 늘어난 것을 알려 예산표(~/claude-memory/jjk-quota-budget.md)를 보게 할 뿐.
let raw = '';
process.stdin.on('data', d => (raw += d));
process.stdin.on('end', () => {
  let j;
  try { j = JSON.parse(raw); } catch (e) { return; }
  const ti = j.tool_input || {};
  const f = (ti.file_path || '').replace(/\\/g, '/');
  const name = f.split('/').pop();
  let pat;
  if (name === 'Code.gs') pat = /UrlFetchApp\.fetch(All)?\s*\(|newTrigger\s*\(|everyMinutes\s*\(|everyHours\s*\(/g;
  else if (/^(portfolio|m|dist_notice|ticker)\.html$/.test(name)) pat = /setInterval\s*\(|_AUTO_MS\s*=/g;
  else if (/\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) pat = /cron\s*:/g;
  else return;

  const cnt = s => ((s || '').match(pat) || []).length;
  let added = 0;
  if (Array.isArray(ti.edits)) ti.edits.forEach(e => { added += Math.max(0, cnt(e.new_string) - cnt(e.old_string)); });
  else if (ti.old_string !== undefined || ti.new_string !== undefined) added = Math.max(0, cnt(ti.new_string) - cnt(ti.old_string));
  else if (ti.content !== undefined) added = cnt(ti.content);   // Write: 새 파일 전체를 본다
  if (!added) return;

  const msg = '⏱ 한도 점검: ' + name + ' 에 외부 요청·예약 실행·자동 새로고침이 ' + added + '곳 늘었습니다. 한도 예산표를 확인하세요.';
  process.stdout.write(JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext:
        '[한도 예산] ' + msg + ' 무료 계정은 외부 요청 하루 2만 번·한 번 실행 6분·같은 사용자 요청은 한 줄 처리. ' +
        '~/claude-memory/jjk-quota-budget.md 표에 이 작업의 하루 예상 횟수를 더해 보고, 합이 1만(절반)을 넘으면 ' +
        '대시보드 갱신 주기(portfolio.html DASH_AUTO_MS·m.html PRICE_AUTO_MS, 지금 15분)를 늘리거나 캐시를 먼저 두자고 사용자에게 제안한다. 표도 갱신한다.'
    }
  }));
});
