// 켜짐 상태·단추·메뉴를 맡는다.
import { autoOff } from './hosts.js';

const get = async () => ({ on: false, setup: false, sites: {}, needs: [], ...(await chrome.storage.local.get()) });
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const allowed = (s, host) => s.sites[host] ?? !autoOff(host);

let making;
async function ensureRoom() {
  if (await chrome.offscreen.hasDocument()) return;
  making ||= chrome.offscreen.createDocument({ url: 'off.html', reasons: ['WORKERS'], justification: '이 PC 안에서 번역하고 그림 속 글자를 읽습니다' }).finally(() => { making = null; });
  await making;
  for (let i = 0; i < 40; i++) { if (await chrome.runtime.sendMessage({ t: 'offping' }).catch(() => 0)) return; await new Promise((r) => setTimeout(r, 50)); }
}

async function paint(tab, s) {
  if (!tab?.id) return;
  const host = hostOf(tab.url), rest = s.on && host && !allowed(s, host), k = s.on && !rest ? 'on' : 'off', id = tab.id;
  await Promise.all([
    chrome.action.setIcon({ tabId: id, path: { 16: `icons/${k}16.png`, 32: `icons/${k}32.png` } }),
    chrome.action.setTitle({ tabId: id, title: rest ? '모두 한글: 이 사이트에서는 쉽니다' : `모두 한글: ${s.on ? '켜짐' : '꺼짐'}` }),
    chrome.action.setBadgeText({ tabId: id, text: rest ? '쉼' : '' }),
    chrome.action.setBadgeBackgroundColor({ tabId: id, color: '#100800' }), chrome.action.setBadgeTextColor({ tabId: id, color: '#FFFFFF' })]).catch(() => {});
}

/** 모든 탭에 지금 상태를 알린다. 확장보다 먼저 열린 탭에는 페이지 부분을 넣어 준다 */
async function spread(only) {
  const s = await get();
  if (s.on) await ensureRoom();
  for (const tab of only ? [only] : await chrome.tabs.query({})) {
    counts.delete(tab.id); paint(tab, s);
    if (!/^https?:/.test(tab.url || '')) continue;
    const on = s.on && allowed(s, hostOf(tab.url));
    if (on) await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
    chrome.tabs.sendMessage(tab.id, { t: 'set', on }).catch(() => {});
  }
}

chrome.action.onClicked.addListener(async () => {
  const s = await get();
  if (!s.setup) return chrome.tabs.create({ url: 'setup.html' });
  await chrome.storage.local.set({ on: !s.on });
  await spread();
});

const counts = new Map(); // 탭 → 틀(프레임)마다 못 한 곳 수
async function counted(m, from) {
  const id = from.tab?.id; if (!id) return;
  if (!counts.has(id)) counts.set(id, new Map());
  counts.get(id).set(from.frameId, m);
  let text = 0, img = 0; for (const c of counts.get(id).values()) { text += c.text; img += c.img; }
  const s = await get(), extra = m.needs.filter((l) => !s.needs.includes(l));
  if (extra.length) await chrome.storage.local.set({ needs: [...s.needs, ...extra] });
  const need = m.needs.length;
  await chrome.action.setBadgeText({ tabId: id, text: need ? '준비' : text + img ? String(text + img) : '' }).catch(() => {});
  await chrome.action.setBadgeBackgroundColor({ tabId: id, color: need ? '#D3200A' : '#100800' }).catch(() => {});
  await chrome.action.setTitle({ tabId: id, title: need ? '모두 한글: 새 언어를 준비해야 합니다. 오른쪽 클릭 → 언어 준비' : text + img ? `모두 한글: 켜짐 · 못 한 곳 글 ${text}, 그림 ${img}` : '모두 한글: 켜짐 · 빠진 곳 없음' }).catch(() => {});
}

chrome.runtime.onMessage.addListener((m, from, reply) => {
  if (m.t === 'state') {
    (async () => {
      const s = await get(), host = hostOf(from.tab?.url || from.url), own = hostOf(from.url);
      const on = s.on && allowed(s, host) && (!own || own === host || !autoOff(own));
      if (on) await ensureRoom();
      if (from.frameId === 0) { counts.delete(from.tab.id); paint(from.tab, s); }
      reply({ on });
    })();
    return true;
  }
  if (m.t === 'wake') { ensureRoom().then(() => reply(true)); return true; }
  if (m.t === 'count') counted(m, from);
  if (m.t === 'ready') chrome.storage.local.set({ setup: true, on: true, needs: [] }).then(() => spread()).then(() => reply(true));
  return m.t === 'ready';
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const c = ['action'];
  chrome.contextMenus.create({ id: 'site', title: '이 사이트에서만 켜기·끄기', contexts: c });
  chrome.contextMenus.create({ id: 'mark', title: '못 한 곳 보기', contexts: c });
  chrome.contextMenus.create({ id: 'setup', title: '언어 준비', contexts: c });
  if (reason === 'install') chrome.tabs.create({ url: 'setup.html' });
  else spread();
});
chrome.contextMenus.onClicked.addListener(async ({ menuItemId }, tab) => {
  if (menuItemId === 'setup') return chrome.tabs.create({ url: 'setup.html' });
  if (menuItemId === 'mark') return chrome.tabs.sendMessage(tab.id, { t: 'mark' }).catch(() => {});
  const s = await get(), host = hostOf(tab.url); if (!host) return;
  const v = !allowed(s, host);
  await chrome.storage.local.set({ sites: { ...s.sites, [host]: v }, ...(v ? { on: true } : {}) });
  await spread(v && !s.on ? undefined : tab);
});
chrome.tabs.onRemoved.addListener((id) => counts.delete(id));
