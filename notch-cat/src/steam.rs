//! 스팀 무료 쪽(쪽 번호 11, 2026-12-12): 스팀에서 공짜로 받거나 해 볼 수 있는 것을 1시간마다 모아 보여 주고,
//! 새로 생기면 노치 알림으로 알린다.
//! - 영구 소장: 스팀 상점 검색 '할인 중 + 무료'(100% 할인) → 받으면 계정에 남는다. DLC 는 목록에만(알림 없음).
//! - 무료 주말: 스팀 상점 데이터의 free_weekend(시작·끝 시각). 후보는 상점 첫 화면·추천 칸·그 게임 페이지에서 찾는다.
//! - 키 배포: GamerPower(외부 사이트 배포 키). 체험(플레이테스트·오픈 베타)은 2026-12-20 사용자 요청으로 뺐다.
//! - 에픽 무료·예정(2026-12-18): 에픽 공식 freeGamesPromotions. 예정은 목록에만. GOG·스토브 무료: GamerPower 전체 목록에서 가른다.
//! 받는 길은 curl.exe(숙소 쪽과 같다). 마지막 확인 시각을 화면에 띄우고, 3시간 넘게 못 받으면 주황으로 바뀐다.

use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Keep,
    Epic,
    Gog,
    Ubi,
    Stove,
    Weekend,
    Key,
    EpicNext,
    Dlc,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::Keep => "스팀 소장",
            Kind::Epic => "에픽 무료",
            Kind::Gog => "GOG 무료",
            Kind::Ubi => "유비 무료",
            Kind::Stove => "스토브 무료",
            Kind::Weekend => "스팀 주말",
            Kind::Key => "스팀 키",
            Kind::EpicNext => "에픽 예정",
            Kind::Dlc => "스팀 DLC",
        }
    }
    /// 알림 없이 목록에만(DLC·아직 안 열린 에픽)
    pub fn quiet(self) -> bool {
        matches!(self, Kind::Dlc | Kind::EpicNext)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub kind: Kind,
    pub name: String,
    pub url: String,
    pub until: String,
    pub key: String, // 알림을 한 번만 띄우려고 기억하는 이름표
}

#[derive(Default)]
pub struct State {
    pub items: Vec<Item>,
    pub ok_ms: i64,      // 마지막으로 받아 온 시각(0 = 아직)
    pub err: String,     // 못 받은 곳
    pub busy: bool,
}

pub type Shared = Arc<Mutex<State>>;
pub type Poke = mpsc::Sender<()>;

pub fn shared() -> Shared {
    Arc::new(Mutex::new(State::default()))
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// 누를 수 있는 주소는 스팀 상점·에픽 상점·GamerPower·에일리언웨어 아레나만
pub fn safe_url(u: &str) -> bool {
    u.starts_with("https://store.steampowered.com/") || u.starts_with("https://www.gamerpower.com/") || u.starts_with("https://store.epicgames.com/") || u.starts_with("https://www.alienwarearena.com/")
}

/// 줄을 눌렀을 때 열 주소: 그 가게 프로그램이 깔려 있으면 프로그램, 아니면 브라우저.
/// 스팀 키는 키를 나눠 주는 사이트에서 받아야 해서 늘 브라우저다.
pub fn open_target(it: &Item) -> String {
    if it.kind == Kind::Stove && stove_installed() {
        // 스토브는 게임 번호를 줘도 그 페이지로 안 간다(2026-12-26, dest=번호·game_id·packagehome 시험) → 상점 첫 화면
        return "sgup://util/move?dest=indiemain".into();
    }
    client_url(&it.url).unwrap_or_else(|| it.url.clone())
}

/// 스팀·에픽 프로그램이 깔려 있으면(주소 등록) 상점 주소를 그 프로그램 안에서 연다. 없으면 None(브라우저로).
pub fn client_url(u: &str) -> Option<String> {
    if let Some(p) = u.strip_prefix("https://store.epicgames.com/") {
        return epic_installed().then(|| epic_url(p));
    }
    // steam://openurl 은 지금 스팀에서 창만 띄우고 페이지는 안 바꾼다(2026-12-12 확인) → 게임은 steam://store/번호
    let id = u.strip_prefix("https://store.steampowered.com/app/").and_then(digits_at)?;
    steam_installed().then(|| format!("steam://store/{id}"))
}
/// 에픽 상점 주소의 뒷부분 → 에픽 프로그램 주소. 게임 페이지(ko/p/이름)는 그 페이지까지 간다(2026-12-26 두 게임으로 확인).
/// 무료 게임 모음(ko/free-games, 이름 안 열린 예정 게임)은 프로그램 창만 뜨고 페이지는 안 바뀐다.
fn epic_url(path: &str) -> String {
    format!("com.epicgames.launcher://store/{path}")
}
fn steam_installed() -> bool {
    has_command(windows::core::w!("steam\\Shell\\Open\\Command"))
}
fn epic_installed() -> bool {
    has_command(windows::core::w!("com.epicgames.launcher\\shell\\open\\command"))
}
fn stove_installed() -> bool {
    has_command(windows::core::w!("sgup\\shell\\open\\command"))
}
fn has_command(key: windows::core::PCWSTR) -> bool {
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CLASSES_ROOT, RRF_RT_REG_SZ};
    let mut n = 0u32;
    unsafe { RegGetValueW(HKEY_CLASSES_ROOT, key, None, RRF_RT_REG_SZ, None, None, Some(&mut n)).is_ok() && n > 2 }
}

// ── 날짜 ──
fn civil(day: i64) -> (i64, u32, u32) {
    let z = day + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m, d)
}
/// 유닉스 초 → "12월 15일 03:00"(한국 시각)
pub fn kst(secs: i64) -> String {
    let m = secs.div_euclid(60) + 540;
    let (_, mo, d) = civil(m.div_euclid(1440));
    let min = m.rem_euclid(1440);
    format!("{mo}월 {d}일 {:02}:{:02}", min / 60, min % 60)
}
/// 유닉스 밀리초 → "14:05"(한국 시각)
pub fn hm(ms: i64) -> String {
    let min = (ms.div_euclid(60_000) + 540).rem_euclid(1440);
    format!("{:02}:{:02}", min / 60, min % 60)
}

// ── 글 다듬기 ──
fn unhtml(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&").trim().to_string()
}
fn between<'a>(h: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = h.find(a)? + a.len();
    let j = h[i..].find(b)?;
    Some(&h[i..i + j])
}
fn digits_at(s: &str) -> Option<i64> {
    let d: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    d.parse().ok()
}
fn name_key(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// 스팀 검색(json=1) → (번호, 이름, 꾸러미인가)
pub fn parse_search(raw: &str) -> Vec<(u64, String, bool)> {
    let v: Value = serde_json::from_str(raw).unwrap_or_default();
    let mut out = Vec::new();
    for it in v["items"].as_array().into_iter().flatten() {
        let (name, logo) = (it["name"].as_str().unwrap_or("").trim(), it["logo"].as_str().unwrap_or(""));
        let found = ["/apps/", "/subs/"].iter().find_map(|k| logo.find(k).and_then(|i| digits_at(&logo[i + k.len()..])).map(|n| (n as u64, *k == "/subs/")));
        if let (Some((id, sub)), false) = (found, name.is_empty()) {
            out.push((id, name.to_string(), sub));
        }
    }
    out
}

/// appdetails(price_overview) → 지금 100% 할인인가. 스팀 검색 '할인 중+무료'가 80% 할인 게임도 섞어 준다(2026-12-18 Train Simulator Classic).
/// 가격 칸이 없으면(원래 무료·응답 이상) 버리지 않는다.
pub fn fully_free(raw: &str, appid: u64) -> bool {
    let v: Value = serde_json::from_str(raw).unwrap_or_default();
    match v[appid.to_string()]["data"]["price_overview"]["discount_percent"].as_u64() {
        Some(p) => p >= 100,
        None => true,
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AppInfo {
    pub name: String,
    pub dlc: bool,
    pub until: String,                 // 할인 끝(스팀이 적어 준 글 그대로, 연도는 뺀다)
    pub weekend: Option<(i64, i64)>,   // 무료 주말 시작·끝(유닉스 초)
    pub more: Vec<u64>,                // 이 페이지에 보이는 다른 무료 주말 게임
}

/// 게임 상점 페이지 → 정보
pub fn parse_app(h: &str, appid: u64) -> AppInfo {
    let name = between(h, "class=\"apphub_AppName\">", "<").map(unhtml).unwrap_or_default();
    let until = between(h, "discount_countdown\">", "<")
        .map(|s| unhtml(s.rsplit(':').next().unwrap_or(s)))
        .map(|s| match s.find("년 ") { Some(i) if i <= 6 => s[i + "년 ".len()..].to_string(), _ => s })
        .unwrap_or_default();
    let mut weekend = None;
    if h.contains(&format!("game_area_purchase_section_free_{appid}\"")) {
        if let Some(i) = h.find("free_weekend&quot;:{&quot;start_time&quot;:") {
            let rest = &h[i + "free_weekend&quot;:{&quot;start_time&quot;:".len()..];
            let s = digits_at(rest);
            let e = rest.find("&quot;end_time&quot;:").and_then(|j| digits_at(&rest[j + "&quot;end_time&quot;:".len()..]));
            if let (Some(s), Some(e)) = (s, e) {
                weekend = Some((s, e));
            }
        }
    }
    AppInfo { name, dlc: h.contains("game_area_dlc_bubble"), until, weekend, more: weekend_ids(h).into_iter().filter(|n| *n != appid).collect() }
}

/// 페이지 안 상품 자료에서 "free_weekend":true 인 게임 번호를 찾는다("1169040":{"name":… ,"free_weekend":true)
pub fn weekend_ids(h: &str) -> Vec<u64> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = h[from..].find("\"free_weekend\":true") {
        let at = from + i;
        let lo = at.saturating_sub(6000);
        let lo = (lo..at).find(|k| h.is_char_boundary(*k)).unwrap_or(at);
        if let Some(j) = h[lo..at].rfind("\":{\"name\":\"") {
            let head = &h[lo..lo + j];
            let d: String = head.chars().rev().take_while(|c| c.is_ascii_digit()).collect::<Vec<_>>().into_iter().rev().collect();
            if let Ok(n) = d.parse::<u64>() {
                if !out.contains(&n) {
                    out.push(n);
                }
            }
        }
        from = at + 1;
    }
    out
}

/// 추천 칸(featuredcategories) 중 '무료'가 들어간 스포트라이트의 게임 번호
pub fn parse_spotlights(raw: &str) -> Vec<u64> {
    let v: Value = serde_json::from_str(raw).unwrap_or_default();
    let mut out = Vec::new();
    for (_, c) in v.as_object().into_iter().flatten() {
        for it in c["items"].as_array().into_iter().flatten() {
            let (name, url) = (it["name"].as_str().unwrap_or(""), it["url"].as_str().unwrap_or(""));
            if name.contains("무료") || name.to_lowercase().contains("free") {
                if let Some(n) = url.find("/app/").and_then(|i| digits_at(&url[i + 5..])) {
                    out.push(n as u64);
                }
            }
        }
    }
    out
}

/// "2026-12-18T16:00:00.000Z" → 유닉스 초
fn iso_secs(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[10] != b'T' {
        return None;
    }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    Some(crate::gcal::days(n(0, 4)? as i32, n(5, 7)? as u32, n(8, 10)? as u32) * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?)
}

/// 에픽 공식 무료 목록(freeGamesPromotions) → 지금 무료(에픽 무료)·곧 무료(에픽 예정).
/// 할인율 0 = 0원에 판다는 뜻(에픽 형식). '미스터리 게임'은 이름이 열릴 때까지 무료 게임 페이지로 보낸다.
pub fn parse_epic(raw: &str, now_s: i64) -> Vec<Item> {
    let v: Value = serde_json::from_str(raw).unwrap_or_default();
    let mut out = Vec::new();
    for e in v["data"]["Catalog"]["searchStore"]["elements"].as_array().into_iter().flatten() {
        let name = e["title"].as_str().unwrap_or("").trim().to_string();
        let slug = e["productSlug"].as_str().filter(|s| !s.is_empty() && !s.starts_with('[')).map(|s| s.trim_end_matches("/home").to_string());
        let url = slug.map(|s| format!("https://store.epicgames.com/ko/p/{s}")).unwrap_or_else(|| "https://store.epicgames.com/ko/free-games".into());
        let p = &e["promotions"];
        for (field, now) in [("promotionalOffers", true), ("upcomingPromotionalOffers", false)] {
            for o in p[field].as_array().into_iter().flatten().flat_map(|g| g["promotionalOffers"].as_array().into_iter().flatten()) {
                if o["discountSetting"]["discountPercentage"].as_i64() != Some(0) {
                    continue; // 할인일 뿐 무료가 아님
                }
                let (Some(s), Some(t)) = (o["startDate"].as_str().and_then(iso_secs), o["endDate"].as_str().and_then(iso_secs)) else { continue };
                if t <= now_s || name.is_empty() {
                    continue;
                }
                let live = now && s <= now_s;
                let until = if live { format!("{}까지", kst(t)) } else { format!("{}부터", kst(s)) };
                let id = e["id"].as_str().unwrap_or("");
                out.push(Item { kind: if live { Kind::Epic } else { Kind::EpicNext }, name: name.clone(), url: url.clone(), until, key: format!("epic:{id}:{s}") });
            }
        }
    }
    out
}

/// GamerPower → 스팀 키 배포(Game), GOG·스토브 무료(Game). DLC 는 오래된 것이 많아 뺀다.
/// 에픽은 공식 목록으로 따로 받는다(GamerPower 의 에픽 항목은 휴대폰·코드 배포가 섞인다).
pub fn parse_gamerpower(raw: &str, now_s: i64) -> Vec<Item> {
    let v: Value = serde_json::from_str(raw).unwrap_or_default();
    let mut out = Vec::new();
    for g in v.as_array().into_iter().flatten() {
        let plat = g["platforms"].as_str().unwrap_or("");
        let title = g["title"].as_str().unwrap_or("");
        let kind = match g["type"].as_str().unwrap_or("") {
            _ if plat.contains("Steam") => match g["type"].as_str().unwrap_or("") {
                "Game" => Kind::Key,
                _ => continue,
            },
            "Game" if plat.contains("GOG") => Kind::Gog,
            "Game" if plat.contains("Ubisoft") || title.contains("(Ubisoft") => Kind::Ubi,
            "Game" if title.contains("(Stove)") => Kind::Stove,
            _ => continue,
        };
        let end = g["end_date"].as_str().unwrap_or("N/A");
        let mut until = String::new();
        if end.len() >= 10 && end.as_bytes()[4] == b'-' {
            let (y, m, d) = (end[0..4].parse().unwrap_or(0), end[5..7].parse().unwrap_or(0), end[8..10].parse().unwrap_or(0));
            if crate::gcal::days(y, m, d) * 86_400 + 86_399 < now_s - 9 * 3600 {
                continue; // 끝난 배포
            }
            until = format!("{m}월 {d}일까지");
        }
        let mut name = title.trim().to_string();
        for tail in [" (Steam) Key Giveaway", " Steam Key Giveaway", " (Steam) Giveaway", " Steam Giveaway", " (GOG) Giveaway", " GOG Giveaway", " (Ubisoft Connect) Giveaway", " (Ubisoft) Giveaway", " (Stove) Giveaway", " Key Giveaway", " Giveaway"] {
            if let Some(s) = name.strip_suffix(tail) {
                name = s.trim().to_string();
                break;
            }
        }
        let url = g["open_giveaway_url"].as_str().unwrap_or("").to_string();
        if name.is_empty() || !safe_url(&url) {
            continue;
        }
        out.push(Item { kind, name, url, until, key: format!("gp:{}", g["id"]) });
    }
    out
}

/// 에일리언웨어 아레나 목록(`data` 칸에 15개씩) → 게임 본편 키 배포만 (번호, 이름, 주소).
/// 본편은 제목이 늘 '… Steam Game Key Giveaway' 다. 체험(Playtest)·꾸러미(Pack)·DLC 는 여기서 빠진다.
pub fn parse_aw(raw: &str) -> Option<Vec<(u64, String, String)>> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let all = v["data"].as_array().filter(|a| !a.is_empty())?; // 비었으면 형식이 바뀐 것 — 조용히 0건으로 두지 않는다
    let mut out = Vec::new();
    for g in all {
        let (Some(id), Some(t), Some(u)) = (g["id"].as_u64(), g["title"].as_str(), g["url"].as_str()) else { continue };
        let Some(name) = t.trim().strip_suffix(" Game Key Giveaway") else { continue };
        let name = name.strip_suffix(" Steam").unwrap_or(name).trim();
        if !name.is_empty() && u.starts_with("/ucf/show/") {
            out.push((id, name.to_string(), format!("https://www.alienwarearena.com{u}")));
        }
    }
    Some(out)
}
/// 배포 페이지의 countryKeys → 한국에 남은 키 (필요 등급, 개수). 다 나갔으면 Some(None), 형식이 바뀌었으면 None.
pub fn aw_keys(h: &str) -> Option<Option<(u32, i64)>> {
    let at = h.find("countryKeys ")?;
    let j = &h[at..];
    let j = &j[j.find('=')? + 1..];
    let v: Value = serde_json::from_str(j[..j.find(';')?].trim()).ok()?;
    let mut best: Option<(u32, i64)> = None;
    for (t, n) in v["KR"].as_object().into_iter().flatten() {
        if let (Ok(t), Some(n)) = (t.parse::<u32>(), n.as_i64()) {
            if n > 0 && best.map_or(true, |b| t < b.0) {
                best = Some((t, n));
            }
        }
    }
    Some(best)
}

/// 받아 온 것들을 한 목록으로: 종류 순, 같은 이름은 스팀 쪽을 남긴다
pub fn merge(mut steam: Vec<Item>, gp: Vec<Item>) -> Vec<Item> {
    let names: HashSet<String> = steam.iter().map(|i| name_key(&i.name)).collect();
    steam.extend(gp.into_iter().filter(|g| { let k = name_key(&g.name); !names.iter().any(|n| !n.is_empty() && (k.contains(n.as_str()) || n.contains(k.as_str()))) }));
    steam.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));
    steam
}

/// 알림을 띄울 새 항목(DLC 는 목록에만)
pub fn fresh<'a>(items: &'a [Item], seen: &HashSet<String>) -> Vec<&'a Item> {
    items.iter().filter(|i| !i.kind.quiet() && !seen.contains(&i.key)).collect()
}

// ── 받기 ──
/// 학교 망은 스팀 상점·GamerPower 연결을 끊는다(2026-12-14, schannel handshake) → 연결이 안 되면(000) Cloudflare 중계로.
fn get(url: &str) -> Result<String, String> {
    match get_once(url) {
        Err(e) if e == "HTTP 000" => get_once(&format!("https://jjk-app.distributionjn.workers.dev/steam?u={}", enc(url))),
        r => r,
    }
}

fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn get_once(url: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let o = std::process::Command::new("curl.exe")
        .args(["-s", "-L", "-m", "25", "-A", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) notch-cat", "-H", "Cookie: birthtime=0; wants_mature_content=1; lastagecheckage=1-0-1990", "-w", "\n%{http_code}", url])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|_| "curl 실행 실패".to_string())?;
    let t = String::from_utf8_lossy(&o.stdout).into_owned();
    let (body, code) = t.rsplit_once('\n').ok_or("응답 없음")?;
    if code.trim() != "200" {
        return Err(format!("HTTP {}", code.trim()));
    }
    Ok(body.to_string())
}

const STORE: &str = "https://store.steampowered.com";
const Q: &str = "cc=kr&l=koreana";

struct Cache {
    apps: HashMap<u64, (Instant, AppInfo)>,
}
impl Cache {
    fn app(&mut self, id: u64) -> Option<AppInfo> {
        if let Some((t, a)) = self.apps.get(&id) {
            if t.elapsed() < Duration::from_secs(6 * 3600) {
                return Some(a.clone());
            }
        }
        let h = get(&format!("{STORE}/app/{id}/?{Q}")).ok()?;
        let a = parse_app(&h, id);
        self.apps.insert(id, (Instant::now(), a.clone()));
        std::thread::sleep(Duration::from_millis(400)); // 상점에 몰아서 요청하지 않는다
        Some(a)
    }
}

/// 한 바퀴: (목록, 못 받은 곳)
fn round(c: &mut Cache) -> (Vec<Item>, Vec<&'static str>, bool) {
    let now_s = now_ms() / 1000;
    let mut errs = Vec::new();
    let mut steam = Vec::new();
    let mut any = false;
    // 영구 소장(100% 할인)
    match get(&format!("{STORE}/search/results/?maxprice=free&specials=1&json=1&{Q}")) {
        Ok(raw) => {
            any = true;
            for (id, name, sub) in parse_search(&raw) {
                if !sub {
                    if let Ok(p) = get(&format!("{STORE}/api/appdetails?appids={id}&cc=kr&filters=price_overview")) {
                        if !fully_free(&p, id) {
                            crate::log(&format!("steam: {name}({id}) 은 100% 할인이 아니라 뺌"));
                            continue;
                        }
                    }
                }
                let (url, info) = if sub { (format!("{STORE}/sub/{id}/"), AppInfo::default()) } else { (format!("{STORE}/app/{id}/"), c.app(id).unwrap_or_default()) };
                let until = if info.until.is_empty() { String::new() } else { format!("{}까지", info.until) };
                steam.push(Item { kind: if info.dlc { Kind::Dlc } else { Kind::Keep }, name, url, until, key: format!("keep:{id}") });
            }
        }
        Err(e) => {
            crate::log(&format!("steam: 할인 검색 {e}"));
            errs.push("스팀 할인");
        }
    }
    // 무료 주말 후보
    let mut cand: Vec<u64> = Vec::new();
    match get(&format!("{STORE}/api/featuredcategories?{Q}")) {
        Ok(raw) => cand.extend(parse_spotlights(&raw)),
        Err(e) => crate::log(&format!("steam: 추천 칸 {e}")),
    }
    match get(&format!("{STORE}/?{Q}")) {
        Ok(h) => {
            any = true;
            cand.extend(weekend_ids(&h));
        }
        Err(e) => {
            crate::log(&format!("steam: 첫 화면 {e}"));
            errs.push("스팀 무료 주말");
        }
    }
    let mut done = HashSet::new();
    let mut k = 0;
    while k < cand.len() && done.len() < 12 {
        let id = cand[k];
        k += 1;
        if !done.insert(id) {
            continue;
        }
        let Some(a) = c.app(id) else { continue };
        cand.extend(a.more.iter().copied());
        if let Some((s, e)) = a.weekend.filter(|w| w.1 > now_s) {
            let until = if s > now_s { format!("{}부터", kst(s)) } else { format!("{}까지", kst(e)) };
            let name = if a.name.is_empty() { format!("게임 {id}") } else { a.name.clone() };
            steam.push(Item { kind: Kind::Weekend, name, url: format!("{STORE}/app/{id}/"), until, key: format!("wk:{id}:{e}") });
        }
    }
    // 에픽 무료(공식 목록)
    match get("https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=ko&country=KR&allowCountries=KR") {
        Ok(raw) => {
            any = true;
            steam.extend(parse_epic(&raw, now_s));
        }
        Err(e) => {
            crate::log(&format!("steam: 에픽 {e}"));
            errs.push("에픽");
        }
    }
    // 에일리언웨어 아레나 키 배포(2026-12-26): GamerPower 가 Machinarium 같은 본편을 빠뜨려 원본에서 직접 받는다.
    let mut aw_bad = false;
    for page in ["", "/2"] {
        match get(&format!("https://www.alienwarearena.com/esi/featured-tile-data/Giveaway{page}")).and_then(|r| parse_aw(&r).ok_or("목록 형식이 다름".into())) {
            Ok(list) => {
                any = true;
                for (id, name, url) in list {
                    match get(&url).and_then(|h| aw_keys(&h).ok_or("키 수 형식이 다름".into())) {
                        Ok(Some((tier, n))) => {
                            let until = if tier > 1 { format!("키 {n}개 · 등급 {tier}↑") } else { format!("키 {n}개 남음") };
                            steam.push(Item { kind: Kind::Key, name, url, until, key: format!("aw:{id}") });
                        }
                        Ok(None) => {} // 한국 키가 다 나감
                        Err(e) => {
                            crate::log(&format!("steam: 에일리언웨어 {id} {e}"));
                            aw_bad = true;
                        }
                    }
                    std::thread::sleep(Duration::from_millis(300));
                }
            }
            Err(e) => {
                crate::log(&format!("steam: 에일리언웨어 목록 {e}"));
                aw_bad = true;
            }
        }
    }
    if aw_bad {
        errs.push("에일리언웨어");
    }
    // 스팀 키 배포·체험, GOG·스토브 무료(플랫폼은 parse_gamerpower 가 가른다)
    let gp = match get("https://www.gamerpower.com/api/giveaways") {
        Ok(raw) => {
            any = true;
            parse_gamerpower(&raw, now_s)
        }
        Err(e) => {
            crate::log(&format!("steam: GamerPower {e}"));
            errs.push("GamerPower");
            Vec::new()
        }
    };
    (merge(steam, gp), errs, any)
}

pub fn spawn(state: Shared, notes: Arc<Mutex<crate::notif::Note>>) -> Poke {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        // 화면 시험은 실서비스에 요청하지 않는다(NOTCH_CAT_STEAM_LIVE 면 받는다)
        if std::env::var_os("NOTCH_CAT_STEAM_LIVE").is_none() && (std::env::var_os("NOTCH_CAT_TEST").is_some() || std::env::var_os("NOTCH_CAT_SHOT").is_some()) {
            return;
        }
        let seen_file = crate::data_dir().join("steam-seen.txt");
        let mut cache = Cache { apps: HashMap::new() };
        std::thread::sleep(Duration::from_secs(20)); // 켜자마자 몰리지 않게
        loop {
            state.lock().unwrap().busy = true;
            let (items, errs, any) = round(&mut cache);
            {
                let mut s = state.lock().unwrap();
                s.busy = false;
                s.err = errs.join(", ");
                if any {
                    // 일부만 못 받았으면 그쪽 예전 항목은 남긴다
                    let mut keep: Vec<Item> = Vec::new();
                    if errs.contains(&"GamerPower") {
                        keep.extend(s.items.iter().filter(|i| i.key.starts_with("gp:")).cloned());
                    }
                    if errs.contains(&"에일리언웨어") {
                        keep.extend(s.items.iter().filter(|i| i.key.starts_with("aw:") && !items.iter().any(|n| n.key == i.key)).cloned());
                    }
                    if errs.contains(&"에픽") {
                        keep.extend(s.items.iter().filter(|i| matches!(i.kind, Kind::Epic | Kind::EpicNext)).cloned());
                    }
                    if errs.contains(&"스팀 할인") {
                        keep.extend(s.items.iter().filter(|i| matches!(i.kind, Kind::Keep | Kind::Dlc)).cloned());
                    }
                    let mut all = items.clone();
                    all.extend(keep);
                    all.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.name.cmp(&b.name)));
                    s.items = all;
                    s.ok_ms = now_ms();
                }
            }
            crate::log(&format!("steam: {}개 · 못 받음 [{}]", items.len(), errs.join(", ")));
            if any && !crate::hotel::quiet(crate::hotel::now().1) {
                let mut seen: HashSet<String> = std::fs::read_to_string(&seen_file).unwrap_or_default().lines().map(str::to_string).collect();
                let new: Vec<Item> = fresh(&items, &seen).into_iter().cloned().collect();
                for (n, it) in new.iter().enumerate() {
                    if n == 4 {
                        let mut nt = notes.lock().unwrap();
                        nt.ver += 1;
                        nt.app = "무료 게임".into();
                        nt.title = format!("외 {}개 더", new.len() - 4);
                        nt.body = "노치의 '무료 게임' 쪽에서 보세요".into();
                        nt.icon = None;
                        break;
                    }
                    {
                        let mut nt = notes.lock().unwrap();
                        nt.ver += 1;
                        nt.app = format!("무료 게임 · {}", it.kind.label());
                        nt.title = it.name.clone();
                        nt.body = if it.until.is_empty() { "노치의 '무료 게임' 쪽에서 눌러 받기".into() } else { it.until.clone() };
                        nt.icon = None;
                    }
                    std::thread::sleep(Duration::from_secs(6));
                }
                seen.extend(items.iter().map(|i| i.key.clone()));
                // 지금 목록 + 최근 것만 남겨 파일이 끝없이 커지지 않게
                let mut keep: Vec<String> = seen.into_iter().collect();
                keep.sort();
                if keep.len() > 2000 {
                    let now: HashSet<&String> = items.iter().map(|i| &i.key).collect();
                    keep.retain(|k| now.contains(k));
                }
                let _ = std::fs::write(&seen_file, keep.join("\n"));
            }
            let _ = rx.recv_timeout(Duration::from_secs(3600));
            while rx.try_recv().is_ok() {}
        }
    });
    tx
}

#[cfg(test)]
mod tests {
    // 실제 망에서 한 바퀴(학교 망이면 중계로 가는지): cargo test --release steam_round_live -- --ignored --nocapture
    #[test]
    #[ignore]
    fn steam_round_live() {
        let (items, errs, _) = super::round(&mut super::Cache { apps: Default::default() });
        for i in &items {
            println!("{} | {} | {} | {}", i.kind.label(), i.name, i.until, super::open_target(i));
        }
        println!("{}개, 못 받은 곳 {:?}", items.len(), errs);
        assert!(errs.is_empty() && !items.is_empty());
    }

    use super::*;

    #[test]
    fn client_url_only_for_store() {
        assert_eq!(client_url("https://www.gamerpower.com/open/x"), None);
        assert_eq!(client_url("https://store.steampowered.com/sub/12345/"), None); // 꾸러미는 브라우저로
        if steam_installed() {
            assert_eq!(client_url("https://store.steampowered.com/app/1623730/").as_deref(), Some("steam://store/1623730"));
        }
        assert_eq!(epic_url("ko/p/deathloop"), "com.epicgames.launcher://store/ko/p/deathloop");
        assert_eq!(client_url("https://store.epicgames.com/ko/p/deathloop").is_some(), epic_installed()); // 안 깔린 PC 는 브라우저로
        println!("steam_installed={} epic_installed={}", steam_installed(), epic_installed());
    }

    #[test]
    fn rows_name_the_store_and_open_its_program() {
        let it = |kind, url: &str| Item { kind, name: "x".into(), url: url.into(), until: String::new(), key: "k".into() };
        for k in [Kind::Keep, Kind::Weekend, Kind::Key, Kind::Dlc] {
            assert!(k.label().starts_with("스팀"), "{}", k.label());
        }
        let web = "https://www.gamerpower.com/open/x";
        assert_eq!(open_target(&it(Kind::Stove, web)), if stove_installed() { "sgup://util/move?dest=indiemain" } else { web });
        assert_eq!(open_target(&it(Kind::Key, web)), web); // 키는 사이트에서 받는다
        assert_eq!(open_target(&it(Kind::Gog, web)), web);
        if steam_installed() {
            assert_eq!(open_target(&it(Kind::Dlc, "https://store.steampowered.com/app/24010/")), "steam://store/24010");
        }
        println!("stove_installed={}", stove_installed());
    }

    #[test]
    fn alienware_games_only_with_korean_keys() {
        let one = r#"{"id":2176523,"title":"Aimlabs 30 Day Trial Key Giveaway","data":[{"id":2176902,"title":"Machinarium Steam Game Key Giveaway","url":"/ucf/show/2176902/x"},{"id":1,"title":"DUNK Closed Playtest Key Giveaway","url":"/ucf/show/1/x"},{"id":2,"title":"World of Warships Alienware Flag Pack Key Giveaway","url":"/ucf/show/2/x"}]}"#;
        let want = vec![(2176902, "Machinarium".to_string(), "https://www.alienwarearena.com/ucf/show/2176902/x".to_string())];
        assert_eq!(parse_aw(one), Some(want));
        assert_eq!(parse_aw(r#"{"data":[]}"#), None);
        assert_eq!(parse_aw("<html>"), None);
        assert_eq!(aw_keys(r#"var countryKeys           = {"JP":{"1":9},"KR":{"3":5,"1":1182}};"#), Some(Some((1, 1182))));
        assert_eq!(aw_keys(r#"var countryKeys           = {"JP":{"1":9},"KR":[]};"#), Some(None)); // 다 나감
        assert_eq!(aw_keys("<html>"), None);
        assert!(safe_url("https://www.alienwarearena.com/ucf/show/1") && client_url("https://www.alienwarearena.com/ucf/show/1").is_none());
    }

    #[test]
    fn search_reads_app_and_sub_ids() {
        let raw = r#"{"desc":"","items":[{"name":"Edge of Memories - Legacy Costume Pack","logo":"https:\/\/shared.fastly.steamstatic.com\/store_item_assets\/steam\/apps\/3896600\/5d96\/capsule_sm_120.jpg?t=1"},{"name":"Pack","logo":"https:\/\/x\/steam\/subs\/12345\/a.jpg"}]}"#;
        assert_eq!(parse_search(raw), vec![(3896600, "Edge of Memories - Legacy Costume Pack".into(), false), (12345, "Pack".into(), true)]);
    }

    #[test]
    fn app_page_free_weekend_and_dlc() {
        let h = r#"<div id="appHubAppName" class="apphub_AppName">Palworld / 팰월드</div>
        &quot;free_weekend&quot;:{&quot;start_time&quot;:1796925600,&quot;end_time&quot;:1797271200,&quot;text&quot;:null}
        <h2 id="game_area_purchase_section_free_1623730" class="title">
        "2399830":{"name":"Other","os_windows":true,"free_weekend":true,"free_weekend_status":"x"}"#;
        let a = parse_app(h, 1623730);
        assert_eq!(a.name, "Palworld / 팰월드");
        assert_eq!(a.weekend, Some((1796925600, 1797271200)));
        assert!(!a.dlc);
        assert_eq!(a.more, vec![2399830]);
        assert_eq!(kst(1797271200), "12월 15일 03:00"); // 태평양 14일 10시 = 한국 15일 03시
        // 무료 칸이 이 게임 것이 아니면 무료 주말로 보지 않는다
        assert_eq!(parse_app(h, 1).weekend, None);
        let d = parse_app(r#"<div class="game_area_dlc_bubble"><div class="discount_countdown">특별 할인! 종료일: 2026년 12월 17일</div>"#, 5);
        assert!(d.dlc);
        assert_eq!(d.until, "12월 17일");
    }

    #[test]
    fn only_100pct_off_is_kept() {
        assert!(!fully_free(r#"{"24010":{"success":true,"data":{"price_overview":{"final":640000,"discount_percent":80}}}}"#, 24010));
        assert!(fully_free(r#"{"4680240":{"success":true,"data":{"price_overview":{"final":655000,"discount_percent":100,"final_formatted":"Free"}}}}"#, 4680240));
        assert!(fully_free(r#"{"222621":{"success":true,"data":[]}}"#, 222621));
    }

    #[test]
    fn gamerpower_keeps_games_drops_tests_dlc_and_expired() {
        let raw = r#"[{"id":1,"type":"Game","platforms":"PC, Steam","title":"Dwarven Realms (Steam) Key Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/x"},
        {"id":2,"type":"DLC","platforms":"PC, Steam","title":"Pack Steam Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/y"},
        {"id":3,"type":"Early Access","platforms":"PC, Steam","title":"Zero King (Beta) Steam Key Giveaway","end_date":"2026-12-29 23:59:00","open_giveaway_url":"https://www.gamerpower.com/open/z"},
        {"id":4,"type":"Game","platforms":"PC, Steam","title":"Old Steam Giveaway","end_date":"2020-05-31 23:59:00","open_giveaway_url":"https://www.gamerpower.com/open/o"},
        {"id":5,"type":"Game","platforms":"PC, Steam","title":"Evil","end_date":"N/A","open_giveaway_url":"https://evil.example/"},
        {"id":6,"type":"Game","platforms":"PC","title":"TTPK (Stove) Giveaway","end_date":"2026-12-22 23:59:00","open_giveaway_url":"https://www.gamerpower.com/open/s"},
        {"id":7,"type":"Game","platforms":"PC, GOG","title":"Big Game (GOG) Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/g"},
        {"id":8,"type":"Game","platforms":"PC, Epic Games Store","title":"Bunnyhop (Epic Games) Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/e"},
        {"id":9,"type":"Game","platforms":"PC, Itch.io, DRM-Free","title":"Rulebound (itch.io) Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/i"},
        {"id":10,"type":"Game","platforms":"PC, Ubisoft","title":"Far Cry 3 (Ubisoft Connect) Giveaway","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/u"}]"#;
        let now = crate::gcal::days(2026, 12, 12) * 86_400;
        let v = parse_gamerpower(raw, now);
        assert_eq!(v.iter().map(|i| (i.kind, i.name.as_str(), i.until.as_str())).collect::<Vec<_>>(), vec![(Kind::Key, "Dwarven Realms", ""),(Kind::Stove, "TTPK", "12월 22일까지"), (Kind::Gog, "Big Game", ""), (Kind::Ubi, "Far Cry 3", "")]);
    }

    #[test]
    fn epic_now_and_next_only_when_zero_price() {
        let raw = r#"{"data":{"Catalog":{"searchStore":{"elements":[
        {"title":"My Time at Sandrock","id":"a","productSlug":"my-time-at-sandrock","promotions":{"promotionalOffers":[{"promotionalOffers":[{"startDate":"2026-12-17T16:00:00.000Z","endDate":"2026-12-18T16:00:00.000Z","discountSetting":{"discountPercentage":0}}]}],"upcomingPromotionalOffers":[]}},
        {"title":"Mystery Game 3 - Holiday Sale 2026","id":"b","productSlug":"[]","promotions":{"promotionalOffers":[],"upcomingPromotionalOffers":[{"promotionalOffers":[{"startDate":"2026-12-18T16:00:00.000Z","endDate":"2026-12-19T16:00:00.000Z","discountSetting":{"discountPercentage":0}}]}]}},
        {"title":"Half Off","id":"c","productSlug":"half","promotions":{"promotionalOffers":[{"promotionalOffers":[{"startDate":"2026-12-17T16:00:00.000Z","endDate":"2026-12-20T16:00:00.000Z","discountSetting":{"discountPercentage":50}}]}]}},
        {"title":"No Promo","id":"d","promotions":null}]}}}}"#;
        let now = iso_secs("2026-12-18T12:00:00.000Z").unwrap();
        let v = parse_epic(raw, now);
        assert_eq!(v.iter().map(|i| (i.kind, i.name.as_str(), i.until.as_str(), i.url.as_str())).collect::<Vec<_>>(), vec![
            (Kind::Epic, "My Time at Sandrock", "12월 19일 01:00까지", "https://store.epicgames.com/ko/p/my-time-at-sandrock"),
            (Kind::EpicNext, "Mystery Game 3 - Holiday Sale 2026", "12월 19일 01:00부터", "https://store.epicgames.com/ko/free-games"),
        ]);
        assert!(v.iter().all(|i| safe_url(&i.url)));
        assert!(Kind::EpicNext.quiet() && !Kind::Epic.quiet());
    }

    #[test]
    fn merge_dedups_and_fresh_skips_dlc_and_seen() {
        let it = |kind, name: &str, key: &str| Item { kind, name: name.into(), url: String::new(), until: String::new(), key: key.into() };
        let m = merge(vec![it(Kind::Dlc, "Edge of Memories - Legacy Costume Pack", "keep:1"), it(Kind::Weekend, "Palworld", "wk:2")], vec![it(Kind::Key, "Edge of Memories - Legacy Costume Pack", "gp:9"), it(Kind::Key, "Dwarven Realms", "gp:3")]);
        assert_eq!(m.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(), vec!["wk:2", "gp:3", "keep:1"]);
        let seen: HashSet<String> = ["gp:3".to_string()].into();
        assert_eq!(fresh(&m, &seen).iter().map(|i| i.key.as_str()).collect::<Vec<_>>(), vec!["wk:2"]);
    }
}
