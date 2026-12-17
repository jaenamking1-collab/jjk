// 구글 캘린더: 계정마다 브라우저에서 '계정 선택 → 허용'으로 연결하고(OAuth, 내 PC 안에서 받는 방식),
// 앞뒤 몇 주 일정을 5분마다 받아 오며, 노치에서 넣은 일정을 그 캘린더에 바로 넣는다.
// - 등록증(client id·secret): 빌드 때 NOTCH_GOOGLE_ID·NOTCH_GOOGLE_SECRET, 없으면 실행 파일 옆이나
//   %APPDATA%\notch-cat 의 google_client.json(구글 클라우드에서 받은 그 파일). 공개 저장소에는 두지 않는다.
// - 로그인 정보(갱신 열쇠)는 %APPDATA%\notch-cat\google.dat 에 윈도우 암호화(DPAPI)로. 이 PC·이 사용자만 풀 수 있다.
use std::io::{Read, Write};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::core::{Result, HSTRING, PCWSTR};
use windows::Foundation::Uri;
use windows::Storage::Streams::UnicodeEncoding;
use windows::Web::Http::{HttpClient, HttpMethod, HttpRequestMessage, HttpStringContent};

// ── 날짜 셈(한국 시각 기준). 날짜는 1970-01-01 부터 센 날 수로 다룬다. ──

pub fn days(y: i32, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y } as i64;
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn ymd(z: i64) -> (i32, u32, u32) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    ((yoe + era * 400 + (m <= 2) as i64) as i32, m, d)
}

/// 0 = 일요일
pub fn weekday(z: i64) -> usize {
    (z + 4).rem_euclid(7) as usize
}

pub const WEEK: [&str; 7] = ["일", "월", "화", "수", "목", "금", "토"];

/// "2026-11-12T10:00:00+09:00" / "2026-11-12T01:00:00Z" → 한국 시각 (날, 분). "2026-11-12" → (날, -1) = 종일
pub fn parse_when(s: &str) -> Option<(i64, i32)> {
    let num = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let day = days(num(0, 4)? as i32, num(5, 7)? as u32, num(8, 10)? as u32);
    if s.len() == 10 {
        return Some((day, -1));
    }
    let mut min = num(11, 13)? * 60 + num(14, 16)?;
    let tz = s.get(19..).unwrap_or("").trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let off = match tz {
        "" | "Z" => 0,
        t => {
            let sign = if t.starts_with('-') { -1 } else { 1 };
            sign * (t.get(1..3)?.parse::<i64>().ok()? * 60 + t.get(4..6)?.parse::<i64>().ok()?)
        }
    };
    min += 540 - off; // 한국 시각으로
    Some((day + min.div_euclid(1440), min.rem_euclid(1440) as i32))
}

pub fn rfc3339(day: i64, min: i32) -> String {
    let (y, m, d) = ymd(day);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:00+09:00", min / 60, min % 60)
}

pub fn date_str(day: i64) -> String {
    let (y, m, d) = ymd(day);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn today() -> (i64, i32) {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    (days(t.wYear as i32, t.wMonth as u32, t.wDay as u32), t.wHour as i32 * 60 + t.wMinute as i32)
}

// ── 받은 것 ──

/// 일정의 원본(고칠 때 쓴다). 구글: 캘린더 id·일정 id. 네이버: 캘린더 주소·일정 파일 주소(id)·etag·원본 ics.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Src {
    pub acct: usize, // 계정 번호(load_accounts 순서)
    pub cal: String,
    pub id: String,
    pub etag: String,
    pub ics: String,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Event {
    pub title: String,
    pub place: String,
    pub day: i64,     // 시작 날
    pub start: i32,   // 시작 분(종일이면 -1)
    pub end_day: i64, // 끝 날(종일이면 마지막 날 포함)
    pub end: i32,
    pub color: (f32, f32, f32),
    pub memo: String, // 설명(태그를 걷어 낸 글)
    pub src: Src,
}

#[derive(Clone, Debug)]
pub struct CalInfo {
    pub account: usize,
    pub id: String,
    pub name: String,
    pub color: (f32, f32, f32),
    pub writable: bool,
}

#[derive(Default, Clone)]
pub struct Cal {
    pub ready: bool,           // 등록증이 있다
    pub accounts: Vec<String>, // 연결한 계정(메일 주소)
    pub cals: Vec<CalInfo>,
    pub events: Vec<Event>,
    pub note: String, // 오류·안내(비어 있으면 정상)
    pub stamp: String,
    pub seen: Option<Instant>,
    pub ver: u64,
}

impl Cal {
    /// 그날 걸친 일정(종일 먼저, 그다음 시각순)
    pub fn on(&self, day: i64) -> Vec<&Event> {
        let mut v: Vec<&Event> = self.events.iter().filter(|e| e.day <= day && day <= e.end_day).collect();
        v.sort_by_key(|e| (e.start >= 0, e.start, e.title.clone()));
        v
    }
}

pub enum Cmd {
    Login,
    Refresh,
    Add { cal: usize, title: String, day: i64, start: i32, end: i32, school: bool }, // start -1 = 종일, school = 학교일정 색
    Naver { id: String, pw: String }, // 네이버 캘린더 연결(아이디·애플리케이션 비밀번호)
    Edit { ev: Event, title: String, day: i64, start: i32, school: bool }, // 원래 일정(ev.src)을 고친다. 길이는 그대로 둔다
    Delete(Event), // 원래 일정을 지운다(지금은 시험 뒷정리만 쓴다 — 단추는 없다)
}

pub fn hex_color(s: &str) -> (f32, f32, f32) {
    let h = |i: usize| u8::from_str_radix(s.get(i..i + 2).unwrap_or("88"), 16).unwrap_or(0x88) as f32 / 255.0;
    if s.len() == 7 { (h(1), h(3), h(5)) } else { (0.53, 0.6, 0.7) }
}

/// 같은 일정(제목 — 띄어쓰기·대소문자 무시 — 과 시작·끝이 같다)이 여러 캘린더에 있으면 처음 것 하나만 남긴다.
/// 원본 캘린더에서 지우지는 않는다(어느 쪽이 원본인지 노치가 알 수 없다).
pub fn dedup(events: &mut Vec<Event>) {
    let key = |e: &Event| (e.title.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase(), e.day, e.start, e.end_day, e.end);
    let mut seen = std::collections::HashSet::new();
    events.retain(|e| seen.insert(key(e)));
}

/// 구글 일정 설명(HTML 이 섞여 온다) → 보통 글. <br>·</p> 는 줄바꿈, 나머지 태그는 지운다.
pub fn plain(s: &str) -> String {
    let s = s.replace("<br>", "
").replace("<br/>", "
").replace("<br />", "
").replace("</p>", "
").replace("</li>", "
");
    let mut out = String::new();
    let mut tag = false;
    for c in s.chars() {
        match c {
            '<' => tag = true,
            '>' if tag => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    let out = out.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    out.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("
")
}

/// 학교일정 색: 구글 일정 색 3번(포도색·보라). 네이버에는 COLOR:purple 로 적는다.
/// 처음엔 귤색(6)이었는데 개인 기본 캘린더(진분홍 #ff2968)와 작은 막대에서 구별이 안 됐다(2026-11-13).
pub const SCHOOL_ID: &str = "3";
pub const SCHOOL: (f32, f32, f32) = (0.557, 0.141, 0.667);

/// 구글 일정 색 번호 → 색(구글 캘린더 기본 팔레트)
pub fn event_color(id: &str) -> Option<(f32, f32, f32)> {
    let hex = match id {
        "1" => "#7986cb", "2" => "#33b679", "3" => "#8e24aa", "4" => "#e67c73", "5" => "#f6bf26", "6" => "#f4511e",
        "7" => "#039be5", "8" => "#616161", "9" => "#3f51b5", "10" => "#0b8043", "11" => "#d50000", _ => return None,
    };
    Some(hex_color(hex))
}

/// 구글에 넣을 일정. start -1 이면 종일(day ~ last_day), 아니면 시각(끝이 없으면 1시간).
pub fn google_body(title: &str, day: i64, start: i32, end: i32, last_day: i64, school: bool) -> Value {
    let mut b = if start < 0 {
        json!({"summary": title, "start": {"date": date_str(day)}, "end": {"date": date_str(last_day.max(day) + 1)}})
    } else {
        let (ed, em) = if end > start { (day, end) } else { (day + (start + 60) as i64 / 1440, (start + 60) % 1440) };
        json!({"summary": title, "start": {"dateTime": rfc3339(day, start), "timeZone": "Asia/Seoul"}, "end": {"dateTime": rfc3339(ed, em), "timeZone": "Asia/Seoul"}})
    };
    if school {
        b["colorId"] = json!(SCHOOL_ID);
    }
    b
}

/// 고친 일정의 새 끝. 원래 길이(종일이면 날 수, 시각이면 분)를 그대로 둔다. → (끝 날, 끝 분)
pub fn moved_end(ev: &Event, day: i64, start: i32) -> (i64, i32) {
    if start < 0 {
        let span = if ev.start < 0 { ev.end_day - ev.day } else { 0 };
        return (day + span, -1);
    }
    let len = if ev.start < 0 { 60 } else { ((ev.end_day - ev.day) * 1440) as i32 + ev.end - ev.start };
    let t = day * 1440 + (start + len.max(1)) as i64;
    (t.div_euclid(1440), t.rem_euclid(1440) as i32)
}

/// 구글에 보낼 고침(PATCH). 학교일정을 끄면 색을 원래 캘린더 색으로 돌린다.
pub fn edit_body(ev: &Event, title: &str, day: i64, start: i32, school: bool) -> Value {
    let (ed, em) = moved_end(ev, day, start);
    let mut b = google_body(title, day, start, -1, ed, school);
    if start >= 0 {
        b["end"]["dateTime"] = json!(rfc3339(ed, em));
    }
    if !school && ev.color == SCHOOL {
        b["colorId"] = Value::Null;
    }
    b
}

/// 일정 목록 응답 → 일정들
pub fn parse_events(body: &str, color: (f32, f32, f32), src: &Src) -> Vec<Event> {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let mut out = Vec::new();
    for e in v["items"].as_array().into_iter().flatten() {
        if e["status"].as_str() == Some("cancelled") {
            continue;
        }
        let when = |k: &str| e[k]["dateTime"].as_str().or(e[k]["date"].as_str()).and_then(parse_when);
        let (Some((d0, s0)), Some((mut d1, e1))) = (when("start"), when("end")) else { continue };
        if s0 < 0 {
            d1 -= 1; // 종일 일정의 끝 날짜는 '다음 날'로 온다
        }
        out.push(Event { title: e["summary"].as_str().unwrap_or("(제목 없음)").to_string(), place: e["location"].as_str().unwrap_or("").to_string(), day: d0, start: s0, end_day: d1.max(d0), end: e1, color: e["colorId"].as_str().and_then(event_color).unwrap_or(color), memo: plain(e["description"].as_str().unwrap_or("")), src: Src { id: e["id"].as_str().unwrap_or("").into(), ..src.clone() } });
    }
    out
}

// ── 통신 ──

fn send(c: &HttpClient, method: &str, url: &str, bearer: Option<&str>, body: Option<(&str, &str)>) -> Result<(u16, String)> {
    let m = match method { "POST" => HttpMethod::Post()?, "PATCH" => HttpMethod::Patch()?, "DELETE" => HttpMethod::Delete()?, _ => HttpMethod::Get()? };
    let msg = HttpRequestMessage::Create(&m, &Uri::CreateUri(&HSTRING::from(url))?)?;
    if let Some(t) = bearer {
        msg.Headers()?.TryAppendWithoutValidation(&HSTRING::from("Authorization"), &HSTRING::from(format!("Bearer {t}")))?;
    }
    if let Some((text, kind)) = body {
        msg.SetContent(&HttpStringContent::CreateFromStringWithEncodingAndMediaType(&HSTRING::from(text), UnicodeEncoding::Utf8, &HSTRING::from(kind))?)?;
    }
    let r = c.SendRequestAsync(&msg)?.get()?;
    Ok((r.StatusCode()?.0 as u16, r.Content()?.ReadAsStringAsync()?.get()?.to_string()))
}

pub fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn dec(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                out.push(u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap_or(b'?'));
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn b64url(s: &str) -> Vec<u8> {
    let val = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'-' | b'+' => Some(62),
        b'_' | b'/' => Some(63),
        _ => None,
    };
    let (mut acc, mut bits, mut out) = (0u32, 0, Vec::new());
    for v in s.bytes().filter_map(val) {
        acc = acc << 6 | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

pub fn random(n: usize) -> String {
    let mut buf = vec![0u8; n];
    unsafe {
        let _ = windows::Win32::Security::Cryptography::BCryptGenRandom(None, &mut buf, windows::Win32::Security::Cryptography::BCRYPT_USE_SYSTEM_PREFERRED_RNG);
    }
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    buf.iter().map(|b| A[*b as usize % A.len()] as char).collect()
}

// ── 등록증·로그인 정보 ──

pub fn client() -> Option<(String, String)> {
    if let (Some(id), Some(sec)) = (option_env!("NOTCH_GOOGLE_ID"), option_env!("NOTCH_GOOGLE_SECRET")) {
        // 비밀값을 붙여 넣을 때 끝에 줄바꿈이 따라 들어가면 구글이 '그런 앱 없음(invalid_client)'으로 거절한다
        let (id, sec) = (id.trim(), sec.trim());
        if !id.is_empty() {
            return Some((id.into(), sec.into()));
        }
    }
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for d in [exe_dir, crate::data_dir()] {
        let v: Value = std::fs::read_to_string(d.join("google_client.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let c = if v["installed"].is_object() { &v["installed"] } else { &v };
        if let (Some(id), Some(sec)) = (c["client_id"].as_str(), c["client_secret"].as_str()) {
            return Some((id.into(), sec.into()));
        }
    }
    None
}

fn blob(b: &[u8]) -> windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB {
    windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB { cbData: b.len() as u32, pbData: b.as_ptr() as *mut u8 }
}

/// 계정들: [{email, refresh}]
pub fn load_accounts() -> Vec<(String, String)> {
    use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let Ok(raw) = std::fs::read(crate::data_dir().join("google.dat")) else { return Vec::new() };
    let mut out = CRYPT_INTEGER_BLOB::default();
    let plain = unsafe {
        if CryptUnprotectData(&blob(&raw), None, None, None, None, 0, &mut out).is_err() {
            return Vec::new();
        }
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = windows::Win32::Foundation::LocalFree(windows::Win32::Foundation::HLOCAL(out.pbData as _));
        v
    };
    let v: Value = serde_json::from_slice(&plain).unwrap_or_default();
    v.as_array().into_iter().flatten().filter_map(|a| Some((a["email"].as_str()?.to_string(), a["refresh"].as_str()?.to_string()))).collect()
}

fn save_accounts(list: &[(String, String)]) {
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    let plain = json!(list.iter().map(|(e, r)| json!({"email": e, "refresh": r})).collect::<Vec<_>>()).to_string();
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if CryptProtectData(&blob(plain.as_bytes()), PCWSTR::null(), None, None, None, 0, &mut out).is_ok() {
            let _ = std::fs::write(crate::data_dir().join("google.dat"), std::slice::from_raw_parts(out.pbData, out.cbData as usize));
            let _ = windows::Win32::Foundation::LocalFree(windows::Win32::Foundation::HLOCAL(out.pbData as _));
        }
    }
}

/// 브라우저에서 계정을 골라 허용하면 (메일, 갱신 열쇠)
fn login(c: &HttpClient, id: &str, secret: &str, rx: &mpsc::Receiver<Cmd>, later: &mut Vec<Cmd>) -> std::result::Result<(String, String), String> {
    let l = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}");
    let (verifier, state) = (random(64), random(24));
    let url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt={}&code_challenge={verifier}&code_challenge_method=plain&state={state}",
        enc(id), enc(&redirect), enc("openid email https://www.googleapis.com/auth/calendar"), enc("select_account consent")
    );
    // 시험용: 실행 파일 옆에 login_url.txt 가 있으면 브라우저를 열지 않고 주소를 거기에 적는다
    let hook = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("login_url.txt"))).filter(|f| f.exists());
    let open = || match &hook {
        Some(f) => {
            let _ = std::fs::write(f, &url);
        }
        None => unsafe {
            windows::Win32::UI::Shell::ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(url.as_str()), None, None, windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL);
        },
    };
    open();
    // 5분 기다린다. 그 사이 '계정 추가'를 또 누르면(창을 닫아 버렸을 때) 로그인 창을 다시 띄운다.
    l.set_nonblocking(true).map_err(|e| e.to_string())?;
    let mut started = Instant::now();
    let mut sock = loop {
        while let Ok(m) = rx.try_recv() {
            if let Cmd::Login = m {
                crate::log("gcal: 로그인 창 다시 띄움");
                open();
                started = Instant::now();
            } else {
                later.push(m);
            }
        }
        match l.accept() {
            Ok((s, _)) => break s,
            Err(_) if started.elapsed() < Duration::from_secs(300) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => return Err("로그인을 5분 안에 끝내지 않아 멈췄습니다".into()),
        }
    };
    let _ = sock.set_nonblocking(false);
    let _ = sock.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; 4096];
    let n = sock.read(&mut buf).unwrap_or(0);
    let req = String::from_utf8_lossy(&buf[..n]).to_string();
    let query = req.split_whitespace().nth(1).and_then(|p| p.split_once('?')).map(|x| x.1.to_string()).unwrap_or_default();
    let param = |k: &str| query.split('&').find_map(|kv| kv.strip_prefix(&format!("{k}="))).map(dec);
    let ok = param("state").as_deref() == Some(state.as_str()) && param("code").is_some();
    let page = if ok { "노치 고양이에 구글 캘린더를 연결했습니다. 이 창은 닫으셔도 됩니다." } else { "연결하지 못했습니다. 노치 고양이에서 다시 시도해 주세요." };
    let html = format!("<!doctype html><meta charset=utf-8><title>노치 고양이</title><body style='background:#000;color:#f3f4f6;font:16px Malgun Gothic;display:grid;place-items:center;height:90vh'><p>{page}</p>");
    let _ = sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}", html.len()).as_bytes());
    if !ok {
        return Err(param("error").unwrap_or_else(|| "허용하지 않았습니다".into()));
    }
    let form = format!("code={}&client_id={}&client_secret={}&redirect_uri={}&grant_type=authorization_code&code_verifier={verifier}", enc(&param("code").unwrap()), enc(id), enc(secret), enc(&redirect));
    let (st, body) = send(c, "POST", "https://oauth2.googleapis.com/token", None, Some((&form, "application/x-www-form-urlencoded"))).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&body).unwrap_or_default();
    let refresh = v["refresh_token"].as_str().ok_or(format!("열쇠를 못 받았습니다({st})"))?.to_string();
    let idt = v["id_token"].as_str().unwrap_or("");
    let claims: Value = serde_json::from_slice(&b64url(idt.split('.').nth(1).unwrap_or(""))).unwrap_or_default();
    Ok((claims["email"].as_str().unwrap_or("구글 계정").to_string(), refresh))
}

fn access(c: &HttpClient, id: &str, secret: &str, refresh: &str) -> Option<String> {
    let form = format!("client_id={}&client_secret={}&refresh_token={}&grant_type=refresh_token", enc(id), enc(secret), enc(refresh));
    let (_, body) = send(c, "POST", "https://oauth2.googleapis.com/token", None, Some((&form, "application/x-www-form-urlencoded"))).ok()?;
    serde_json::from_str::<Value>(&body).ok()?["access_token"].as_str().map(str::to_string)
}

pub fn spawn(out: Arc<Mutex<Cal>>) -> mpsc::Sender<Cmd> {
    let (tx, rx) = mpsc::channel::<Cmd>();
    std::thread::spawn(move || {
        // 비밀번호가 틀려도 윈도우가 따로 로그인 창을 띄우지 않게
        let Ok(c) = windows::Web::Http::Filters::HttpBaseProtocolFilter::new().and_then(|f| { f.SetAllowUI(false)?; HttpClient::Create(&f) }) else { return };
        let mut tokens: std::collections::HashMap<String, (String, Instant)> = Default::default(); // 계정(이메일) → 열쇠. 번호로 두면 다시 연결해 순서가 바뀔 때 남의 열쇠를 쓴다
        let mut cmd: Option<Cmd> = Some(Cmd::Refresh);
        let mut seen_counts = (usize::MAX, 0);
        let mut later: Vec<Cmd> = Vec::new(); // 로그인을 기다리는 동안 들어온 다른 명령
        let mut keep: std::collections::HashMap<String, (Vec<CalInfo>, Vec<Event>)> = Default::default(); // 계정별 마지막으로 받은 것
        loop {
            let Some((id, secret)) = client() else {
                let mut o = out.lock().unwrap();
                o.ready = false;
                o.ver += 1;
                drop(o);
                std::thread::sleep(Duration::from_secs(30));
                continue;
            };
            let mut accts = load_accounts();
            let mut note = String::new();
            match cmd.take() {
                Some(Cmd::Login) => match login(&c, &id, &secret, &rx, &mut later) {
                    Ok((email, refresh)) => {
                        accts.retain(|a| a.0 != email);
                        accts.push((email.clone(), refresh));
                        save_accounts(&accts);
                        crate::log(&format!("gcal: 계정 연결 {}", accts.len()));
                    }
                    Err(e) => {
                        crate::log(&format!("gcal: 구글 연결 실패 {e}"));
                        note = format!("연결 실패: {e}");
                    }
                },
                Some(Cmd::Naver { id: nid, pw }) => match crate::naver::calendars(&c, &nid, &pw) {
                    Ok(list) => {
                        let key = format!("{}{nid}", crate::naver::TAG);
                        accts.retain(|a| a.0 != key);
                        accts.push((key, pw));
                        save_accounts(&accts);
                        crate::log(&format!("gcal: 네이버 연결, 캘린더 {}", list.len()));
                    }
                    Err(e) => {
                        crate::log(&format!("gcal: 네이버 연결 실패 {e}"));
                        note = format!("네이버 연결 실패: {e}");
                    }
                },
                Some(Cmd::Add { cal, title, day, start, end, school }) => {
                    let info = out.lock().unwrap().cals.get(cal).cloned();
                    let tok = info.as_ref().and_then(|i| accts.get(i.account)).filter(|a| !a.0.starts_with(crate::naver::TAG)).and_then(|a| access(&c, &id, &secret, &a.1));
                    let body = google_body(&title, day, start, end, day, school);
                    let naver = info.as_ref().and_then(|i| accts.get(i.account)).and_then(|a| a.0.strip_prefix(crate::naver::TAG).map(|n| (n.to_string(), a.1.clone())));
                    if let (Some(i), Some((nid, pw))) = (info.as_ref(), naver) {
                        match crate::naver::add(&c, &nid, &pw, &i.id, &title, day, start, end, school) {
                            Ok(_) => crate::log("gcal: 네이버에 일정 넣음"),
                            Err(e) => {
                                crate::log(&format!("gcal: 네이버에 못 넣음 {e}"));
                                note = format!("일정을 못 넣었습니다{e}");
                            }
                        }
                    } else { match (info, tok) {
                        (Some(i), Some(t)) => {
                            let u = format!("https://www.googleapis.com/calendar/v3/calendars/{}/events", enc(&i.id));
                            match send(&c, "POST", &u, Some(&t), Some((&body.to_string(), "application/json"))) {
                                Ok((200, _)) => crate::log("gcal: 일정 넣음"),
                                Ok((st, b)) => note = format!("일정을 못 넣었습니다({st}) {}", b.chars().take(80).collect::<String>()),
                                Err(e) => note = format!("일정을 못 넣었습니다: {e}"),
                            }
                        }
                        _ => note = "일정을 넣을 캘린더에 연결되어 있지 않습니다".into(),
                    } }
                }
                Some(Cmd::Edit { ev, title, day, start, school }) => {
                    let r = match accts.get(ev.src.acct) {
                        Some((k, pw)) if k.starts_with(crate::naver::TAG) => crate::naver::edit(&c, &k[crate::naver::TAG.len()..], pw, &ev, &title, day, start, school),
                        Some((_, refresh)) if !ev.src.id.is_empty() => match access(&c, &id, &secret, refresh) {
                            Some(t) => {
                                let u = format!("https://www.googleapis.com/calendar/v3/calendars/{}/events/{}", enc(&ev.src.cal), enc(&ev.src.id));
                                match send(&c, "PATCH", &u, Some(&t), Some((&edit_body(&ev, &title, day, start, school).to_string(), "application/json"))) {
                                    Ok((200, _)) => Ok(()),
                                    Ok((st, b)) => Err(format!("({st}) {}", b.chars().take(80).collect::<String>())),
                                    Err(e) => Err(e.to_string()),
                                }
                            }
                            None => Err("구글 연결이 풀렸습니다".into()),
                        },
                        _ => Err("원래 일정을 찾지 못했습니다".into()),
                    };
                    match r {
                        Ok(()) => crate::log("gcal: 일정 고침"),
                        Err(e) => {
                            crate::log(&format!("gcal: 일정 못 고침 {e}"));
                            note = format!("일정을 못 고쳤습니다 {e}");
                        }
                    }
                }
                Some(Cmd::Delete(ev)) => {
                    let r = match accts.get(ev.src.acct) {
                        Some((k, pw)) if k.starts_with(crate::naver::TAG) => crate::naver::delete(&c, &k[crate::naver::TAG.len()..], pw, &ev),
                        Some((_, refresh)) => match access(&c, &id, &secret, refresh) {
                            Some(t) => match send(&c, "DELETE", &format!("https://www.googleapis.com/calendar/v3/calendars/{}/events/{}", enc(&ev.src.cal), enc(&ev.src.id)), Some(&t), None) {
                                Ok((200 | 204, _)) => Ok(()),
                                r => Err(format!("{:?}", r.map(|x| x.0))),
                            },
                            None => Err("구글 연결이 풀렸습니다".into()),
                        },
                        None => Err("원래 일정을 찾지 못했습니다".into()),
                    };
                    crate::log(&format!("gcal: 일정 지우기 {r:?}"));
                }
                _ => {}
            }
            // 받기: 지난달 1일부터 6주 뒤까지
            let (now, _) = today();
            let (y, m, _) = ymd(now);
            let from = days(y, m, 1) - 35;
            let to = now + 70;
            let (mut cals, mut events) = (Vec::new(), Vec::new());
            let mut failed = false; // 하나라도 못 받으면 1분 뒤 다시
            for (ai, (email, refresh)) in accts.iter().enumerate() {
                // 계정마다 따로 판단한다(2026-12-16): 전엔 한 계정만 실패해도 전체를 지난번 것으로 두어서,
                // 새로 연결한 계정 일정이 안 보였다. 실패한 계정은 그 계정의 지난번 것만 다시 쓴다.
                let (c0, e0) = (cals.len(), events.len());
                let mut af = false;
                'acct: {
                    if let Some(nid) = email.strip_prefix(crate::naver::TAG) {
                        match crate::naver::calendars(&c, nid, refresh) {
                            Ok(list) => {
                                for k in list {
                                    let info = CalInfo { account: ai, id: k.url, name: k.name, color: hex_color(&k.color), writable: k.writable };
                                    match crate::naver::events(&c, nid, refresh, &info.id, from, to, info.color, ai) {
                                        Ok(v) => events.extend(v),
                                        Err(e) => {
                                            crate::log(&format!("gcal: 네이버 일정 받기 실패 {e}"));
                                            af = true;
                                            note = "네이버 일정을 못 받았습니다. 곧 다시 받습니다".into();
                                        }
                                    }
                                    cals.push(info);
                                }
                            }
                            Err(e) => {
                                crate::log(&format!("gcal: 네이버 캘린더 목록 실패 {e}"));
                                af = true;
                                note = e;
                            }
                        }
                        break 'acct;
                    }
                    // 열쇠(액세스 토큰)는 1시간이면 끝난다. 받은 시각은 새로 받을 때만 적는다
                    // (전엔 쓸 때마다 적어서 끝난 열쇠를 계속 썼다 → 1시간 뒤 일정 0개, 2026-11-13).
                    let mut got: Option<(String, Value)> = None;
                    let mut gone = false;
                    let mut scope_gone = false;
                    for attempt in 0..2 {
                        let fresh = if attempt == 0 { tokens.get(email).filter(|t| t.1.elapsed() < Duration::from_secs(3000)).map(|t| t.0.clone()) } else { None };
                        let tok = match fresh.or_else(|| access(&c, &id, &secret, refresh).inspect(|t| { tokens.insert(email.clone(), (t.clone(), Instant::now())); })) {
                            Some(t) => t,
                            None => {
                                gone = true;
                                break;
                            }
                        };
                        match send(&c, "GET", "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader", Some(&tok), None) {
                            Ok((200, b)) => {
                                got = serde_json::from_str(&b).ok().map(|v| (tok, v));
                                break;
                            }
                            r => {
                                // 거절 이유·계정도 남긴다(2026-12-17: 403 만 찍혀 원인을 몰랐다). 권한 빠짐이면 다시 연결하라고 화면에 띄운다.
                                let why = r.as_ref().ok().and_then(|x| serde_json::from_str::<Value>(&x.1).ok()).and_then(|v| v["error"]["errors"][0]["reason"].as_str().or(v["error"]["status"].as_str()).map(String::from)).unwrap_or_default();
                                crate::log(&format!("gcal: 캘린더 목록 실패 {} {why} {email}", r.as_ref().map(|x| x.0.to_string()).unwrap_or_else(|e| e.to_string())));
                                if why.contains("nsufficient") || why.contains("SCOPE") || why == "PERMISSION_DENIED" {
                                    scope_gone = true;
                                }
                                tokens.remove(email); // 열쇠를 버리고 새로 받아 한 번 더
                            }
                        }
                    }
                    let Some((tok, list)) = got else {
                        af = true;
                        note = if scope_gone { format!("{email} 캘린더 권한이 빠져 있습니다. ＋ 계정으로 다시 연결하며 캘린더 항목을 모두 체크해 주세요") } else if gone { format!("{email} 연결이 풀렸습니다. 다시 연결해 주세요") } else { "일정을 못 받았습니다. 곧 다시 받습니다".into() };
                        break 'acct;
                    };
                    for k in list["items"].as_array().into_iter().flatten() {
                        if k["selected"].as_bool() != Some(true) && k["primary"].as_bool() != Some(true) {
                            continue; // 구글 캘린더에서 꺼 둔 캘린더는 안 본다
                        }
                        let info = CalInfo {
                            account: ai,
                            id: k["id"].as_str().unwrap_or("").to_string(),
                            name: k["summaryOverride"].as_str().or(k["summary"].as_str()).unwrap_or("").to_string(),
                            color: hex_color(k["backgroundColor"].as_str().unwrap_or("")),
                            writable: matches!(k["accessRole"].as_str(), Some("owner" | "writer")),
                        };
                        let u = format!(
                            "https://www.googleapis.com/calendar/v3/calendars/{}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeZone=Asia%2FSeoul&timeMin={}&timeMax={}",
                            enc(&info.id), enc(&rfc3339(from, 0)), enc(&rfc3339(to, 0))
                        );
                        // 한 번에 250개까지라 넘으면 다음 쪽(nextPageToken)을 이어 받는다
                        let mut page = String::new();
                        for _ in 0..20 {
                            let pu = if page.is_empty() { u.clone() } else { format!("{u}&pageToken={}", enc(&page)) };
                            match send(&c, "GET", &pu, Some(&tok), None) {
                                Ok((200, b)) => {
                                    events.extend(parse_events(&b, info.color, &Src { acct: ai, cal: info.id.clone(), ..Default::default() }));
                                    page = serde_json::from_str::<Value>(&b).ok().and_then(|v| v["nextPageToken"].as_str().map(String::from)).unwrap_or_default();
                                    if page.is_empty() {
                                        break;
                                    }
                                }
                                r => {
                                    crate::log(&format!("gcal: 일정 받기 실패 {}", r.map(|x| x.0.to_string()).unwrap_or_else(|e| e.to_string())));
                                    af = true;
                                    note = "일정을 못 받았습니다. 곧 다시 받습니다".into();
                                    break;
                                }
                            }
                        }
                        cals.push(info);
                    }
                }
                if af {
                    failed = true;
                    cals.truncate(c0);
                    events.truncate(e0);
                    match keep.get(email) {
                        Some((kc, ke)) => {
                            cals.extend(kc.iter().cloned().map(|mut k| { k.account = ai; k }));
                            events.extend(ke.iter().cloned().map(|mut e| { e.src.acct = ai; e }));
                        }
                        None => {} // 지난번 것도 없으면 이 계정만 비운다 — 다른 계정은 그대로 보인다
                    }
                    if !note.contains(email.as_str()) { note = format!("{} · {}", email.strip_prefix(crate::naver::TAG).map(|n| format!("네이버 {n}")).unwrap_or_else(|| email.clone()), note); }
                } else {
                    keep.insert(email.clone(), (cals[c0..].to_vec(), events[e0..].to_vec()));
                }
            }
            // 구글·네이버(네이버 안의 '구글'·'카카오' 캘린더 포함)에 같은 일정이 여러 번 들어 있으면 하나만 보인다
            let before = events.len();
            dedup(&mut events);
            if events.len() != before && seen_counts.1 != events.len() {
                crate::log(&format!("gcal: 겹친 일정 {}개 숨김", before - events.len()));
            }
            if (cals.len(), events.len()) != seen_counts {
                seen_counts = (cals.len(), events.len());
                // 날짜만 남긴다(제목은 안 남김): 사용자가 본 달력과 노치가 받은 것을 맞춰 볼 수 있게
                let mut ds: Vec<String> = events.iter().map(|e| { let (_, m, d) = ymd(e.day); format!("{m}/{d}") }).collect();
                ds.dedup();
                crate::log(&format!("gcal: 계정 {} 캘린더 {} 일정 {} ({})", accts.len(), cals.len(), events.len(), ds.join(" ")));
            }
            {
                let mut o = out.lock().unwrap();
                o.ready = true;
                o.accounts = accts.iter().map(|a| a.0.strip_prefix(crate::naver::TAG).map(|n| format!("네이버 {n}")).unwrap_or_else(|| a.0.clone())).collect();
                if !accts.is_empty() {
                    o.cals = cals;
                    o.events = events;
                    o.stamp = crate::hhmm();
                    o.seen = Some(Instant::now());
                }
                o.note = note;
                o.ver += 1;
            }
            cmd = if !later.is_empty() { Some(later.remove(0)) } else { match rx.recv_timeout(Duration::from_secs(if failed { 60 } else { 300 })) {
                Ok(c) => Some(c),
                Err(mpsc::RecvTimeoutError::Timeout) => Some(Cmd::Refresh),
                Err(_) => return,
            } };
        }
    });
    tx
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memo_plain() {
        assert_eq!(plain("준비물:<br>노트북 &amp; 충전기<br><b>꼭</b>"), "준비물:
노트북 & 충전기
꼭");
        assert_eq!(plain(""), "");
    }

    #[test]
    fn dates() {
        assert_eq!(days(1970, 1, 1), 0);
        let d = days(2026, 11, 12);
        assert_eq!(ymd(d), (2026, 11, 12));
        assert_eq!(WEEK[weekday(d)], "목");
        assert_eq!(ymd(days(2024, 2, 28) + 1), (2024, 2, 29));
        assert_eq!(parse_when("2026-11-12T10:00:00+09:00"), Some((d, 600)));
        assert_eq!(parse_when("2026-11-12T16:30:00Z"), Some((d + 1, 90))); // 한국은 다음 날 01:30
        assert_eq!(parse_when("2026-11-12T10:00:00.000-05:00"), Some((d + 1, 0)));
        assert_eq!(parse_when("2026-11-12"), Some((d, -1)));
        assert_eq!(rfc3339(d, 545), "2026-11-12T09:05:00+09:00");
    }

    #[test]
    fn dedup_across_calendars() {
        let e = |t: &str, d: i64, s: i32| Event { title: t.into(), place: String::new(), day: d, start: s, end_day: d, end: s + 60, ..Default::default() };
        let mut v = vec![e("치과 예약", 1, 600), e("치과예약", 1, 600), e("치과 예약", 1, 600), e("치과 예약", 2, 600), e("치과 예약", 1, 660)];
        dedup(&mut v);
        assert_eq!(v.iter().map(|x| (x.day, x.start)).collect::<Vec<_>>(), vec![(1, 600), (2, 600), (1, 660)]);
    }

    #[test]
    fn events_and_codes() {
        let b = r#"{"items":[
            {"summary":"회의","location":"3층","start":{"dateTime":"2026-11-12T10:00:00+09:00"},"end":{"dateTime":"2026-11-12T10:30:00+09:00"}},
            {"summary":"여행","start":{"date":"2026-11-13"},"end":{"date":"2026-11-15"}},
            {"status":"cancelled","start":{"date":"2026-11-13"},"end":{"date":"2026-11-14"}}]}"#;
        let e = parse_events(b, (1.0, 0.0, 0.0), &Src::default());
        let d = days(2026, 11, 12);
        assert_eq!(e.len(), 2);
        assert_eq!((e[0].day, e[0].start, e[0].end, e[0].place.as_str()), (d, 600, 630, "3층"));
        assert_eq!((e[1].day, e[1].start, e[1].end_day), (d + 1, -1, d + 2)); // 13~14일(15일은 빠짐)
        let cal = Cal { events: e, ..Default::default() };
        assert_eq!(cal.on(d + 2).len(), 1);
        assert_eq!(enc("a b/가"), "a%20b%2F%EA%B0%80");
        assert_eq!(dec("a%20b%2F%EA%B0%80+c"), "a b/가 c");
        assert_eq!(b64url("eyJlbWFpbCI6ImFAYi5jb20ifQ"), br#"{"email":"a@b.com"}"#.to_vec());
        assert_eq!(hex_color("#ff0000"), (1.0, 0.0, 0.0));
    }

    #[test]
    fn edit_keeps_length() {
        let d = days(2026, 12, 9);
        let ev = Event { day: d, start: 600, end_day: d, end: 720, color: SCHOOL, ..Default::default() };
        assert_eq!(moved_end(&ev, d + 1, 1380), (d + 2, 60)); // 2시간 그대로, 자정을 넘김
        let b = edit_body(&ev, "새 제목", d + 1, 1380, false);
        assert_eq!(b["end"]["dateTime"], "2026-12-11T01:00:00+09:00");
        assert!(b["colorId"].is_null() && b.as_object().unwrap().contains_key("colorId")); // 학교 색을 뗐다
        let all = Event { day: d, start: -1, end_day: d + 2, end: -1, ..Default::default() };
        assert_eq!(edit_body(&all, "x", d + 5, -1, true)["end"]["date"], "2026-12-17"); // 사흘 그대로
        let v = parse_events(r#"{"items":[{"id":"abc","summary":"a","start":{"date":"2026-12-09"},"end":{"date":"2026-12-10"}}]}"#, (0.0, 0.0, 0.0), &Src { acct: 1, cal: "k".into(), ..Default::default() });
        assert_eq!((v[0].src.acct, v[0].src.cal.as_str(), v[0].src.id.as_str()), (1, "k", "abc"));
    }
}
