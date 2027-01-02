//! 스팀 무료 쪽(쪽 번호 11, 2026-12-12): 스팀에서 공짜로 받거나 해 볼 수 있는 것을 1시간마다 모아 보여 주고,
//! 새로 생기면 노치 알림으로 알린다.
//! - 영구 소장: 스팀 상점 검색 '할인 중 + 무료'(100% 할인) → 받으면 계정에 남는다. DLC 는 목록에만(알림 없음).
//! - 유료 전환 예정(2027-01-02): 할인이 아니라 '지금 무료, 곧 유료·판매 종료'인 게임. 후보는 keepfreegames·gg.deals, 무료 여부와 날짜는 스팀 원본으로 확인한다.
//! - 무료 주말: 스팀 상점 데이터의 free_weekend(시작·끝 시각). 후보는 상점 첫 화면·추천 칸·그 게임 페이지에서 찾는다.
//! - 키 배포: GamerPower(외부 사이트 배포 키). 체험(플레이테스트·오픈 베타)은 2026-12-20 사용자 요청으로 뺐다.
//! - 기대작 플레이테스트 참가 신청(2027-01-02): 스팀 찜 많은 순 500위 안에서 지금 신청을 받는 것만, 맨 아래 묶음. 앞쪽은 하루 세 번, 전체는 하루 한 번(pt_round).
//! - 에픽 무료·예정(2026-12-18): 에픽 공식 freeGamesPromotions. 예정은 목록에만. GOG·스토브 무료: GamerPower 전체 목록에서 가른다.
//! - 레노버·파나티컬 스팀 키(2026-12-26): 선착순이라 금방 동난다. 레노버는 예정 날짜를 미리 읽어 시작 전에 알리고(due),
//!   파나티컬은 예고가 없어 시작 소식이 뜨면 알린다. 레노버 공식 사이트는 자동 접근 403 → 스쿼드투나잇·구글 뉴스·gg.deals 로 읽는다.
//! 받는 길은 curl.exe(숙소 쪽과 같다). 마지막 확인 시각을 화면에 띄우고, 3시간 넘게 못 받으면 주황으로 바뀐다.

use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Keep,
    Weekend,
    Dlc,
    Epic,
    EpicNext,
    Gog,
    Ubi,
    Stove,
    Lenovo,
    LenovoNext,
    Fanatical,
    Key,
    Playtest, // 기대작 플레이테스트 참가 신청 — 공짜로 받는 게임이 아니라 맨 아래
}

/// 목록을 묶는 가게. 적힌 차례가 보이는 차례다.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Shop {
    Steam,
    Epic,
    Gog,
    Ubi,
    Stove,
    Alien,
    Lenovo,
    Fanatical,
    Etc,
    Playtest,
}

impl Shop {
    pub fn name(self) -> &'static str {
        match self {
            Shop::Steam => "스팀",
            Shop::Epic => "에픽",
            Shop::Gog => "GOG",
            Shop::Ubi => "유비소프트",
            Shop::Stove => "스토브",
            Shop::Alien => "에일리언웨어",
            Shop::Lenovo => "레노버",
            Shop::Fanatical => "파나티컬",
            Shop::Etc => "그 밖의 키",
            Shop::Playtest => "플레이테스트",
        }
    }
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
            Kind::Lenovo => "레노버 키",
            Kind::LenovoNext => "레노버 예정",
            Kind::Fanatical => "파나티컬 키",
            Kind::Key => "스팀 키",
            Kind::EpicNext => "에픽 예정",
            Kind::Dlc => "스팀 DLC",
            Kind::Playtest => "플레이테스트",
        }
    }
    /// 가게 이름을 왼쪽에 따로 적는 목록에서 쓰는 짧은 이름표
    pub fn tag(self) -> &'static str {
        match self {
            Kind::Keep => "소장",
            Kind::Weekend => "주말",
            Kind::Dlc => "DLC",
            Kind::Epic | Kind::Gog | Kind::Ubi | Kind::Stove => "무료",
            Kind::EpicNext | Kind::LenovoNext => "예정",
            Kind::Lenovo | Kind::Fanatical | Kind::Key => "키",
            Kind::Playtest => "신청",
        }
    }
    /// 새 항목 알림 없이 목록에만(DLC·아직 안 열린 에픽·레노버. 레노버는 due 가 시작 전에 따로 알린다)
    pub fn quiet(self) -> bool {
        matches!(self, Kind::Dlc | Kind::EpicNext | Kind::LenovoNext)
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

impl Item {
    /// 이름표: 키는 어디서 나눠 주는지로 적는다(2026-12-26 사용자: "어디발 스팀키 몇 ARP(조건)")
    pub fn label(&self) -> &'static str {
        if self.key.starts_with("aw:") { "에일리언 키" } else { self.kind.label() }
    }
    /// 어느 가게 묶음에 들어가나. GamerPower 가 알려 준 키도 나눠 주는 곳이 분명하면 그 가게로 넣는다.
    pub fn shop(&self) -> Shop {
        match self.kind {
            Kind::Keep | Kind::Weekend | Kind::Dlc => Shop::Steam,
            Kind::Epic | Kind::EpicNext => Shop::Epic,
            Kind::Gog => Shop::Gog,
            Kind::Ubi => Shop::Ubi,
            Kind::Stove => Shop::Stove,
            Kind::Lenovo | Kind::LenovoNext => Shop::Lenovo,
            Kind::Fanatical => Shop::Fanatical,
            Kind::Playtest => Shop::Playtest,
            Kind::Key if self.key.starts_with("aw:") => Shop::Alien,
            Kind::Key => [("에일리언웨어", Shop::Alien), ("레노버", Shop::Lenovo), ("파나티컬", Shop::Fanatical)].iter().find(|f| self.until.starts_with(f.0)).map_or(Shop::Etc, |f| f.1),
        }
    }
}

#[derive(Default)]
pub struct State {
    pub items: Vec<Item>,
    pub ok_ms: i64,      // 마지막으로 받아 온 시각(0 = 아직)
    pub err: String,     // 못 받은 곳
    pub busy: bool,
    pt: Vec<Item>,       // 플레이테스트 신청(따로 도는 줄기가 채운다. 화면에는 items 로 합쳐 보인다)
    pt_err: bool,
}
impl State {
    /// 머리줄에 띄울 '못 받은 곳'
    pub fn missing(&self) -> String {
        [self.err.as_str(), if self.pt_err { "플레이테스트" } else { "" }].into_iter().filter(|e| !e.is_empty()).collect::<Vec<_>>().join(", ")
    }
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
    u.starts_with("https://store.steampowered.com/") || u.starts_with("https://www.gamerpower.com/") || u.starts_with("https://store.epicgames.com/") || u.starts_with("https://www.alienwarearena.com/") || u.starts_with("https://gaming.lenovo.com/") || u.starts_with("https://gg.deals/")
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
            out.push((id, unhtml(name), sub)); // 이름에 &amp; 가 그대로 들어 있다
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
        if kind == Kind::Key {
            // 키는 어디서 주는지와 조건을 적는다(설명문에서 읽는다. 모르면 비워 두지 않고 안내를 보라고 적는다)
            let how = format!("{} {}", g["instructions"].as_str().unwrap_or(""), g["description"].as_str().unwrap_or(""));
            let low = how.to_lowercase();
            let from = [("alienware", "에일리언웨어"), ("fanatical", "파나티컬"), ("lenovo", "레노버"), ("steelseries", "스틸시리즈"), ("indiegala", "인디갈라"), ("gleam", "글림")].iter().find(|f| low.contains(f.0)).map_or("받는 곳 안내 보기", |f| f.1);
            let arp = how.match_indices(" ARP").find_map(|(i, _)| how[..i].rsplit(|c: char| !c.is_ascii_digit()).next().filter(|d| !d.is_empty()).map(|d| format!(" {d} ARP"))).unwrap_or_default();
            until = format!("{from}{arp}{}{until}", if until.is_empty() { "" } else { " · " });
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

// ── 레노버·파나티컬 스팀 키 ──
const LGC: &str = "https://gaming.lenovo.com/game-key-drops";
const MONTHS: [&str; 12] = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/// 글 속 첫 "December 30" → (12, 30)
fn month_day(s: &str) -> Option<(u32, u32)> {
    let low = s.to_lowercase();
    let w: Vec<&str> = low.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    w.windows(2).find_map(|p| {
        let m = MONTHS.iter().position(|m| *m == p[0] || (p[0].len() == 3 && m.starts_with(p[0])))? as u32 + 1;
        let d: u32 = p[1].trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse().ok()?;
        (1..=31).contains(&d).then_some((m, d))
    })
}
/// 미국 동부 낮 12시(레노버 배포는 늘 이 시각) → 유닉스 초. 서머타임 = 3월 둘째 일요일 ~ 11월 첫 일요일
fn et_noon(y: i32, m: u32, d: u32) -> i64 {
    let sunday = |mo: u32, nth: u32| { let w = (crate::gcal::days(y, mo, 1) + 4).rem_euclid(7) as u32; 1 + (7 - w) % 7 + (nth - 1) * 7 };
    let summer = (m, d) >= (3, sunday(3, 2)) && (m, d) < (11, sunday(11, 1));
    crate::gcal::days(y, m, d) * 86_400 + if summer { 16 } else { 17 } * 3600
}
/// "Wed, 23 Dec 2026 17:00:21 +0000" → 유닉스 초
fn rss_secs(s: &str) -> Option<i64> {
    let w: Vec<&str> = s.split_whitespace().collect();
    let mon = w.get(2)?.to_lowercase();
    let m = MONTHS.iter().position(|m| m.starts_with(&mon))? as u32 + 1;
    let t: Vec<i64> = w.get(4)?.split(':').filter_map(|x| x.parse().ok()).collect();
    Some(crate::gcal::days(w[3].parse().ok()?, m, w[1].parse().ok()?) * 86_400 + t.first()? * 3600 + t.get(1)? * 60)
}
/// RSS → (제목, 주소, 올린 시각)
fn rss(raw: &str) -> Vec<(String, String, i64)> {
    raw.split("<item>").skip(1).filter_map(|i| {
        let t = unhtml(between(i, "<title>", "</title>")?.trim_start_matches("<![CDATA[").trim_end_matches("]]>"));
        Some((t, between(i, "<link>", "</link>")?.trim().to_string(), rss_secs(between(i, "<pubDate>", "</pubDate>")?)?))
    }).collect()
}
/// 영어 제목에서 게임 이름: "FREE Prey Steam key drop…" · "Evoland FREE Steam key drop…"
fn key_game(t: &str) -> Option<String> {
    let low = t.to_ascii_lowercase(); // 글자 자리가 원문과 같게 ascii 만
    let head = &t[..low.find(" steam key")?];
    let hl = &low[..head.len()];
    let n = if let Some(h) = hl.strip_suffix(" free") { &head[..h.len()] } else { &head[hl.rfind("free ")? + 5..] };
    let n = n.trim();
    let nl = n.to_ascii_lowercase();
    (!n.is_empty() && !["lenovo", "fanatical", "giving"].iter().any(|w| nl.contains(w))).then(|| n.to_string())
}

/// 스쿼드투나잇의 그 달 무료 게임 글 → 레노버 칸의 (이름, 시작). 레노버 칸이 없으면 None.
pub fn parse_lgc_month(h: &str, y: i32) -> Option<Vec<(String, i64)>> {
    let at = h.find("<h2 id=\"lenovo")?;
    let body = &h[at + 4..];
    let body = &body[..body.find("<h2").unwrap_or(body.len())];
    let v = body.split("<h3").skip(1).filter_map(|p| {
        let head = unhtml(between(p, ">", "</h3>")?);
        let (name, when) = head.rsplit_once(" (")?;
        // 이미 시작한 것은 제목에 날짜 대신 'started' 라고 적혀 본문의 첫 날짜를 쓴다
        let (m, d) = month_day(when).or_else(|| month_day(p.split("<strong>Started").nth(1)?))?;
        let name = if name.to_lowercase().starts_with("mystery") { "깜짝 게임(이름 미공개)" } else { name };
        Some((name.to_string(), et_noon(y, m, d)))
    }).collect::<Vec<_>>();
    (!v.is_empty()).then_some(v)
}
/// 구글 뉴스 제목 → (이름, 시작). 그 달 글이 없을 때만 쓴다(미뤄진 배포의 옛 날짜가 기사에 남기 때문).
pub fn parse_lgc_news(raw: &str) -> Vec<(String, i64)> {
    let mut out: Vec<(String, i64)> = Vec::new();
    for (t, _, pubd) in rss(raw) {
        let low = t.to_lowercase();
        if !(low.contains("lenovo") && low.contains("free") && (low.contains("key") || low.contains("game"))) || ["sale", " deal", "until", " ends"].iter().any(|w| low.contains(w)) {
            continue;
        }
        let Some((m, d)) = month_day(&t) else { continue };
        let (y, _, _) = civil(pubd.div_euclid(86_400));
        let Some(s) = [y as i32, y as i32 + 1].into_iter().map(|y| et_noon(y, m, d)).find(|s| (-2 * 86_400..60 * 86_400).contains(&(s - pubd))) else { continue };
        let name = key_game(&t);
        match out.iter_mut().find(|o| o.1 == s) {
            Some(o) => if let (Some(n), true) = (name, o.0.starts_with("게임 이름")) { o.0 = n },
            None => out.push((name.unwrap_or_else(|| "게임 이름은 사이트에서".into()), s)),
        }
    }
    out
}
/// 예정·진행 줄. 키가 한 시간 안에 동나므로 시작 뒤 한 시간만 '배포 중'으로 보인다.
pub fn lgc_items(drops: &[(String, i64)], now_s: i64) -> Vec<Item> {
    drops.iter().filter(|d| d.1 + 3600 > now_s).map(|(n, s)| {
        let live = *s <= now_s;
        Item { kind: if live { Kind::Lenovo } else { Kind::LenovoNext }, name: n.clone(), url: LGC.into(), until: if live { "선착순 배포 중".into() } else { format!("{}부터", kst(*s)) }, key: format!("{}:{s}", if live { "lgcnow" } else { "lgc" }) }
    }).collect()
}
/// gg.deals 무료 소식 → 막 시작한 배포. 레노버는 2시간, 파나티컬은 수만 개를 풀어 3일까지 보인다.
pub fn parse_gg(raw: &str, now_s: i64) -> Vec<Item> {
    rss(raw).into_iter().filter_map(|(t, url, at)| {
        let low = t.to_lowercase();
        let (kind, tag, keep) = if low.contains("fanatical") && low.contains("free") && !low.contains("bundle") {
            (Kind::Fanatical, "fan", 3 * 86_400)
        } else if low.contains("lenovo") && low.contains("now live") {
            (Kind::Lenovo, "lgcgg", 7200)
        } else {
            return None;
        };
        let name = key_game(&t)?;
        (now_s - at < keep && safe_url(&url)).then(|| Item { kind, name, key: format!("{tag}:{url}"), url: if tag == "fan" { url } else { LGC.into() }, until: "선착순 배포 중".into() })
    }).collect()
}

/// 시작 전 알림을 지금 띄울 차례인가. 세 번: 하루 안쪽(낮) → 30분 전(그때가 밤이면 그 전 22:30) → 10분 전(밤에는 PC 를 쓰는 중일 때만).
pub fn due(start: i64, now_s: i64, using: bool) -> Option<&'static str> {
    let minute = |t: i64| (t.div_euclid(60) + 540).rem_euclid(1440);
    let night = |t: i64| crate::hotel::quiet(minute(t) as i32);
    let left = start - now_s;
    if left <= 0 || left > 86_400 {
        return None;
    }
    if left <= 600 {
        return (using || !night(now_s)).then_some("10");
    }
    if night(now_s) {
        return None;
    }
    let half = start - 1800;
    let eve = if night(half) { half - (minute(half) - (22 * 60 + 30)).rem_euclid(1440) * 60 } else { half };
    Some(if now_s >= eve { "eve" } else { "day" })
}
fn using_pc() -> bool {
    use windows::Win32::{System::SystemInformation::GetTickCount, UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO}};
    let mut i = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe { GetLastInputInfo(&mut i).as_bool() && GetTickCount().wrapping_sub(i.dwTime) < 5 * 60_000 }
}
/// 레노버 시작 전 알림. 지금 막 시작한 것이 있으면 true(목록을 다시 받게)
fn remind(items: &[Item], notes: &Arc<Mutex<crate::notif::Note>>, seen_file: &std::path::Path) -> bool {
    let _one = SEEN.lock().unwrap();
    let now_s = now_ms() / 1000;
    let mut started = false;
    for it in items.iter().filter(|i| i.kind == Kind::LenovoNext) {
        let Some(start) = it.key.strip_prefix("lgc:").and_then(|s| s.parse::<i64>().ok()) else { continue };
        started |= start <= now_s;
        let Some(stage) = due(start, now_s, using_pc()) else { continue };
        let tag = format!("{}:{stage}", it.key);
        let seen = std::fs::read_to_string(seen_file).unwrap_or_default();
        if seen.lines().any(|l| l == tag) {
            continue;
        }
        let _ = std::fs::write(seen_file, format!("{seen}\n{tag}"));
        let mut nt = notes.lock().unwrap();
        nt.ver += 1;
        nt.app = if stage == "10" { "무료 게임 · 레노버 곧 시작".into() } else { "무료 게임 · 레노버 예정".into() };
        nt.title = it.name.clone();
        nt.body = format!("{} 시작 · 선착순", kst(start));
        nt.icon = None;
        crate::log(&format!("steam: 시작 전 알림 {tag}"));
        drop(nt);
        std::thread::sleep(Duration::from_secs(6));
    }
    started
}

/// 배포 페이지의 "Requires 1000 ARP to claim" → 키를 받는 데 쓰는 에일리언웨어 포인트. 없으면 None.
pub fn aw_arp(h: &str) -> Option<u32> {
    h.match_indices("ARP to claim").find_map(|(i, _)| {
        let d: String = h[..i].trim_end().chars().rev().take_while(|c| c.is_ascii_digit() || *c == ',').filter(|c| *c != ',').collect();
        d.chars().rev().collect::<String>().parse().ok()
    })
}

// ── 유료 전환 예정(지금 무료 → 곧 유료·판매 종료) ──
/// 두 출처에 안 실린 게임(2027-01-02 확인: Cave Of Treats 2월 15일 판매 종료, CyberArena 유료 전환 예정).
/// 스팀에서 더는 무료가 아니거나 적힌 날짜가 지나면 목록에서 스스로 빠진다.
const SOON_EXTRA: [u64; 2] = [4227010, 3751810];
const SOON_DAYS: i64 = 60; // gg.deals 로 찾은 게임을 기억하는 날수(소식 목록에서는 1주일쯤 뒤 밀려난다)

/// keepfreegames 첫 화면 → (번호, 유료 전환일). switch-date 칸이 있는 본편만. 본편 카드가 하나도 없으면 None(형식이 바뀜).
pub fn parse_kfg(h: &str) -> Option<Vec<(u64, Option<i64>)>> {
    let mut seen_card = false;
    let mut out: Vec<(u64, Option<i64>)> = Vec::new();
    for a in h.split("<article ").skip(1) {
        let a = &a[..a.find("</article>").unwrap_or(a.len())];
        let Some(id) = between(a, "data-apps=\"", "\"").and_then(digits_at) else { continue };
        seen_card = true;
        if !a.contains("data-kind=\"Full game\"") || !a.contains("class=\"switch-date\"") || out.iter().any(|o| o.0 == id as u64) {
            continue;
        }
        let day = between(a, "data-switch-day=\"", "\"").and_then(|d| iso_secs(&format!("{d}T00:00:00"))).map(|s| s.div_euclid(86_400));
        out.push((id as u64, day));
    }
    seen_card.then_some(out)
}
/// gg.deals 제목 → 게임 이름: "Deep Drift Signal Below is currently FREE to keep on Steam, but that's about to change"
fn soon_title(t: &str) -> Option<String> {
    let low = t.to_ascii_lowercase();
    if !low.contains("free") || !low.contains("on steam") || !["about to change", "paid", "delist"].iter().any(|w| low.contains(w)) {
        return None;
    }
    let i = [" is currently free", " is now free", " is free"].iter().filter_map(|k| low.find(k)).min()?;
    let n = t[..i].trim();
    (!n.is_empty()).then(|| n.to_string())
}
/// 상점 이름 검색(storesearch) → 이름이 똑같은 게임 번호
fn exact_app(raw: &str, name: &str) -> Option<u64> {
    let v: Value = serde_json::from_str(raw).ok()?;
    v["items"].as_array()?.iter().find(|i| name_key(i["name"].as_str().unwrap_or("")) == name_key(name))?["id"].as_u64()
}
/// appdetails(basic) → Some(Some(이름)) 지금 무료인 본편 · Some(None) 아님 · None 응답 이상
pub fn free_game(raw: &str, id: u64) -> Option<Option<String>> {
    let v: Value = serde_json::from_str(raw).ok()?;
    let d = &v[id.to_string()]["data"];
    let free = d["is_free"].as_bool()?;
    Some((free && d["type"] == "game").then(|| d["name"].as_str().unwrap_or("").to_string()))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Soon {
    Paid(i64),   // 유료 전환일(1970년부터 센 날)
    Delist(i64), // 판매 종료일
    Past,        // 적힌 날짜가 모두 지남
    Unknown,     // 날짜 없음
}
/// 스팀 게임 페이지(영어) 속 개발사 공지 → 유료 전환·판매 종료 날짜. 여럿이면 가장 가까운 앞날.
pub fn soon_date(h: &str, today: i64) -> Soon {
    let low = h.to_ascii_lowercase();
    let (y, _, _) = civil(today);
    let mut best: Option<(i64, bool)> = None;
    let mut past = false;
    for (k, delist) in [("free until ", false), (" to paid ", false), (" paid game", false), (" goes paid", false), (" going paid", false), (" go paid", false), (" become paid", false), (" becomes paid", false), ("be delisted", true), ("delisted from", true)] {
        for (i, _) in low.match_indices(k) {
            let from = i + k.len();
            let to = (from + 120).min(low.len());
            let to = (from..=to).rev().find(|t| low.is_char_boundary(*t)).unwrap_or(from);
            let Some((m, d)) = month_day(&low[from..to]) else { continue };
            // 해가 안 적혀 있으면 오늘과 가장 가까운 해
            let Some(day) = (y - 1..=y + 1).map(|y| crate::gcal::days(y as i32, m, d)).min_by_key(|t| (t - today).abs()) else { continue };
            if day < today {
                past = true;
            } else if best.is_none_or(|b| day < b.0) {
                best = Some((day, delist));
            }
        }
    }
    match best {
        Some((d, true)) => Soon::Delist(d),
        Some((d, false)) => Soon::Paid(d),
        None if past => Soon::Past,
        None => Soon::Unknown,
    }
}
/// 줄 끝에 적을 말. 날짜가 지난 것은 None(뺀다) — 단, 정리 사이트가 지금도 싣고 있으면 남긴다.
pub fn soon_text(s: Soon, listed: bool, site_day: Option<i64>, today: i64) -> Option<String> {
    let md = |d: i64| { let (_, m, d) = civil(d); format!("{m}월 {d}일") };
    match s {
        Soon::Paid(d) => Some(format!("{} 유료 전환", md(d))),
        Soon::Delist(d) => Some(format!("{} 판매 종료", md(d))),
        Soon::Past if !listed => None,
        _ => Some(site_day.filter(|d| *d >= today).map_or(UNDATED.into(), |d| format!("{} 유료 전환", md(d)))),
    }
}

const UNDATED: &str = "곧 유료 전환(날짜 미정)";

/// 보이는 순서: 가게 → 종류 → 날짜 미정은 그 종류의 맨 뒤 → 이름(플레이테스트는 넣은 순서 = 찜 순위)
fn order(v: &mut [Item]) {
    v.sort_by(|a, b| (a.shop(), a.kind, a.until == UNDATED).cmp(&(b.shop(), b.kind, b.until == UNDATED)).then_with(|| if a.kind == Kind::Playtest { std::cmp::Ordering::Equal } else { a.name.cmp(&b.name) }));
}

/// 받아 온 것들을 한 목록으로: 가게 순, 같은 이름은 스팀 쪽을 남긴다
pub fn merge(mut steam: Vec<Item>, gp: Vec<Item>) -> Vec<Item> {
    let names: HashSet<String> = steam.iter().map(|i| name_key(&i.name)).collect();
    steam.extend(gp.into_iter().filter(|g| { let k = name_key(&g.name); !names.iter().any(|n| !n.is_empty() && (k.contains(n.as_str()) || n.contains(k.as_str()))) }));
    order(&mut steam);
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

/// 압축해서 받을 수 있는 curl 인가. 압축을 모르는 curl 에 --compressed 를 주면 받기가 통째로 실패한다.
fn zipped() -> bool {
    use std::os::windows::process::CommandExt;
    static Z: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *Z.get_or_init(|| std::process::Command::new("curl.exe").arg("-V").creation_flags(0x0800_0000).output().is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("libz")))
}

fn get_once(url: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let o = std::process::Command::new("curl.exe")
        .args(zipped().then_some("--compressed"))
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

#[derive(Default)]
struct Cache {
    apps: HashMap<u64, (Instant, AppInfo)>,
    soon: HashMap<u64, (Instant, Soon)>, // 유료 전환 날짜(6시간)
    found: HashMap<u64, i64>,            // gg.deals 로 찾은 게임 → 찾은 날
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

/// 유료 전환 예정 게임. 둘째 값 = 못 받은 것이 있었나
fn soon_round(c: &mut Cache, gg: Option<&str>, now_s: i64) -> (Vec<Item>, bool) {
    let today = (now_s + 9 * 3600).div_euclid(86_400);
    let mut bad = false;
    let mut cand: Vec<(u64, bool, Option<i64>)> = Vec::new(); // 번호, 정리 사이트에 있나, 그 사이트의 날짜
    match get("https://keepfreegames.com/").and_then(|h| parse_kfg(&h).ok_or("형식이 다름".into())) {
        Ok(v) => cand.extend(v.into_iter().map(|(id, d)| (id, true, d))),
        Err(e) => {
            crate::log(&format!("steam: 유료 전환 예정 {e}"));
            bad = true;
        }
    }
    for name in gg.map(rss).unwrap_or_default().iter().filter_map(|i| soon_title(&i.0)) {
        match get(&format!("{STORE}/api/storesearch/?cc=us&l=english&term={}", enc(&name))) {
            Ok(r) => match exact_app(&r, &name) {
                Some(id) => { c.found.entry(id).or_insert(today); }
                None => crate::log(&format!("steam: 유료 전환 예정 '{name}' 을 상점에서 못 찾음")),
            },
            Err(e) => {
                crate::log(&format!("steam: 상점 이름 검색 {e}"));
                bad = true;
            }
        }
    }
    c.found.retain(|_, d| today - *d < SOON_DAYS);
    for id in c.found.keys().copied().chain(SOON_EXTRA) {
        if !cand.iter().any(|x| x.0 == id) {
            cand.push((id, false, None));
        }
    }
    let mut out = Vec::new();
    for (id, listed, day) in cand {
        let name = match get(&format!("{STORE}/api/appdetails?appids={id}&filters=basic&{Q}")).and_then(|r| free_game(&r, id).ok_or("형식이 다름".into())) {
            Ok(Some(n)) => n,
            Ok(None) => { // 유료가 됐거나 100% 할인(그건 할인 검색이 보여 준다)
                c.found.remove(&id);
                continue;
            }
            Err(e) => {
                crate::log(&format!("steam: 유료 전환 예정 {id} {e}"));
                bad = true;
                continue;
            }
        };
        let old = c.soon.get(&id).filter(|s| s.0.elapsed() < Duration::from_secs(6 * 3600)).map(|s| s.1);
        let s = match old {
            Some(s) => s,
            None => match get(&format!("{STORE}/app/{id}/?cc=kr&l=english")) {
                Ok(h) => {
                    let s = soon_date(&h, today);
                    c.soon.insert(id, (Instant::now(), s));
                    s
                }
                Err(e) => {
                    crate::log(&format!("steam: 유료 전환 날짜 {id} {e}"));
                    Soon::Unknown
                }
            },
        };
        if let Some(until) = soon_text(s, listed, day, today) {
            out.push(Item { kind: Kind::Keep, name, url: format!("{STORE}/app/{id}/"), until, key: format!("soon:{id}") });
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    (out, bad)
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
    for page in ["", "/2", "/3"] {
        match get(&format!("https://www.alienwarearena.com/esi/featured-tile-data/Giveaway{page}")).and_then(|r| parse_aw(&r).ok_or("목록 형식이 다름".into())) {
            Ok(list) => {
                any = true;
                for (id, name, url) in list {
                    match get(&url).and_then(|h| aw_keys(&h).map(|k| (k, aw_arp(&h))).ok_or("키 수 형식이 다름".into())) {
                        Ok((Some((tier, n)), arp)) => {
                            // 공짜지만 사이트 포인트를 써야 받는다(2026-12-26 사용자: 1000 ARP 가 필요했음)
                            let cost = arp.map_or("ARP 확인".to_string(), |a| format!("{a} ARP"));
                            let until = if tier > 1 { format!("{cost} · 등급 {tier}↑") } else { format!("{cost} · 키 {n}개") };
                            steam.push(Item { kind: Kind::Key, name, url, until, key: format!("aw:{id}") });
                        }
                        Ok((None, _)) => {} // 한국 키가 다 나감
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
    // 레노버 예정(이번 달·다음 달 글, 그 달 글이 없으면 뉴스 제목)
    let (y, m, _) = civil((now_s + 9 * 3600).div_euclid(86_400));
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    let mut drops: Vec<(String, i64)> = Vec::new();
    let mut bare = Vec::new(); // 글이 없는 달
    for (y, m) in [(y, m), (ny, nm)] {
        match get(&format!("https://squadtonight.com/en/posts/free-games-{}-{y}/", MONTHS[m as usize - 1])).and_then(|h| parse_lgc_month(&h, y as i32).ok_or("레노버 칸 없음".into())) {
            Ok(v) => drops.extend(v),
            Err(e) => {
                if e != "HTTP 404" {
                    crate::log(&format!("steam: 레노버 {y}-{m} {e}"));
                }
                bare.push((y, m));
            }
        }
    }
    if !bare.is_empty() {
        match get("https://news.google.com/rss/search?q=Lenovo+free+Steam+key+when:60d&hl=en-US&gl=US&ceid=US:en") {
            Ok(raw) => drops.extend(parse_lgc_news(&raw).into_iter().filter(|d| { let (y, m, _) = civil(d.1.div_euclid(86_400)); bare.contains(&(y, m)) })),
            Err(e) => {
                crate::log(&format!("steam: 레노버 뉴스 {e}"));
                errs.push("레노버");
            }
        }
    }
    let mut extra = lgc_items(&drops, now_s);
    // 파나티컬 시작 소식, 예고 없던 레노버 배포
    let mut gg = None;
    match get("https://gg.deals/news/freebies/feed/").and_then(|r| if rss(&r).is_empty() { Err("형식이 다름".into()) } else { Ok(r) }) {
        Ok(raw) => {
            for i in parse_gg(&raw, now_s) {
                if !extra.iter().any(|e| e.kind == Kind::Lenovo && i.kind == Kind::Lenovo) {
                    extra.push(i);
                }
            }
            gg = Some(raw);
        }
        Err(e) => {
            crate::log(&format!("steam: gg.deals {e}"));
            errs.push("파나티컬");
        }
    }
    steam.extend(extra);
    // 할인이 아니라 '지금 무료, 곧 유료'인 게임(2027-01-02: I Missed the Apocalypse 를 할인 검색이 못 찾았다)
    let (soon, soon_bad) = soon_round(c, gg.as_deref(), now_s);
    steam.extend(soon);
    if soon_bad {
        errs.push("유료 전환 예정");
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

// ── 기대작 플레이테스트 참가 신청(2027-01-02) ──
// 스팀 '찜 많은 순' 앞쪽 게임의 상점 페이지를 열어 참가 신청 단추가 있는 것만 싣는다.
// 플레이테스트 = 무료지만 신청해서 뽑혀야 한다. '앞서 해보기'(미완성 게임을 먼저 파는 것)와 다르다.
const PT_TOP: usize = 500; // 이 순위 안이면 새로 싣는다(사용자가 신청한 PESTBOUND 가 482위)
const PT_STAY: usize = 600; // 한 번 실린 것은 이 순위까지 남긴다(순위가 출렁여도 들락거리지 않게)
const PT_HOT: usize = 100; // 이 안쪽과 이미 실린 것은 PT_EVERY 마다, 나머지는 PT_FULL 마다
const PT_EVERY: i64 = 8 * 3600;
const PT_FULL: i64 = 24 * 3600;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Signup {
    Pick,   // 신청 → 뽑히면 참가
    Open,   // 신청하면 바로 참가
    Closed, // 단추 없음(없거나 마감·초대제)
}

#[derive(Clone, Debug, PartialEq)]
pub struct PtRow {
    pub id: u64,
    pub rank: usize,
    pub open: bool,
    pub name: String,
}

/// 기억해 두는 것(steam-playtest.txt): 첫 줄 = "마지막 확인\t마지막 전체 훑음(유닉스 초)\t훑은 범위(순위)", 그 아래 "번호\t순위\t바로참가\t이름"
#[derive(Default)]
struct Pt {
    last: i64,
    full: i64,
    span: usize,
    rows: Vec<PtRow>,
    err: bool,
}
impl Pt {
    fn parse(t: &str) -> Pt {
        let mut l = t.lines();
        // 첫 줄이 숫자 하나뿐인 옛 파일은 범위 0 으로 읽혀 곧바로 전체를 훑는다
        let head: Vec<i64> = l.next().unwrap_or("").split('\t').map(|s| s.trim().parse().unwrap_or(0)).collect();
        let n = |i: usize| head.get(i).copied().unwrap_or(0);
        let rows = l
            .filter_map(|s| {
                let mut c = s.splitn(4, '\t');
                Some(PtRow { id: c.next()?.parse().ok()?, rank: c.next()?.parse().ok()?, open: c.next()? == "1", name: c.next()?.to_string() })
            })
            .collect();
        Pt { last: n(0), full: n(1), span: n(2).max(0) as usize, rows, err: false }
    }
    fn text(&self) -> String {
        let mut t = format!("{}\t{}\t{}", self.last, self.full, self.span);
        for r in &self.rows {
            t += &format!("\n{}\t{}\t{}\t{}", r.id, r.rank, r.open as u8, r.name);
        }
        t
    }
    fn items(&self) -> Vec<Item> {
        self.rows
            .iter()
            .map(|r| Item {
                kind: Kind::Playtest,
                name: r.name.clone(),
                url: format!("{STORE}/app/{}/", r.id),
                until: format!("{} · 찜 {}위", if r.open { "신청하면 바로 참가" } else { "신청 후 뽑히면 참가" }, r.rank),
                key: format!("pt:{}", r.id),
            })
            .collect()
    }
}

/// 게임 페이지의 플레이테스트 신청 단추. 게임 페이지가 아니면 None(마감으로 치지 않는다).
pub fn playtest(h: &str) -> Option<Signup> {
    if !h.contains("class=\"apphub_AppName\"") {
        return None;
    }
    Some(match between(h, "onclick=\"javascript:ConfirmRequestPlaytestAccess(", ")").map(str::trim) {
        Some("false") => Signup::Pick,
        Some("true") => Signup::Open,
        _ => Signup::Closed,
    })
}

/// 열어 볼 게임: 찜 많은 순 top 까지 + 이미 실린 것은 PT_STAY 까지 → (번호, 순위, 이름)
fn pt_candidates(ranked: &[(u64, String)], old: &[PtRow], top: usize) -> Vec<(u64, usize, String)> {
    ranked.iter().enumerate().map(|(i, (id, n))| (*id, i + 1, n.clone())).filter(|c| c.1 <= top || c.1 <= PT_STAY && old.iter().any(|o| o.id == c.0)).collect()
}

/// 읽은 결과 → (실을 것, 실려 있다가 마감된 번호). 못 읽은 게임은 예전 그대로 둔다.
fn pt_settle(cand: &[(u64, usize, String)], got: &[Option<Signup>], old: &[PtRow]) -> (Vec<PtRow>, Vec<u64>) {
    let (mut rows, mut closed) = (Vec::new(), Vec::new());
    for ((id, rank, name), s) in cand.iter().zip(got) {
        let was = old.iter().find(|o| o.id == *id);
        let open = match s {
            Some(Signup::Pick) => false,
            Some(Signup::Open) => true,
            Some(Signup::Closed) => {
                closed.extend(was.map(|o| o.id));
                continue;
            }
            None => match was {
                Some(o) => o.open,
                None => continue,
            },
        };
        rows.push(PtRow { id: *id, rank: *rank, open, name: name.clone() });
    }
    (rows, closed)
}

/// 찜 순위 top 까지 한 번 훑기(100개에 1분 남짓) → (실을 것, 마감된 번호, 못 읽은 수). 열에 하나 넘게 못 읽으면 버린다.
fn pt_scan(old: &[PtRow], top: usize) -> Result<(Vec<PtRow>, Vec<u64>, usize), String> {
    let mut ranked: Vec<(u64, String)> = Vec::new();
    for start in (0..PT_STAY).step_by(100) {
        let v = parse_search(&get(&format!("{STORE}/search/results/?filter=popularwishlist&json=1&start={start}&count=100&{Q}"))?);
        if v.len() < 50 {
            return Err(format!("찜 순위 {start}위부터가 {}개뿐", v.len()));
        }
        for g in v.into_iter().filter(|g| !g.2) {
            // 받는 사이 순위가 밀리면 같은 게임이 다음 쪽에 또 나온다
            if !ranked.iter().any(|r| r.0 == g.0) {
                ranked.push((g.0, g.1));
            }
        }
    }
    let cand = pt_candidates(&ranked, old, top);
    let (mut got, mut bad, mut run) = (Vec::new(), 0, 0);
    for (id, _, name) in &cand {
        let s = get(&format!("{STORE}/app/{id}/?{Q}")).ok().and_then(|h| playtest(&h));
        if s.is_none() {
            crate::log(&format!("steam: 플레이테스트 {name}({id}) 페이지를 못 읽음"));
            bad += 1;
            run += 1;
        } else {
            run = 0;
        }
        if run == 5 || bad * 10 > cand.len() {
            return Err(format!("페이지를 {bad}개 못 읽어 그만둠"));
        }
        got.push(s);
        std::thread::sleep(Duration::from_millis(400)); // 상점에 몰아서 요청하지 않는다
    }
    let (rows, closed) = pt_settle(&cand, &got, old);
    Ok((rows, closed, bad))
}

/// 알림 본 것 파일(steam-seen.txt)을 두 줄기가 같이 쓴다. 알림이 겹쳐 지워지지 않게 띄우는 동안에도 쥐고 있는다.
static SEEN: Mutex<()> = Mutex::new(());

/// 알림 본 것 파일에 더하고 뺀다
fn seen_edit(f: &std::path::Path, add: &[String], drop: &[String]) {
    let _one = SEEN.lock().unwrap();
    let mut v: Vec<String> = std::fs::read_to_string(f).unwrap_or_default().lines().filter(|l| !drop.iter().any(|d| d == l)).map(str::to_string).collect();
    v.extend(add.iter().cloned());
    let _ = std::fs::write(f, v.join("\n"));
}

/// 지금 몇 위까지 훑을 때인가. 훑은 범위가 지금 기준보다 좁으면(처음이거나 기준을 넓힌 판) 바로 전체를 훑는다.
fn pt_due(pt: &Pt, now: i64) -> Option<usize> {
    if pt.span < PT_TOP || !(0..PT_FULL).contains(&(now - pt.full)) {
        Some(PT_TOP)
    } else {
        (!(0..PT_EVERY).contains(&(now - pt.last))).then_some(PT_HOT)
    }
}

/// 훑은 결과를 담는다 → 알림 없이 본 것으로 적을 이름표.
/// 처음이거나 범위를 넓힌 첫 번에는 새로 실린 것이 한꺼번에 쏟아지므로 목록에만 올린다.
fn pt_apply(pt: &mut Pt, rows: Vec<PtRow>, top: usize, now: i64) -> Vec<String> {
    let wide = pt.span < top && top == PT_TOP;
    // 기대작에 하나도 없으면 스팀이 단추 모양을 바꾼 것으로 보고 예전 목록을 둔다
    pt.err = rows.is_empty();
    if pt.err {
        if !wide {
            pt.last = now;
        }
        return Vec::new();
    }
    let quiet = rows.iter().filter(|r| wide && !pt.rows.iter().any(|o| o.id == r.id)).map(|r| format!("pt:{}", r.id)).collect();
    pt.rows = rows;
    pt.last = now;
    if top == PT_TOP {
        pt.full = now;
        pt.span = PT_TOP;
    }
    quiet
}

/// 때가 됐으면 훑고 기억한다. 바뀌었으면 true.
fn pt_round(pt: &mut Pt, file: &std::path::Path, seen_file: &std::path::Path) -> bool {
    let Some(top) = pt_due(pt, now_ms() / 1000) else { return false };
    match pt_scan(&pt.rows, top) {
        Ok((rows, closed, bad)) => {
            let names: Vec<String> = rows.iter().map(|r| format!("{}위 {}", r.rank, r.name)).collect();
            let n = rows.len();
            let quiet = pt_apply(pt, rows, top, now_ms() / 1000);
            crate::log(&format!("steam: 플레이테스트 {top}위까지 신청 {n}개 · 알림 없이 {} · 마감 {} · 못 읽음 {bad} [{}]", quiet.len(), closed.len(), names.join(", ")));
            if !pt.err {
                // 마감된 것은 다시 열리면 또 알리게 잊는다
                seen_edit(seen_file, &quiet, &closed.iter().map(|id| format!("pt:{id}")).collect::<Vec<_>>());
            }
            if pt.last > 0 {
                let _ = std::fs::write(file, pt.text());
            }
        }
        Err(e) => {
            crate::log(&format!("steam: 플레이테스트 {e}"));
            pt.err = true; // 1시간 뒤 다시
        }
    }
    true
}

/// 플레이테스트 줄기: 전체를 훑는 데 6~8분이 걸려 무료 게임 받기·레노버 알림과 따로 돈다. 첫 목록이 뜬 뒤에 시작한다.
fn pt_loop(state: Shared, notes: Arc<Mutex<crate::notif::Note>>, file: std::path::PathBuf, seen_file: std::path::PathBuf, mut pt: Pt) {
    while state.lock().unwrap().ok_ms == 0 {
        std::thread::sleep(Duration::from_secs(5));
    }
    loop {
        if pt_round(&mut pt, &file, &seen_file) {
            let mut s = state.lock().unwrap();
            s.pt = pt.items();
            s.pt_err = pt.err;
            s.items.retain(|i| i.kind != Kind::Playtest);
            s.items.extend(pt.items());
        }
        if !crate::hotel::quiet(crate::hotel::now().1) {
            announce(&pt.items(), &notes, &seen_file);
        }
        std::thread::sleep(Duration::from_secs(3600));
    }
}

/// 새 항목을 노치 알림으로 띄우고 본 것으로 적는다
fn announce(items: &[Item], notes: &Arc<Mutex<crate::notif::Note>>, seen_file: &std::path::Path) {
    let _one = SEEN.lock().unwrap();
    let mut seen: HashSet<String> = std::fs::read_to_string(seen_file).unwrap_or_default().lines().map(str::to_string).collect();
    let new: Vec<Item> = fresh(items, &seen).into_iter().cloned().collect();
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
            nt.app = if it.kind == Kind::Playtest { "플레이테스트 신청".into() } else { format!("무료 게임 · {}", it.label()) };
            nt.title = it.name.clone();
            nt.body = if it.until.is_empty() { "노치의 '무료 게임' 쪽에서 눌러 받기".into() } else { it.until.clone() };
            nt.icon = None;
        }
        std::thread::sleep(Duration::from_secs(6));
    }
    seen.extend(items.iter().map(|i| i.key.clone()));
    // 지금 목록 것만 남겨 파일이 끝없이 커지지 않게. 다른 줄기가 적은 것은 건드리지 않는다.
    let mut keep: Vec<String> = seen.into_iter().collect();
    keep.sort();
    if keep.len() > 2000 {
        let now: HashSet<&String> = items.iter().map(|i| &i.key).collect();
        let pt = items.iter().any(|i| i.kind == Kind::Playtest);
        keep.retain(|k| k.starts_with("pt:") != pt || now.contains(k));
    }
    let _ = std::fs::write(seen_file, keep.join("\n"));
}

pub fn spawn(state: Shared, notes: Arc<Mutex<crate::notif::Note>>) -> Poke {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        // 화면 시험은 실서비스에 요청하지 않는다(NOTCH_CAT_STEAM_LIVE 면 받는다)
        if std::env::var_os("NOTCH_CAT_STEAM_LIVE").is_none() && (std::env::var_os("NOTCH_CAT_TEST").is_some() || std::env::var_os("NOTCH_CAT_SHOT").is_some()) {
            return;
        }
        let seen_file = crate::data_dir().join("steam-seen.txt");
        let soon_file = crate::data_dir().join("steam-soon.txt"); // "번호 찾은날" — 소식 목록에서 밀려나도 남게
        let found = std::fs::read_to_string(&soon_file).unwrap_or_default().lines().filter_map(|l| l.split_once(' ')).filter_map(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?))).collect();
        let mut cache = Cache { found, ..Default::default() };
        let pt_file = crate::data_dir().join("steam-playtest.txt");
        let pt = Pt::parse(&std::fs::read_to_string(&pt_file).unwrap_or_default());
        state.lock().unwrap().pt = pt.items();
        {
            let (state, notes, seen_file) = (state.clone(), notes.clone(), seen_file.clone());
            std::thread::spawn(move || pt_loop(state, notes, pt_file, seen_file, pt));
        }
        std::thread::sleep(Duration::from_secs(20)); // 켜자마자 몰리지 않게
        loop {
            state.lock().unwrap().busy = true;
            let was = cache.found.clone();
            let (items, errs, any) = round(&mut cache);
            if cache.found != was {
                let _ = std::fs::write(&soon_file, cache.found.iter().map(|(a, b)| format!("{a} {b}")).collect::<Vec<_>>().join("\n"));
            }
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
                    if errs.contains(&"레노버") {
                        let now_s = now_ms() / 1000;
                        keep.extend(s.items.iter().filter(|i| i.key.strip_prefix("lgc:").and_then(|t| t.parse::<i64>().ok()).is_some_and(|t| t > now_s) && !items.iter().any(|n| n.key == i.key)).cloned());
                    }
                    if errs.contains(&"파나티컬") {
                        keep.extend(s.items.iter().filter(|i| i.key.starts_with("fan:")).cloned());
                    }
                    if errs.contains(&"유료 전환 예정") {
                        keep.extend(s.items.iter().filter(|i| i.key.starts_with("soon:") && !items.iter().any(|n| n.key == i.key)).cloned());
                    }
                    if errs.contains(&"에픽") {
                        keep.extend(s.items.iter().filter(|i| matches!(i.kind, Kind::Epic | Kind::EpicNext)).cloned());
                    }
                    if errs.contains(&"스팀 할인") {
                        keep.extend(s.items.iter().filter(|i| i.key.starts_with("keep:")).cloned());
                    }
                    let mut all = items.clone();
                    all.extend(keep);
                    all.extend(s.pt.iter().cloned());
                    order(&mut all);
                    s.items = all;
                    s.ok_ms = now_ms();
                }
            }
            crate::log(&format!("steam: {}개 · 못 받음 [{}]", items.len(), errs.join(", ")));
            if any && !crate::hotel::quiet(crate::hotel::now().1) {
                announce(&items, &notes, &seen_file);
            }
            // 다음 확인까지 1분마다 레노버 시작 전 알림을 본다
            let next = Instant::now() + Duration::from_secs(3600);
            while Instant::now() < next {
                let now = state.lock().unwrap().items.clone();
                if remind(&now, &notes, &seen_file) || rx.recv_timeout(Duration::from_secs(60)).is_ok() {
                    break;
                }
            }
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
        let (items, errs, _) = super::round(&mut Default::default());
        for i in &items {
            println!("{} | {} | {} | {}", i.label(), i.name, i.until, super::open_target(i));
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
        assert_eq!(aw_arp("<p>Requires redeeming 10&nbsp;ARP to claim a key.</p> Requires 1000 ARP to claim"), Some(1000));
        assert_eq!((aw_arp("Requires 2,000 ARP to claim"), aw_arp("20 ARP Day 1")), (Some(2000), None));
        assert!(safe_url("https://www.alienwarearena.com/ucf/show/1") && client_url("https://www.alienwarearena.com/ucf/show/1").is_none());
    }

    #[test]
    fn lenovo_schedule_from_month_page_and_news() {
        let h = r#"<h2 id="lenovo-giveaways">Lenovo giveaways</h2><h3 id="a">Fallout: New Vegas (started, likely out of keys)</h3><p>Update, December 3</p><li><strong>Started</strong>: December 2 at 12 PM ET</li><h3 id="b">Mystery game (starts December 23)</h3><h3 id="c">Evoland 2 (December 30)</h3><p>x</p><h2 id="gog">GOG</h2><h3>Other (December 31)</h3>"#;
        let v = parse_lgc_month(h, 2026).unwrap();
        assert_eq!(v.iter().map(|d| (d.0.as_str(), kst(d.1))).collect::<Vec<_>>(), vec![("Fallout: New Vegas", "12월 3일 02:00".into()), ("깜짝 게임(이름 미공개)", "12월 24일 02:00".into()), ("Evoland 2", "12월 31일 02:00".to_string())]);
        assert_eq!(parse_lgc_month("<h2 id=\"gog\">", 2026), None);
        assert_eq!(kst(et_noon(2026, 7, 1)), "7월 2일 01:00"); // 서머타임
        assert_eq!((kst(et_noon(2026, 3, 7)), kst(et_noon(2026, 3, 8))), ("3월 8일 02:00".into(), "3월 9일 01:00".into()));
        assert_eq!((kst(et_noon(2026, 10, 31)), kst(et_noon(2026, 11, 1))), ("11월 1일 01:00".into(), "11월 2일 02:00".into()));
        let n = "<item><title>Lenovo Sets December 30 for Free Evoland 2 Steam Key Drop - JournalArta</title><link>x</link><pubDate>Fri, 25 Dec 2026 08:00:00 GMT</pubDate></item><item><title>Lenovo free game on January 6 - A</title><link>x</link><pubDate>Fri, 25 Dec 2026 08:00:00 GMT</pubDate></item><item><title>Free Steam game sale at Lenovo ends January 9</title><link>x</link><pubDate>Fri, 25 Dec 2026 08:00:00 GMT</pubDate></item>";
        assert_eq!(parse_lgc_news(n), vec![("Evoland 2".into(), et_noon(2026, 12, 30)), ("게임 이름은 사이트에서".into(), et_noon(2027, 1, 6))]);
        let s = et_noon(2026, 12, 30);
        let k = |t| lgc_items(&v, t).iter().map(|i| i.kind).collect::<Vec<_>>();
        assert_eq!((k(s - 60), k(s + 60), k(s + 3601)), (vec![Kind::LenovoNext], vec![Kind::Lenovo], vec![]));
    }

    #[test]
    fn gg_feed_live_drops() {
        let it = |t: &str| format!("<item><title>{t}</title><link>https://gg.deals/freebie/x/</link><pubDate>Wed, 23 Dec 2026 17:00:21 +0000</pubDate></item>");
        let raw = ["FREE Prey Steam key drop is now live on Lenovo Gaming (updated)", "Fanatical is giving away FREE Letter Quest: Grimm&#39;s Journey Remastered Steam keys!", "FREE Breathedge Steam keys are up for grabs at Fanatical!", "Save an extra 10% on Fanatical bundles for a limited time!", "Epic freebie"].map(it).concat();
        let at = iso_secs("2026-12-23T17:00:00").unwrap();
        let names = |t| parse_gg(&raw, t).iter().map(|i| i.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(at + 60), vec!["Prey", "Letter Quest: Grimm's Journey Remastered", "Breathedge"]);
        assert_eq!(names(at + 86_400).len(), 2);
        assert!(names(at + 4 * 86_400).is_empty());
        assert_eq!(key_game("Evoland FREE Steam key drop is now live").as_deref(), Some("Evoland"));
    }

    #[test]
    fn lenovo_reminders_before_a_2am_start() {
        let s = et_noon(2026, 12, 30); // 한국 31일 02:00
        let ago = |min: i64, using| due(s, s - min * 60, using);
        assert_eq!(ago(24 * 60 + 1, true), None);
        assert_eq!(ago(20 * 60, true), None); // 30일 06:00 밤
        assert_eq!(ago(18 * 60, false), Some("day")); // 08:00
        assert_eq!(ago(3 * 60 + 31, false), Some("day")); // 22:29
        assert_eq!(ago(3 * 60 + 30, false), Some("eve")); // 22:30
        assert_eq!(ago(2 * 60, true), None); // 자정
        assert_eq!((ago(10, true), ago(10, false), ago(0, true)), (Some("10"), None, None));
        let noon = s + 10 * 3600; // 낮 12시에 시작한다면
        assert_eq!((due(noon, noon - 1801, false), due(noon, noon - 1800, false), due(noon, noon - 600, false)), (Some("day"), Some("eve"), Some("10")));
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
        let raw = r#"[{"id":1,"type":"Game","platforms":"PC, Steam","title":"Dwarven Realms (Steam) Key Giveaway","instructions":"1. Log in to your free Alienware account and click the button to unlock your key (10 ARP required).","end_date":"N/A","open_giveaway_url":"https://www.gamerpower.com/open/x"},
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
        assert_eq!(v.iter().map(|i| (i.kind, i.name.as_str(), i.until.as_str())).collect::<Vec<_>>(), vec![(Kind::Key, "Dwarven Realms", "에일리언웨어 10 ARP"),(Kind::Stove, "TTPK", "12월 22일까지"), (Kind::Gog, "Big Game", ""), (Kind::Ubi, "Far Cry 3", "")]);
    }

    #[test]
    fn free_now_paid_later() {
        let card = |kind: &str, id: u32, tail: &str| format!("<article data-group=\"Free to keep\" data-kind=\"{kind}\" data-apps=\"{id}\" ><h3>x</h3>{tail}</article>");
        let day = |y, m, d| crate::gcal::days(y, m, d);
        let h = [card("Full game", 4901850, "<span class=\"switch-date\" data-switch-day=\"2027-01-12\"> · Going paid</span>"), card("Full game", 2123460, "<span class=\"switch-date\" data-switch-day=\"\">"), card("DLC", 222621, ""), card("", 730, "")].concat();
        assert_eq!(parse_kfg(&h), Some(vec![(4901850, Some(day(2027, 1, 12))), (2123460, None)]));
        assert_eq!((parse_kfg(&card("DLC", 1, "")), parse_kfg("<html>")), (Some(vec![]), None)); // 없음과 형식 바뀜을 가른다

        assert_eq!(soon_title("Deep Drift Signal Below is currently FREE to keep on Steam, but that's about to change").as_deref(), Some("Deep Drift Signal Below"));
        assert_eq!((soon_title("Anna's Quest is FREE to keep on GOG for a limited time!"), soon_title("Some Game is FREE to keep on Steam!")), (None, None));
        let s = r#"{"items":[{"name":"Deep Drift Signal Below - Pack","id":1},{"name":"Deep Drift: Signal Below","id":4777880}]}"#;
        assert_eq!((exact_app(s, "Deep Drift Signal Below"), exact_app(s, "Deep Drift")), (Some(4777880), None));
        let ad = |free, t: &str| format!(r#"{{"7":{{"success":true,"data":{{"type":"{t}","name":"N","is_free":{free}}}}}}}"#);
        assert_eq!(free_game(&ad(true, "game"), 7), Some(Some("N".into())));
        assert_eq!((free_game(&ad(false, "game"), 7), free_game(&ad(true, "dlc"), 7), free_game("null", 7)), (Some(None), Some(None), None));

        // 스팀 공지 실제 문구(2027-01-02)
        let t = day(2027, 1, 2);
        assert_eq!(soon_date("\"event_name\":\"Free until January 12th, then 4.99 EUR\"", t), Soon::Paid(day(2027, 1, 12)));
        assert_eq!(soon_date("to a paid game priced at USD $2.99 on January 15, 2027. Players", t), Soon::Paid(day(2027, 1, 15)));
        assert_eq!(soon_date("CoT will be delisted from the Steam Store and all other platforms on February 15.", t), Soon::Delist(day(2027, 2, 15)));
        assert_eq!(soon_date("Free until December 24th", t), Soon::Past); // 지난해 날짜를 내년으로 보지 않는다
        assert_eq!(soon_date("Free until December 24th … free until January 8", t), Soon::Paid(day(2027, 1, 8))); // 미뤄진 날짜
        assert_eq!(soon_date("Once complete, it will become a paid game again", t), Soon::Unknown);

        assert_eq!(soon_text(Soon::Paid(day(2027, 1, 12)), true, None, t).as_deref(), Some("1월 12일 유료 전환"));
        assert_eq!(soon_text(Soon::Delist(day(2027, 2, 15)), false, None, t).as_deref(), Some("2월 15일 판매 종료"));
        assert_eq!(soon_text(Soon::Unknown, true, Some(day(2027, 1, 20)), t).as_deref(), Some("1월 20일 유료 전환"));
        assert_eq!(soon_text(Soon::Past, false, None, t), None);
        assert!(soon_text(Soon::Past, true, None, t).unwrap().contains("날짜 미정"));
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
    fn playtest_signup_button_only() {
        let page = |btn: &str| format!("<div id=\"appHubAppName\" class=\"apphub_AppName\">Ardem</div><script>function ConfirmRequestPlaytestAccess( isOpen ) {{}}</script>{btn}");
        let btn = |v: &str| page(&format!("<div class=\"game_area_purchase_game\"><h1>Ardem Playtest 참가</h1><a class=\"btn_green_steamui btn_medium\" href=\"\" onclick=\"javascript:ConfirmRequestPlaytestAccess( {v} );return false;\"><span>참가 신청</span></a></div>"));
        assert_eq!(playtest(&btn("false")), Some(Signup::Pick));
        assert_eq!(playtest(&btn("true")), Some(Signup::Open));
        // 마감·초대제: 설명 글에 플레이테스트가 나와도 단추가 없으면 아니다
        assert_eq!(playtest(&page("현재 플레이테스트에 참가하고 있는 친구의 초대를 통해서만")), Some(Signup::Closed));
        // 게임 페이지가 아니면(첫 화면으로 돌려보냄) 마감으로 치지 않는다
        assert_eq!(playtest("<html>Steam에 오신 것을 환영합니다</html>"), None);
    }

    #[test]
    fn playtest_candidates_enter_at_top_and_stay_to_600() {
        let ranked: Vec<(u64, String)> = (1..=600).map(|n| (n, format!("g{n}"))).collect();
        let row = |id| PtRow { id, rank: 90, open: false, name: format!("g{id}") };
        let old = [row(130), row(550), row(999)]; // 999 는 600위 밖으로 밀려났다
        let ids = |top| pt_candidates(&ranked, &old, top).iter().map(|c| (c.0, c.1)).collect::<Vec<_>>();
        let hot = ids(PT_HOT);
        assert_eq!((hot.len(), hot[0], hot[99], hot[100], hot[101]), (102, (1, 1), (100, 100), (130, 130), (550, 550)));
        let full = ids(PT_TOP);
        assert_eq!((full.len(), full[499], full[500]), (501, (500, 500), (550, 550)));
    }

    #[test]
    fn widened_playtest_range_scans_at_once_and_stays_silent() {
        let row = |id| PtRow { id, rank: 8, open: false, name: "g".into() };
        let now = 1_798_879_090;
        // 옛 기억 파일: 첫 줄이 숫자 하나 → 8시간이 안 지났어도 바로 전체를 훑는다
        let mut pt = Pt::parse(&format!("{now}\n2109770\t8\t0\tKingmakers"));
        assert_eq!((pt.last, pt.full, pt.span, pt.rows.len()), (now, 0, 0, 1));
        assert_eq!(pt_due(&pt, now + 60), Some(PT_TOP));
        // 넓힌 첫 번: 이미 있던 것 말고 새로 실린 것만 알림 없이 본 것으로
        assert_eq!(pt_apply(&mut pt, vec![row(2109770), row(5639770)], PT_TOP, now + 500), vec!["pt:5639770"]);
        assert_eq!((pt.last, pt.full, pt.span), (now + 500, now + 500, PT_TOP));
        // 그 뒤로는 8시간마다 앞쪽, 하루마다 전체. 새 것은 알린다
        assert_eq!(pt_due(&pt, now + 600), None);
        assert_eq!(pt_due(&pt, now + 500 + PT_EVERY), Some(PT_HOT));
        assert!(pt_apply(&mut pt, vec![row(1), row(2)], PT_HOT, now + 500 + PT_EVERY).is_empty());
        assert_eq!(pt_due(&pt, now + 500 + PT_FULL), Some(PT_TOP));
        assert!(pt_apply(&mut pt, vec![row(3)], PT_TOP, now + 500 + PT_FULL).is_empty());
        // 하나도 안 나오면 예전 목록을 두고 못 받음으로
        assert!(pt_apply(&mut pt, vec![], PT_TOP, now + 9 * PT_FULL).is_empty());
        assert!(pt.err && pt.rows == vec![row(3)]);
        // 처음 켠 PC 에서 하나도 안 나오면 아직 훑은 것으로 치지 않는다
        let mut new = Pt::parse("");
        pt_apply(&mut new, vec![], PT_TOP, now);
        assert_eq!((new.last, new.span), (0, 0));
    }

    #[test]
    fn playtest_file_round_trip_and_rows() {
        let p = Pt { last: 1_798_000_000, full: 1_797_990_000, span: 500, rows: vec![PtRow { id: 2179480, rank: 41, open: false, name: "Ardem".into() }, PtRow { id: 3910680, rank: 162, open: true, name: "INARI: The Seven Daughters".into() }], err: false };
        let q = Pt::parse(&p.text());
        assert_eq!((q.last, q.full, q.span, &q.rows), (p.last, p.full, p.span, &p.rows));
        assert_eq!(Pt::parse("").last, 0);
        let v = p.items();
        assert_eq!(v.iter().map(|i| (i.key.as_str(), i.until.as_str(), i.url.as_str())).collect::<Vec<_>>(), vec![
            ("pt:2179480", "신청 후 뽑히면 참가 · 찜 41위", "https://store.steampowered.com/app/2179480/"),
            ("pt:3910680", "신청하면 바로 참가 · 찜 162위", "https://store.steampowered.com/app/3910680/"),
        ]);
        assert!(v.iter().all(|i| i.kind == Kind::Playtest && !i.kind.quiet() && safe_url(&i.url)));
    }

    #[test]
    fn playtests_go_last_in_rank_order() {
        let it = |kind, name: &str| Item { kind, name: name.into(), url: String::new(), until: String::new(), key: name.into() };
        let mut v = vec![it(Kind::Playtest, "Z 8위"), it(Kind::Playtest, "A 41위"), it(Kind::Dlc, "dlc"), it(Kind::Keep, "keep")];
        order(&mut v);
        assert_eq!(v.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), vec!["keep", "dlc", "Z 8위", "A 41위"]);
    }

    #[test]
    fn playtest_scan_result_keeps_unread_and_reports_closed() {
        let old = vec![PtRow { id: 1, rank: 5, open: false, name: "a".into() }, PtRow { id: 2, rank: 6, open: false, name: "b".into() }];
        let cand = vec![(1, 7, "a".to_string()), (2, 8, "b".to_string()), (3, 9, "c".to_string()), (4, 10, "d".to_string())];
        let r = pt_settle(&cand, &[None, Some(Signup::Closed), Some(Signup::Open), Some(Signup::Closed)], &old);
        assert_eq!(r.0.iter().map(|r| (r.id, r.rank, r.open)).collect::<Vec<_>>(), vec![(1, 7, false), (3, 9, true)]);
        assert_eq!(r.1, vec![2]); // 다시 열리면 또 알리게, 닫힌 것만
    }

    #[test]
    fn first_playtest_scan_is_silent_and_reopened_ones_alert_again() {
        let f = std::env::temp_dir().join(format!("notch-seen-{}.txt", std::process::id()));
        std::fs::write(&f, "keep:1\npt:9").unwrap();
        seen_edit(&f, &["pt:2".into()], &["pt:9".into()]);
        let mut v: Vec<String> = std::fs::read_to_string(&f).unwrap().lines().map(str::to_string).collect();
        v.sort();
        let _ = std::fs::remove_file(&f);
        assert_eq!(v, vec!["keep:1", "pt:2"]);
    }

    // 실제 망에서 기대작 100개를 훑는다(1분 남짓): cargo test --release playtest_live -- --ignored --nocapture
    #[test]
    #[ignore]
    fn playtest_live() {
        let (rows, _, bad) = pt_scan(&[], PT_HOT).unwrap();
        for r in &rows {
            println!("{}위 {} {} 바로참가={}", r.rank, r.id, r.name, r.open);
        }
        println!("{}개 · 못 읽음 {bad}", rows.len());
        assert!(!rows.is_empty());
    }

    #[test]
    fn dated_games_come_before_undated() {
        let it = |kind, name: &str, until: &str| Item { kind, name: name.into(), url: String::new(), until: until.into(), key: name.into() };
        let undated = soon_text(Soon::Unknown, false, None, 0).unwrap();
        let m = merge(vec![it(Kind::Dlc, "A dlc", ""), it(Kind::Keep, "B undated", &undated), it(Kind::Epic, "A epic", ""), it(Kind::Keep, "Z dated", "1월 12일 유료 전환"), it(Kind::Keep, "C sale", "")], vec![]);
        assert_eq!(m.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), vec!["C sale", "Z dated", "B undated", "A dlc", "A epic"]);
    }

    #[test]
    fn list_is_grouped_by_shop() {
        let it = |kind, key: &str, until: &str| Item { kind, name: key.into(), url: String::new(), until: until.into(), key: key.into() };
        let mut v = vec![it(Kind::Playtest, "pt:1", ""), it(Kind::Key, "gp:steelseries", "스틸시리즈"), it(Kind::Fanatical, "fan:1", ""), it(Kind::Key, "gp:lenovo", "레노버 · 1월 9일까지"), it(Kind::LenovoNext, "lgc:1", ""), it(Kind::Key, "gp:alien", "에일리언웨어 10 ARP"), it(Kind::Key, "aw:1", "10 ARP"), it(Kind::Stove, "gp:stove", ""), it(Kind::Ubi, "gp:ubi", ""), it(Kind::Gog, "gp:gog", ""), it(Kind::EpicNext, "epic:2", ""), it(Kind::Epic, "epic:9", ""), it(Kind::Dlc, "keep:2", ""), it(Kind::Weekend, "wk:1", ""), it(Kind::Keep, "keep:1", "")];
        order(&mut v);
        assert_eq!(v.iter().map(|i| (i.shop().name(), i.kind.tag(), i.key.as_str())).collect::<Vec<_>>(), vec![
            ("스팀", "소장", "keep:1"), ("스팀", "주말", "wk:1"), ("스팀", "DLC", "keep:2"),
            ("에픽", "무료", "epic:9"), ("에픽", "예정", "epic:2"),
            ("GOG", "무료", "gp:gog"), ("유비소프트", "무료", "gp:ubi"), ("스토브", "무료", "gp:stove"),
            ("에일리언웨어", "키", "aw:1"), ("에일리언웨어", "키", "gp:alien"),
            ("레노버", "예정", "lgc:1"), ("레노버", "키", "gp:lenovo"),
            ("파나티컬", "키", "fan:1"), ("그 밖의 키", "키", "gp:steelseries"), ("플레이테스트", "신청", "pt:1"),
        ]);
    }

    #[test]
    fn search_names_are_unescaped() {
        let raw = r#"{"items":[{"name":"The Simpsons: Hit &amp; Run","logo":"https://x/steam/apps/12/capsule.jpg"}]}"#;
        assert_eq!(parse_search(raw), vec![(12, "The Simpsons: Hit & Run".to_string(), false)]);
    }

    #[test]
    fn merge_dedups_and_fresh_skips_dlc_and_seen() {
        let it = |kind, name: &str, key: &str| Item { kind, name: name.into(), url: String::new(), until: String::new(), key: key.into() };
        let m = merge(vec![it(Kind::Dlc, "Edge of Memories - Legacy Costume Pack", "keep:1"), it(Kind::Weekend, "Palworld", "wk:2")], vec![it(Kind::Key, "Edge of Memories - Legacy Costume Pack", "gp:9"), it(Kind::Key, "Dwarven Realms", "gp:3")]);
        assert_eq!(m.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(), vec!["wk:2", "keep:1", "gp:3"]);
        let seen: HashSet<String> = ["gp:3".to_string()].into();
        assert_eq!(fresh(&m, &seen).iter().map(|i| i.key.as_str()).collect::<Vec<_>>(), vec!["wk:2"]);
    }
}
