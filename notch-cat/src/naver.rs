// 네이버 캘린더: 동기화 통로(CalDAV, caldav.calendar.naver.com)로 일정을 받고 넣는다.
// 로그인은 네이버 아이디 + 애플리케이션 비밀번호(기본 인증). 아이폰 기본 캘린더가 네이버를 보는 것과 같은 길.
// 아이디·비밀번호는 구글 계정과 같은 google.dat 에 윈도우 암호화(DPAPI)로 "naver:아이디" 줄로 둔다.
use windows::core::{Result, HSTRING, PCWSTR};
use windows::Foundation::Uri;
use windows::Storage::Streams::UnicodeEncoding;
use windows::Web::Http::{HttpClient, HttpMethod, HttpRequestMessage, HttpStringContent};

use crate::gcal::{self, Event};

const ROOT: &str = "https://caldav.calendar.naver.com";
const XML: &str = "application/xml";
pub const TAG: &str = "naver:"; // 계정 목록에서 네이버 줄의 앞머리

fn b64(s: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for ch in s.chunks(3) {
        let n = (ch[0] as u32) << 16 | (*ch.get(1).unwrap_or(&0) as u32) << 8 | *ch.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= ch.len() { A[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

fn dav(c: &HttpClient, method: &str, url: &str, id: &str, pw: &str, depth: Option<&str>, body: Option<(&str, &str)>, extra: Option<(&str, &str)>) -> Result<(u16, String)> {
    let msg = HttpRequestMessage::Create(&HttpMethod::Create(&HSTRING::from(method))?, &Uri::CreateUri(&HSTRING::from(url))?)?;
    let h = msg.Headers()?;
    h.TryAppendWithoutValidation(&HSTRING::from("Authorization"), &HSTRING::from(format!("Basic {}", b64(format!("{id}:{pw}").as_bytes()))))?;
    if let Some(d) = depth {
        h.TryAppendWithoutValidation(&HSTRING::from("Depth"), &HSTRING::from(d))?;
    }
    if let Some((k, v)) = extra {
        h.TryAppendWithoutValidation(&HSTRING::from(k), &HSTRING::from(v))?;
    }
    if let Some((text, kind)) = body {
        msg.SetContent(&HttpStringContent::CreateFromStringWithEncodingAndMediaType(&HSTRING::from(text), UnicodeEncoding::Utf8, &HSTRING::from(kind))?)?;
    }
    let r = c.SendRequestAsync(&msg)?.get()?;
    Ok((r.StatusCode()?.0 as u16, r.Content()?.ReadAsStringAsync()?.get()?.to_string()))
}

// ── 아주 작은 XML 읽기: 접두어(d:, D:, cal:)는 무시하고 이름으로 요소 속을 꺼낸다 ──

fn elems<'a>(x: &'a str, local: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(p) = x[i..].find('<') {
        let s = i + p;
        i = s + 1;
        let rest = &x[s + 1..];
        let end = rest.find(|c: char| c == '>' || c == '/' || c.is_whitespace()).unwrap_or(rest.len());
        let name = &rest[..end];
        if name.is_empty() || name.starts_with(['?', '!']) || name.rsplit(':').next() != Some(local) {
            continue;
        }
        let Some(gt) = rest.find('>') else { break };
        if rest[..gt].ends_with('/') {
            out.push("");
            continue;
        }
        let from = s + 1 + gt + 1;
        let close = format!("</{name}>");
        if let Some(q) = x[from..].find(&close) {
            out.push(&x[from..from + q]);
            i = from + q + close.len();
        }
    }
    out
}

fn unxml(s: &str) -> String {
    let s = s.trim();
    let s = match (s.find("<![CDATA["), s.rfind("]]>")) {
        (Some(a), Some(b)) if b > a => return s[a + 9..b].to_string(),
        _ => s,
    };
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&#13;", "\r").replace("&#xD;", "\r").replace("&#10;", "\n").replace("&amp;", "&")
}

fn href(x: &str, prop: &str) -> Option<String> {
    let p = elems(x, prop).into_iter().next()?;
    let h = unxml(elems(p, "href").into_iter().next()?);
    Some(if h.starts_with("http") { h } else { format!("{ROOT}{h}") })
}

pub struct NCal {
    pub url: String,
    pub name: String,
    pub color: String,
    pub writable: bool,
}

/// 캘린더 찾기: 나 → 캘린더 집 → 그 안의 캘린더들. 틀린 비밀번호면 사람이 읽을 이유를 돌려준다.
pub fn calendars(c: &HttpClient, id: &str, pw: &str) -> std::result::Result<Vec<NCal>, String> {
    let ask = |url: &str, depth: &str, q: &str| -> std::result::Result<String, String> {
        match dav(c, "PROPFIND", url, id, pw, Some(depth), Some((q, XML)), None) {
            Ok((207, b)) => Ok(b),
            Ok((401 | 403, _)) => Err("네이버가 거절했습니다. 로그인 비밀번호가 아니라 '애플리케이션 비밀번호'를 넣어 주세요".into()),
            Ok((st, _)) => Err(format!("네이버가 응답하지 않습니다({st})")),
            Err(e) => Err(format!("네이버에 닿지 않습니다: {e}")),
        }
    };
    let b = ask(&format!("{ROOT}/"), "0", r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#)?;
    let me = href(&b, "current-user-principal").ok_or("네이버 캘린더 주소를 못 찾았습니다")?;
    let b = ask(&me, "0", r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>"#)?;
    let home = href(&b, "calendar-home-set").ok_or("네이버 캘린더 목록 주소를 못 찾았습니다")?;
    let b = ask(&home, "1", r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:x="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><x:calendar-color/><c:supported-calendar-component-set/><d:current-user-privilege-set/></d:prop></d:propfind>"#)?;
    Ok(parse_cals(&b))
}

fn parse_cals(b: &str) -> Vec<NCal> {
    let mut out = Vec::new();
    for r in elems(b, "response") {
        let is_cal = elems(r, "resourcetype").iter().any(|t| !elems(t, "calendar").is_empty());
        let comps = elems(r, "supported-calendar-component-set").concat();
        if !is_cal || (!comps.trim().is_empty() && !comps.contains("VEVENT")) {
            continue; // 할 일 목록 등은 뺀다
        }
        let Some(h) = elems(r, "href").into_iter().next() else { continue };
        let h = unxml(h);
        let privs = elems(r, "current-user-privilege-set").concat();
        out.push(NCal {
            url: if h.starts_with("http") { h } else { format!("{ROOT}{h}") },
            name: elems(r, "displayname").iter().map(|s| unxml(s)).find(|s| !s.is_empty()).unwrap_or_else(|| "네이버".into()),
            color: elems(r, "calendar-color").iter().map(|s| unxml(s)).find(|s| s.starts_with('#')).map(|s| s.chars().take(7).collect()).unwrap_or_default(),
            writable: privs.trim().is_empty() || privs.contains("write") || privs.contains(":all") || privs.contains("<all"),
        });
    }
    out
}

fn zstamp(day: i64, min: i32) -> String {
    let t = min - 540; // 한국 → 세계 표준시
    let (y, m, d) = gcal::ymd(day + t.div_euclid(1440) as i64);
    let t = t.rem_euclid(1440);
    format!("{y:04}{m:02}{d:02}T{:02}{:02}00Z", t / 60, t % 60)
}

/// 한 캘린더의 from~to 일정
pub fn events(c: &HttpClient, id: &str, pw: &str, url: &str, from: i64, to: i64, color: (f32, f32, f32), acct: usize) -> std::result::Result<Vec<Event>, String> {
    let (a, b) = (zstamp(from, 0), zstamp(to + 1, 0));
    let q = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{a}" end="{b}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
    );
    match dav(c, "REPORT", url, id, pw, Some("1"), Some((&q, XML)), None) {
        Ok((207, body)) => {
            let resps = elems(&body, "response");
            let mut datas = items(&body);
            let first = datas.len();
            let hrefs: Vec<String> = resps.iter().filter_map(|r| elems(r, "href").into_iter().next()).map(unxml).filter(|h| !url.ends_with(h.as_str())).collect();
            if datas.is_empty() && !hrefs.is_empty() {
                // 목록만 주고 내용은 안 주는 서버: 주소로 한 번에 다시 받는다
                let hs: String = hrefs.iter().map(|h| format!("<d:href>{}</d:href>", h.replace('&', "&amp;"))).collect();
                let q = format!(r#"<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop>{hs}</c:calendar-multiget>"#);
                if let Ok((207, b)) = dav(c, "REPORT", url, id, pw, Some("1"), Some((&q, XML)), None) {
                    datas = items(&b);
                }
            }
            // 일정마다 원본(파일 주소·etag·ics)을 달아 둔다: 고칠 때 그대로 되돌려 보낸다
            let ev: Vec<Event> = datas.iter().flat_map(|(h, tag, d)| {
                let src = gcal::Src { acct, cal: url.to_string(), id: h.clone(), etag: tag.clone(), ics: d.clone() };
                parse_ics(d, color, from, to).into_iter().map(move |e| Event { src: src.clone(), ..e })
            }).collect();
            let mut line = format!("naver: 일정 응답 {} 자료 {}(처음 {first}) 일정 {}", resps.len(), datas.len(), ev.len());
            if ev.is_empty() {
                // 정말 비었나, 받는 방법이 틀렸나: 캘린더 안 전체 개수와 응답 앞부분을 남긴다(제목은 안 나온다)
                let all = dav(c, "PROPFIND", url, id, pw, Some("1"), Some((r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>"#, XML)), None)
                    .map(|(st, b)| format!("{st}/{}", elems(&b, "response").len().saturating_sub(1))).unwrap_or_else(|e| e.to_string());
                line += &format!(" (캘린더 안 전체 {all}, 응답 {:?})", body.chars().take(200).collect::<String>());
            }
            crate::log(&line);
            Ok(ev)
        }
        Ok((st, _)) => Err(format!("{st}")),
        Err(e) => Err(e.to_string()),
    }
}

/// 응답 하나하나 → (파일 주소, etag, ics). 내용이 없는 응답은 뺀다.
fn items(body: &str) -> Vec<(String, String, String)> {
    elems(body, "response").into_iter().filter_map(|r| {
        let d = unxml(elems(r, "calendar-data").into_iter().next()?);
        let h = unxml(elems(r, "href").into_iter().next().unwrap_or(""));
        let h = if h.starts_with("http") { h } else { format!("{ROOT}{h}") };
        d.contains("BEGIN:").then(|| (h, elems(r, "getetag").into_iter().next().map(unxml).unwrap_or_default(), d))
    }).collect()
}

fn esc(s: &str) -> String {
    s.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace('\n', "\\n")
}

fn when(day: i64, start: i32, ed: i64, em: i32) -> String {
    if start < 0 {
        let ds = |z: i64| { let (y, m, d) = gcal::ymd(z); format!("{y:04}{m:02}{d:02}") };
        format!("DTSTART;VALUE=DATE:{}\r\nDTEND;VALUE=DATE:{}", ds(day), ds(ed + 1))
    } else {
        format!("DTSTART:{}\r\nDTEND:{}", zstamp(day, start), zstamp(ed, em))
    }
}

/// 원본 ics 에서 제목·시각·학교 색만 바꾼다(나머지 — 알림·설명·장소 — 는 그대로). 되풀이 일정은 None.
pub fn edit_ics(ics: &str, title: &str, day: i64, start: i32, ed: i64, em: i32, school: bool) -> Option<String> {
    // 접힌 줄을 펴고 고친다(펴도 같은 뜻이다)
    let mut lines: Vec<String> = Vec::new();
    for raw in ics.split('\n') {
        let l = raw.trim_end_matches('\r');
        match lines.last_mut() {
            Some(last) if l.starts_with([' ', '\t']) => last.push_str(&l[1..]),
            _ => lines.push(l.to_string()),
        }
    }
    let name = |l: &str| l.split([':', ';']).next().unwrap_or("").to_ascii_uppercase();
    if lines.iter().any(|l| matches!(name(l).as_str(), "RRULE" | "RECURRENCE-ID")) || lines.iter().filter(|l| *l == "BEGIN:VEVENT").count() != 1 {
        return None;
    }
    let (mut out, mut depth) = (Vec::new(), 0); // depth: VEVENT 바로 안이면 1(VALARM 안은 2)
    for l in lines {
        if l == "BEGIN:VEVENT" || (depth > 0 && l.starts_with("BEGIN:")) {
            depth += 1;
        } else if depth == 1 && l == "END:VEVENT" {
            out.push(format!("{}\r\nSUMMARY:{}", when(day, start, ed, em), esc(title)));
            if school {
                out.push("COLOR:purple\r\nCATEGORIES:학교".into());
            }
            depth = 0;
        } else if depth > 1 && l.starts_with("END:") {
            depth -= 1;
        } else if depth == 1 && (matches!(name(&l).as_str(), "DTSTART" | "DTEND" | "DURATION" | "SUMMARY" | "COLOR") || l == "CATEGORIES:학교") {
            continue;
        }
        out.push(l);
    }
    Some(out.join("\r\n") + "\r\n")
}

/// 받은 일정 하나 고치기: 같은 주소·같은 UID 로 덮어쓴다. etag 가 다르면(그새 다른 곳에서 고쳤으면) 네이버가 거절한다.
pub fn edit(c: &HttpClient, id: &str, pw: &str, ev: &Event, title: &str, day: i64, start: i32, school: bool) -> std::result::Result<(), String> {
    let (ed, em) = gcal::moved_end(ev, day, start);
    let ics = edit_ics(&ev.src.ics, title, day, start, ed, em, school).ok_or("되풀이 일정은 네이버 캘린더에서 고쳐 주세요")?;
    let tag = (!ev.src.etag.is_empty()).then(|| ("If-Match", ev.src.etag.as_str()));
    match dav(c, "PUT", &ev.src.id, id, pw, None, Some((&ics, "text/calendar")), tag) {
        Ok((200 | 201 | 204, _)) => Ok(()),
        Ok((412, _)) => Err("그새 다른 곳에서 바뀌었습니다. 다시 받은 뒤 고쳐 주세요".into()),
        Ok((st, b)) => Err(format!("({st}) {}", b.chars().take(80).collect::<String>())),
        Err(e) => Err(e.to_string()),
    }
}

/// 받은 일정 하나 지우기
pub fn delete(c: &HttpClient, id: &str, pw: &str, ev: &Event) -> std::result::Result<(), String> {
    let tag = (!ev.src.etag.is_empty()).then(|| ("If-Match", ev.src.etag.as_str()));
    match dav(c, "DELETE", &ev.src.id, id, pw, None, None, tag) {
        Ok((200 | 204, _)) => Ok(()),
        r => Err(format!("{:?}", r.map(|x| x.0))),
    }
}

/// 일정 하나 넣기
pub fn add(c: &HttpClient, id: &str, pw: &str, url: &str, title: &str, day: i64, start: i32, end: i32, school: bool) -> std::result::Result<String, String> {
    // 아이디는 영숫자만(‘@notch-cat’ 이 붙은 아이디는 네이버가 403 으로 거절했다, 2026-11-13)
    let uid: String = format!("notchcat{}", gcal::random(40).chars().filter(|c| c.is_ascii_alphanumeric()).take(24).collect::<String>());
    let esc = title.replace('\\', "\\\\").replace(';', "\\;").replace(',', "\\,").replace('\n', "\\n");
    let (now_d, now_m) = gcal::today();
    let when = if start < 0 {
        let ds = |z: i64| { let (y, m, d) = gcal::ymd(z); format!("{y:04}{m:02}{d:02}") };
        format!("DTSTART;VALUE=DATE:{}\r\nDTEND;VALUE=DATE:{}", ds(day), ds(day + 1))
    } else {
        let (ed, em) = if end > start { (day, end) } else { (day + (start + 60) as i64 / 1440, (start + 60) % 1440) };
        format!("DTSTART:{}\r\nDTEND:{}", zstamp(day, start), zstamp(ed, em))
    };
    let ics = format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//notch-cat//KO\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nDTSTAMP:{}\r\n{when}\r\nSUMMARY:{esc}\r\n{}END:VEVENT\r\nEND:VCALENDAR\r\n", zstamp(now_d, now_m), if school { "COLOR:purple\r\nCATEGORIES:학교\r\n" } else { "" });
    let u = format!("{}{}.ics", if url.ends_with('/') { url.to_string() } else { format!("{url}/") }, gcal::enc(&uid));
    match dav(c, "PUT", &u, id, pw, None, Some((&ics, "text/calendar")), Some(("If-None-Match", "*"))) {
        Ok((200 | 201 | 204, _)) => Ok(u),
        Ok((st, b)) => Err(format!("({st}) {}", b.chars().take(80).collect::<String>())),
        Err(e) => Err(e.to_string()),
    }
}

// ── 일정 파일(iCalendar) 읽기 ──

/// "20261115" / "20261115T140000" / "...Z"(세계 표준시) → (날, 분). 날짜만이면 분 -1. TZID 는 한국으로 본다.
fn dt(v: &str) -> Option<(i64, i32)> {
    let v = v.trim();
    let n = |a: usize, b: usize| v.get(a..b).and_then(|s| s.parse::<u32>().ok());
    let day = gcal::days(n(0, 4)? as i32, n(4, 6)?, n(6, 8)?);
    if v.len() < 13 {
        return Some((day, -1));
    }
    let mut t = (n(9, 11)? * 60 + n(11, 13)?) as i32;
    if v.ends_with('Z') {
        t += 540;
    }
    Some((day + t.div_euclid(1440) as i64, t.rem_euclid(1440)))
}

fn dur(v: &str) -> i32 {
    let (mut total, mut num, mut neg) = (0i32, 0i32, false);
    let mut in_time = false;
    for ch in v.chars() {
        match ch {
            '-' => neg = true,
            'T' => in_time = true,
            '0'..='9' => num = num * 10 + ch as i32 - '0' as i32,
            'W' => (total, num) = (total + num * 7 * 1440, 0),
            'D' => (total, num) = (total + num * 1440, 0),
            'H' => (total, num) = (total + num * 60, 0),
            'M' if in_time => (total, num) = (total + num, 0),
            'S' => num = 0,
            _ => {}
        }
    }
    if neg { -total } else { total }
}

fn untext(s: &str) -> String {
    s.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")
}

/// 일정 COLOR(이름이나 #rrggbb) → 색. 모르는 이름이면 None(캘린더 색 그대로).
fn css_color(v: &str) -> Option<(f32, f32, f32)> {
    let v = v.trim().to_ascii_lowercase();
    if v.starts_with('#') {
        return v.get(..7).map(gcal::hex_color); // 글자 경계가 아니면(한글 등) None → 캘린더 색
    }
    Some(match v.as_str() {
        "orangered" | "tomato" | "darkorange" | "orange" | "coral" => (0.96, 0.32, 0.12),
        "red" | "crimson" => (0.84, 0.0, 0.0),
        "green" | "seagreen" | "forestgreen" => (0.04, 0.5, 0.26),
        "blue" | "royalblue" | "dodgerblue" => (0.25, 0.32, 0.71),
        "purple" | "darkviolet" => gcal::SCHOOL,
        "gold" | "yellow" => (0.96, 0.75, 0.15),
        _ => return None,
    })
}

const WD: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/// 되풀이(RRULE)를 from~to 사이 시작 날들로 편다. 처음 날 d0 도 셈에 든다.
fn expand(rule: &str, d0: i64, from: i64, to: i64, ex: &[i64]) -> Vec<i64> {
    let get = |k: &str| rule.split(';').find_map(|p| p.strip_prefix(k).and_then(|r| r.strip_prefix('=')));
    let freq = get("FREQ").unwrap_or("");
    let iv = get("INTERVAL").and_then(|s| s.parse::<i64>().ok()).unwrap_or(1).max(1);
    let count = get("COUNT").and_then(|s| s.parse::<usize>().ok());
    let until = get("UNTIL").and_then(dt).map(|d| d.0);
    let byday: Vec<(i32, usize)> = get("BYDAY").unwrap_or("").split(',').filter_map(|s| {
        let s = s.trim();
        let w = WD.iter().position(|d| s.ends_with(d))?;
        Some((s[..s.len() - 2].parse::<i32>().unwrap_or(0), w))
    }).collect();
    let bymd: Vec<i64> = get("BYMONTHDAY").unwrap_or("").split(',').filter_map(|s| s.trim().parse().ok()).collect();
    let (y0, m0, dd0) = gcal::ymd(d0);
    let mut out = Vec::new();
    let mut n = 0usize;
    let mut take = |c: i64, out: &mut Vec<i64>| -> bool {
        // 거짓이면 그만
        if c < d0 {
            return true;
        }
        if c > to || until.is_some_and(|u| c > u) {
            return false;
        }
        n += 1;
        if count.is_some_and(|k| n > k) {
            return false;
        }
        if c >= from && !ex.contains(&c) {
            out.push(c);
        }
        true
    };
    // 매일 되풀이(횟수 제한 없음)는 from 근처부터 센다 — 0부터 세면 2,000일(약 5년) 넘은 일정이 사라진다
    let k0 = if freq == "DAILY" && count.is_none() { ((from - d0) / iv - 1).max(0) } else { 0 };
    'outer: for k in k0..k0 + 2000 {
        let mut days: Vec<i64> = Vec::new();
        match freq {
            "DAILY" => days.push(d0 + k * iv),
            "WEEKLY" => {
                let ws = d0 - gcal::weekday(d0) as i64 + 7 * iv * k;
                if byday.is_empty() {
                    days.push(d0 + 7 * iv * k);
                } else {
                    let mut w: Vec<usize> = byday.iter().map(|b| b.1).collect();
                    w.sort();
                    days.extend(w.iter().map(|&x| ws + x as i64));
                }
            }
            "MONTHLY" | "YEARLY" => {
                let step = if freq == "MONTHLY" { iv } else { 12 * iv };
                let mi = (y0 * 12 + m0 as i32 - 1) as i64 + step * k;
                let (y, m) = (mi.div_euclid(12) as i32, (mi.rem_euclid(12) + 1) as u32);
                let len = crate::entry::month_len(y, m);
                let first = gcal::days(y, m, 1);
                if !byday.is_empty() && freq == "MONTHLY" {
                    for &(nth, w) in &byday {
                        let all: Vec<i64> = (0..len).map(|i| first + i).filter(|&z| gcal::weekday(z) == w).collect();
                        let pick = if nth > 0 { all.get(nth as usize - 1) } else if nth < 0 { all.len().checked_sub((-nth) as usize).and_then(|i| all.get(i)) } else { None };
                        if let Some(&z) = pick {
                            days.push(z);
                        } else if nth == 0 {
                            days.extend(all);
                        }
                    }
                } else {
                    let mds = if bymd.is_empty() || freq == "YEARLY" { vec![dd0 as i64] } else { bymd.clone() };
                    for md in mds {
                        let md = if md < 0 { len + 1 + md } else { md };
                        if (1..=len).contains(&md) {
                            days.push(first + md - 1);
                        }
                    }
                }
                days.sort();
            }
            _ => break,
        }
        for c in days {
            if !take(c, &mut out) {
                break 'outer;
            }
        }
    }
    out
}

/// iCalendar 글 → from~to 에 걸친 일정들(되풀이는 펴고, 따로 고친 회차는 그것으로 바꾼다)
pub fn parse_ics(ics: &str, color: (f32, f32, f32), from: i64, to: i64) -> Vec<Event> {
    let mut lines: Vec<String> = Vec::new();
    for raw in ics.split('\n') {
        let l = raw.trim_end_matches('\r');
        match lines.last_mut() {
            Some(last) if l.starts_with([' ', '\t']) => last.push_str(&l[1..]),
            _ => lines.push(l.to_string()),
        }
    }
    let mut blocks: Vec<Vec<(String, String, String)>> = Vec::new();
    let (mut cur, mut inner): (Option<Vec<(String, String, String)>>, i32) = (None, 0);
    for l in &lines {
        if l == "BEGIN:VEVENT" {
            cur = Some(Vec::new());
        } else if l == "END:VEVENT" {
            blocks.extend(cur.take());
        } else if l.starts_with("BEGIN:") && cur.is_some() {
            inner += 1;
        } else if l.starts_with("END:") && cur.is_some() {
            inner -= 1;
        } else if let (Some(p), 0) = (cur.as_mut(), inner) {
            // 이름;매개변수:값 (따옴표 안의 ':' 는 건너뛴다)
            let mut q = false;
            let Some(ci) = l.char_indices().find(|&(_, ch)| { if ch == '"' { q = !q; } ch == ':' && !q }).map(|(i, _)| i) else { continue };
            let (head, val) = (&l[..ci], &l[ci + 1..]);
            let (name, params) = head.split_once(';').unwrap_or((head, ""));
            p.push((name.to_ascii_uppercase(), params.to_string(), val.to_string()));
        }
    }
    let mut out: Vec<(Event, String, bool)> = Vec::new(); // (일정, uid, 되풀이로 만든 것)
    let mut moved: Vec<(String, i64)> = Vec::new();
    for b in &blocks {
        let get = |k: &str| b.iter().find(|p| p.0 == k).map(|p| p.2.as_str());
        if get("STATUS") == Some("CANCELLED") {
            // 취소된 회차도 '옮김'으로 적어 둬야 되풀이로 만든 그날이 빠진다
            if let Some(r) = get("RECURRENCE-ID").and_then(dt) {
                moved.push((get("UID").unwrap_or("").to_string(), r.0));
            }
            continue;
        }
        let Some((d0, s0)) = get("DTSTART").and_then(dt) else { continue };
        let (mut d1, e1) = match get("DTEND").and_then(dt) {
            Some(e) => e,
            None => {
                let m = get("DURATION").map(dur).unwrap_or(if s0 < 0 { 1440 } else { 0 });
                let t = if s0 < 0 { m } else { s0 + m };
                (d0 + t.div_euclid(1440) as i64, if s0 < 0 { -1 } else { t.rem_euclid(1440) })
            }
        };
        if s0 < 0 {
            d1 -= 1; // 종일 일정의 끝 날짜는 '다음 날'로 온다
        }
        let uid = get("UID").unwrap_or("").to_string();
        let ev = Event {
            title: get("SUMMARY").map(untext).filter(|s| !s.is_empty()).unwrap_or_else(|| "(제목 없음)".into()),
            place: get("LOCATION").map(untext).unwrap_or_default(),
            day: d0,
            start: s0,
            end_day: d1.max(d0),
            end: e1,
            color: get("COLOR").and_then(css_color).unwrap_or(color),
            memo: get("DESCRIPTION").map(untext).unwrap_or_default(),
            src: Default::default(),
        };
        if let Some(r) = get("RECURRENCE-ID").and_then(dt) {
            moved.push((uid.clone(), r.0));
        }
        match get("RRULE").filter(|_| get("RECURRENCE-ID").is_none()) {
            Some(rule) => {
                let ex: Vec<i64> = b.iter().filter(|p| p.0 == "EXDATE").flat_map(|p| p.2.split(',').filter_map(dt).map(|d| d.0).collect::<Vec<_>>()).collect();
                let span = ev.end_day - ev.day;
                for z in expand(rule, d0, from - span, to, &ex) {
                    out.push((Event { day: z, end_day: z + span, ..ev.clone() }, uid.clone(), true));
                }
            }
            None => {
                if ev.end_day >= from && ev.day <= to {
                    out.push((ev, uid, false));
                }
            }
        }
    }
    out.into_iter().filter(|(e, u, gen)| !*gen || !moved.contains(&(u.clone(), e.day))).map(|x| x.0).collect()
}

/// 아이디·비밀번호 묻는 창(윈도우 기본 창). 취소하면 None.
pub fn ask(owner: isize) -> Option<(String, String)> {
    use windows::Win32::Security::Credentials::*;
    let msg: Vec<u16> = "사용자 이름: 네이버 아이디
암호: 네이버에서 만든 '애플리케이션 비밀번호'(로그인 비밀번호 아님) ".encode_utf16().collect();
    let cap: Vec<u16> = "노치 고양이 - 네이버 캘린더 연결\0".encode_utf16().collect();
    let info = CREDUI_INFOW { cbSize: std::mem::size_of::<CREDUI_INFOW>() as u32, hwndParent: windows::Win32::Foundation::HWND(owner as _), pszMessageText: PCWSTR(msg.as_ptr()), pszCaptionText: PCWSTR(cap.as_ptr()), ..Default::default() };
    let (mut user, mut pass) = ([0u16; 514], [0u16; 257]);
    let target: Vec<u16> = "caldav.calendar.naver.com\0".encode_utf16().collect();
    let r = unsafe {
        CredUIPromptForCredentialsW(Some(&info), PCWSTR(target.as_ptr()), None, 0, &mut user, &mut pass, None, CREDUI_FLAGS_GENERIC_CREDENTIALS | CREDUI_FLAGS_ALWAYS_SHOW_UI | CREDUI_FLAGS_DO_NOT_PERSIST | CREDUI_FLAGS_EXCLUDE_CERTIFICATES)
    };
    let s = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]).trim().to_string();
    let (u, p) = (s(&user), s(&pass));
    pass.fill(0);
    crate::log(&format!("naver: 입력 창 결과 {} (아이디 {}자, 비밀번호 {}자)", r.0, u.chars().count(), p.chars().count()));
    (r.0 == 0 && !u.is_empty() && !p.is_empty()).then(|| (u.trim_end_matches("@naver.com").to_string(), p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_dav_and_ics() {
        assert_eq!(b64(b"ab:c"), "YWI6Yw==");
        let x = r#"<d:multistatus xmlns:d="DAV:"><d:response><d:href>/calendar/u/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response><D:response><D:href>/calendar/u/1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>내 캘린더</D:displayname><x:calendar-color>#FF5500FF</x:calendar-color></D:prop></D:propstat></D:response></d:multistatus>"#;
        let c = parse_cals(x);
        assert_eq!(c.len(), 1);
        assert_eq!((c[0].url.as_str(), c[0].name.as_str(), c[0].color.as_str()), ("https://caldav.calendar.naver.com/calendar/u/1/", "내 캘린더", "#FF5500"));
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20261115T050000Z\r\nDTEND:20261115T060000Z\r\nSUMMARY:치과\\, 예약\r\nDESCRIPTION:줄1\\n줄\r\n 2\r\nBEGIN:VALARM\r\nDESCRIPTION:알림\r\nEND:VALARM\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART;VALUE=DATE:20261101\r\nDTEND;VALUE=DATE:20261102\r\nRRULE:FREQ=WEEKLY;BYDAY=SU,WE;COUNT=4\r\nEXDATE;VALUE=DATE:20261104\r\nSUMMARY:운동\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nRECURRENCE-ID;VALUE=DATE:20261108\r\nDTSTART;VALUE=DATE:20261109\r\nDTEND;VALUE=DATE:20261110\r\nSUMMARY:운동(옮김)\r\nEND:VEVENT\r\nEND:VCALENDAR";
        let (from, to) = (gcal::days(2026, 10, 1), gcal::days(2026, 12, 31));
        let ev = parse_ics(ics, (0.0, 0.0, 0.0), from, to);
        let d = |m, d| gcal::days(2026, m, d);
        assert_eq!((ev[0].title.as_str(), ev[0].day, ev[0].start, ev[0].end, ev[0].memo.as_str()), ("치과, 예약", d(11, 15), 840, 900, "줄1\n줄2"));
        let days: Vec<(i64, &str)> = ev[1..].iter().map(|e| (e.day, e.title.as_str())).collect();
        // 11/1(일) 11/4(수, 뺌) 11/8(일, 11/9로 옮김) 11/11(수) → 4회째에서 끝
        assert_eq!(days, vec![(d(11, 1), "운동"), (d(11, 11), "운동"), (d(11, 9), "운동(옮김)")]);
        // 매달 둘째 화요일, 매년
        assert_eq!(expand("FREQ=MONTHLY;BYDAY=2TU;COUNT=3", d(11, 10), from, to, &[]), vec![d(11, 10), d(12, 8)]);
        assert_eq!(expand("FREQ=YEARLY", gcal::days(2020, 11, 20), from, to, &[]), vec![d(11, 20)]);
        assert_eq!(dur("PT1H30M"), 90);
    }

    #[test]
    fn codex_edge_cases() {
        let d = |y, m, d| gcal::days(y, m, d);
        // 한글이 섞인 색 이름에서 멈추지 않는다
        assert_eq!(css_color("#ab가나"), None);
        // 5년 넘게 매일 되풀이도 이번 달에 보인다
        assert_eq!(expand("FREQ=DAILY", d(2018, 1, 1), d(2026, 11, 1), d(2026, 11, 3), &[]), vec![d(2026, 11, 1), d(2026, 11, 2), d(2026, 11, 3)]);
        // 되풀이 중 한 회차를 취소(STATUS:CANCELLED)하면 그날은 빠진다
        let ics = "BEGIN:VEVENT\r\nUID:c\r\nDTSTART;VALUE=DATE:20261101\r\nDTEND;VALUE=DATE:20261102\r\nRRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:x\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:c\r\nRECURRENCE-ID;VALUE=DATE:20261102\r\nDTSTART;VALUE=DATE:20261102\r\nSTATUS:CANCELLED\r\nEND:VEVENT";
        let ev = parse_ics(ics, (0.0, 0.0, 0.0), d(2026, 10, 1), d(2026, 12, 31));
        assert_eq!(ev.iter().map(|e| e.day).collect::<Vec<_>>(), vec![d(2026, 11, 1), d(2026, 11, 3)]);
    }

    #[test]
    fn edits_ics() {
        let d = gcal::days(2026, 12, 9);
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x1\r\nDTSTART:20261209T010000Z\r\nDTEND:20261209T020000Z\r\nSUMMARY:옛 제목\r\nCOLOR:purple\r\nCATEGORIES:학교\r\nDESCRIPTION:긴 설명\r\n 이어짐\r\nBEGIN:VALARM\r\nTRIGGER:-PT10M\r\nDESCRIPTION:알림\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let out = edit_ics(ics, "새, 제목", d + 1, 600, d + 1, 660, false).unwrap();
        let ev = parse_ics(&out, (0.0, 0.0, 0.0), d - 5, d + 5);
        assert_eq!((ev.len(), ev[0].title.as_str(), ev[0].day, ev[0].start, ev[0].end, ev[0].memo.as_str()), (1, "새, 제목", d + 1, 600, 660, "긴 설명이어짐"));
        assert!(out.contains("UID:x1") && out.contains("TRIGGER:-PT10M") && out.contains("DESCRIPTION:알림") && !out.contains("purple") && !out.contains("학교"));
        assert_eq!(parse_ics(&edit_ics(ics, "t", d, -1, d, -1, true).unwrap(), (0.0, 0.0, 0.0), d - 5, d + 5)[0].color, gcal::SCHOOL);
        assert_eq!(edit_ics("BEGIN:VEVENT\r\nUID:r\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT", "t", d, -1, d, -1, false), None);
        let x = r#"<d:multistatus xmlns:d="DAV:"><d:response><d:href>/c/u/1/a.ics</d:href><d:propstat><d:prop><d:getetag>&quot;e1&quot;</d:getetag><c:calendar-data>BEGIN:VCALENDAR</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>"#;
        assert_eq!(items(x), vec![("https://caldav.calendar.naver.com/c/u/1/a.ics".to_string(), "\"e1\"".to_string(), "BEGIN:VCALENDAR".to_string())]);
    }

    #[test]
    #[ignore] // 화면: 입력 창이 뜨는지(밖에서 창을 닫으면 None)
    fn dialog_opens() {
        assert_eq!(ask(0), None);
    }

    #[test]
    #[ignore] // 네트워크: 틀린 비밀번호면 '맞지 않습니다'가 나와야 한다(통로 자체는 열림)
    fn live_wrong_password() {
        let c = windows::Web::Http::Filters::HttpBaseProtocolFilter::new().and_then(|f| { f.SetAllowUI(false)?; HttpClient::Create(&f) }).unwrap();
        let r = calendars(&c, "nobody_test_x", "wrong");
        println!("{:?}", r.as_ref().err());
        assert!(r.err().unwrap().starts_with("네이버가 거절했습니다"));
    }

    #[test]
    #[ignore] // 이 PC 에 연결된 네이버 계정으로 실제 받기(비밀번호는 찍지 않는다)
    fn live_my_naver() {
        let c = windows::Web::Http::Filters::HttpBaseProtocolFilter::new().and_then(|f| { f.SetAllowUI(false)?; HttpClient::Create(&f) }).unwrap();
        let (now, _) = gcal::today();
        for (k, pw) in gcal::load_accounts() {
            let Some(id) = k.strip_prefix(TAG) else { continue };
            for cal in calendars(&c, id, &pw).unwrap() {
                println!("캘린더 {} 쓰기 {} {}", cal.name, cal.writable, cal.url.rsplit('/').nth(1).unwrap_or(""));
                match events(&c, id, &pw, &cal.url, now - 45, now + 70, (0.0, 0.0, 0.0), 0) {
                    Ok(v) => println!("  일정 {}", v.len()),
                    Err(e) => println!("  실패 {e}"),
                }
            }
        }
    }

    #[test]
    #[ignore] // 이 PC 의 네이버 '내 캘린더'에 시험 일정을 하나 넣었다가 바로 지운다(여러 번 연달아 돌리면 네이버가 한동안 403 으로 막는다)
    fn live_add_then_delete() {
        let c = windows::Web::Http::Filters::HttpBaseProtocolFilter::new().and_then(|f| { f.SetAllowUI(false)?; HttpClient::Create(&f) }).unwrap();
        let (now, _) = gcal::today();
        for (k, pw) in gcal::load_accounts() {
            let Some(id) = k.strip_prefix(TAG) else { continue };
            let cal = calendars(&c, id, &pw).unwrap().into_iter().next().unwrap();
            let r = add(&c, id, &pw, &cal.url, "노치 시험(곧 지움)", now + 1, 600, -1, false);
            println!("넣기 {:?}", r);
            if let Ok(u) = r {
                println!("지우기 {:?}", dav(&c, "DELETE", &u, id, &pw, None, None, None).map(|x| x.0));
            }
        }
    }
}
