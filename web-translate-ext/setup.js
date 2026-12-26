const NAME = new Intl.DisplayNames('ko', { type: 'language' });
const { needs = [] } = await chrome.storage.local.get('needs');
const langs = [...new Set(['en', 'ja', 'zh', 'zh-Hant', ...needs])], state = {};
const name = (l) => ({ zh: '중국어 간체', 'zh-Hant': '중국어 번체' })[l] || NAME.of(l);
const go = document.querySelector('#go'), list = document.querySelector('#list');

for (const l of langs) {
  const a = await Translator.availability({ sourceLanguage: l, targetLanguage: 'ko' }).catch(() => 'unavailable');
  state[l] = a === 'available' ? '준비됨' : a === 'unavailable' ? '크롬이 지원하지 않음' : '받아야 함';
}
const next = () => langs.find((l) => state[l] === '받아야 함');
function show(busy) {
  list.replaceChildren(...langs.map((l) => { const li = document.createElement('li'), b = document.createElement('b'); li.append(name(l), b); b.textContent = state[l]; return li; }));
  go.disabled = !!busy; const n = next();
  go.textContent = busy ? `${name(busy)} 받는 중` : n ? `${name(n)} 받기` : '번역 켜기';
}
show();
go.onclick = async () => {
  const l = next();
  if (!l) { await chrome.runtime.sendMessage({ t: 'ready' }); go.textContent = '켜졌습니다. 이 창은 닫으셔도 됩니다'; go.disabled = true; return; }
  const job = Translator.create({ sourceLanguage: l, targetLanguage: 'ko', monitor: (m) => m.addEventListener('downloadprogress', (e) => { state[l] = Math.round(e.loaded * 100) + '%'; show(l); }) });
  LanguageDetector.create().catch(() => {});
  show(l);
  try { await job; state[l] = '준비됨'; } catch (e) { state[l] = '받아야 함'; show(); go.textContent = `다시 누르기: ${name(l)}`; return; }
  show();
};
