// 큰 번역기(이 PC 안 문지기 engine/door.py)에게 긴 문장만 다시 부탁하고, 어긋난 답은 버린다. 옮긴 문장은 메모리에만 둔다.
const DOOR = 'http://127.0.0.1:11556';
const EN = new Intl.DisplayNames('en', { type: 'language' });
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const bare = (s) => s.replace(/<\/?a\d+>/g, '');

/** 큰 번역기에 맡길 만큼 긴 문장인가 */
export function isLong(s) {
  const b = bare(s), c = (b.match(CJK) || []).length;
  return b.length <= 1200 && (c >= 16 || (b.length > 45 && b.trim().split(/\s+/).length >= 7));
}

const tags = (s) => (s.match(/<[^<>]*>/g) || []).join('').replace(/\s/g, '').toLowerCase();
const nums = (s) => (bare(s).replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(\.\d+)?/g) || []);
const flat = (s) => bare(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// 대문자로 써도 이름이 아닌 말. 뜻으로 옮기니 번역기마다 달라도 된다
const COMMON = /\b(cookies?|notice|polic(y|ies)|privacy|terms|service|conditions?|use|settings?|preferences?|cent(er|re)|season|pass|battle|account|rights?|agreement|help|support|guide|page|user|data|new|free|sign|log|learn|read|more|start|control|store|shop|home|list|the|your|our|and)\b/i;
/** 원문에 나오는 이름(이어진 대문자 낱말). 문장 첫 낱말은 이름인지 알 수 없어 뺀다 */
export const names = (s) => [...new Set([...bare(s).matchAll(/(?<=[\p{Ll},;:]\s)\p{Lu}[\p{L}'’-]*\p{Ll}(?:\s\p{Lu}[\p{L}'’-]*\p{Ll}){1,2}/gu)].map((m) => m[0]).filter((n) => !COMMON.test(n)))];

/** 쓸 수 없는 답이면 까닭을, 괜찮으면 '' */
export function wrong(src, ko, small, nameKo = {}) {
  if (!/\p{Script=Hangul}/u.test(ko)) return '한글 아님';
  if (tags(src) !== tags(ko)) return '꼬리표';
  if (/\n/.test(ko)) return '줄바꿈';
  if (/^\s*([-*•·▪]|\d+\.)\s/.test(bare(ko)) && !/^\s*([-*•·▪]|\d+\.)\s/.test(bare(src))) return '글머리표';
  if (/\*\*|`/.test(ko) && !/\*\*|`/.test(src)) return '꾸밈 글자';
  if ((ko.match(CJK) || []).some((c) => !src.includes(c))) return '다른 언어';
  const a = bare(src), b = bare(ko), k = (a.match(CJK) || []).length > a.length * 0.3 ? 2 : 1;
  if (b.length > a.length * 1.6 * k + 10 || b.length < a.length * 0.2 * k) return '길이';
  const have = nums(ko), old = nums(small);
  if (nums(src).some((n) => old.includes(n) && !have.includes(n))) return '숫자';
  for (const n in nameKo) { const w = flat(nameKo[n]); if (w && flat(small).includes(w) && !flat(ko).includes(w) && !flat(ko).includes(flat(n))) return '이름'; }
  return '';
}

// 링크 꼬리표를 건네는 모양 둘(재 보니 하나로는 40개 중 27개·30개만 지켰다)
const SHAPES = [
  [(s) => s.replace(/<(\/?)a(\d+)>/g, '<$1x$2>'), (s) => s.replace(/<(\/?)x(\d+)>/g, '<$1a$2>')],
  [(s) => s.replace(/<a(\d+)>/g, '<a href="$1">').replace(/<\/a\d+>/g, '</a>'), (s) => { const open = []; return s.replace(/<a href="(\d+)">|<\/a>/g, (_, n) => (n ? (open.push(n), `<a${n}>`) : `</a${open.pop()}>`)); }],
];

/** 꼬리표가 빠진 답: 지금 번역의 링크 글을 새 번역에서 찾아 그 자리에 붙인다. 하나라도 못 찾거나 두 곳이면 '' */
export function retag(ko, small) {
  let text = ko.replace(/<[^<>]*>/g, ''), out = '';
  for (const [, n, t] of small.matchAll(/<(a\d+)>(.*?)<\/\1>/g)) {
    const cs = [...t.replace(/\s/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (cs.length < 2) return '';
    const hit = [...text.matchAll(new RegExp(cs.join('\\s*'), 'giu'))];
    if (hit.length !== 1) return '';
    const i = hit[0].index, z = i + hit[0][0].length;
    out += text.slice(0, i) + `<${n}>${text.slice(i, z)}</${n}>`; text = text.slice(z);
  }
  return out + text;
}

/** 부탁하고 거른다. ask(글) → { ko, cut } */
export async function best(src, small, ask, nameKo = {}) {
  let no = '';
  for (const [put, back] of /<a\d/.test(src) ? SHAPES : [[(s) => s, (s) => s]]) {
    const r = await ask(put(src)); if (r.cut) return { no: '길이 제한' };
    const ko = back(r.ko);
    no = wrong(src, ko, small, nameKo);
    if (!no) return { ko };
    if (no !== '꼬리표') return { no };
    const again = retag(ko, small);
    if (again && !wrong(src, again, small, nameKo)) return { ko: again };
  }
  return { no };
}

const memo = new Map(), going = new Map();
export const known = (k) => memo.get(k); // 글 = 옮긴 것, false = 버린 것
export const state = { why: '', last: 0 };      // why: '' 정상 · game · memory · loading · error · none(문지기 없음)
let restUntil = 0;

async function post(path, body) {
  const r = await fetch(DOOR + path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(200000) });
  return [r.status, await r.json()];
}

/** k = 언어 + 줄바꿈 + 원문, small = 지금 번역, small1 = 짧은 말을 지금 번역기로 옮기는 함수 */
export function improve(k, small, small1) {
  if (memo.has(k)) return Promise.resolve({ ko: memo.get(k) || undefined });
  if (Date.now() < restUntil) return Promise.resolve({ rest: state.why });
  if (!going.has(k)) going.set(k, (async () => {
    const i = k.indexOf('\n'), lang = k.slice(0, i), src = k.slice(i + 1);
    const ns = {}; for (const n of names(src)) ns[n] = await small1(n, lang).catch(() => '');
    let r;
    try {
      r = await best(src, small, async (text) => {
        const [code, a] = await post('/tr', { text, lang, name: EN.of(lang) });
        if (code === 400) return { ko: '' };
        if (code !== 200) throw { rest: a.rest || 'error' };
        return a;
      }, ns);
    } catch (e) { state.why = e.rest || (e.name === 'TimeoutError' ? 'error' : 'none'); restUntil = Date.now() + 30000; return { rest: state.why }; }
    state.why = ''; state.last = Date.now();
    if (memo.size > 6000) memo.clear();
    memo.set(k, r.ko || false);
    return r;
  })().finally(() => going.delete(k)));
  return going.get(k);
}
