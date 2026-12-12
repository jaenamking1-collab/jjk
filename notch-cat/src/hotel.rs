//! 숙소 가격 감시(여러 PC 공유). 목록·조회·알림 판단·가격 기록은 Cloudflare notch-hotel(workers/notch-hotel/worker.js)이
//! 1시간마다 한 번 하고, 노치는 그 목록을 받아 보여 주고 등록·수정만 보낸다.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

pub const MAX: usize = 30;

#[derive(Clone, Debug)]
pub struct Booking {
    pub id: u64,
    pub name: String,
    pub arrival: String,
    pub departure: String,
    pub adults: u32,
    pub ages: Vec<u8>,
    pub rooms: u32,
    pub paid: u64, // 통화별 최소 단위. 부동소수점으로 금액을 비교하지 않는다.
    pub currency: String,
    pub original: String,
    pub conditions: String,
    pub min_drop: u64,
    pub stop: String, // 원래 예약 무료 취소 마감, 한국 시각 YYYY-MM-DD HH:MM
    pub domestic: bool,
    pub enabled: bool,
    pub trivago_id: String,
    pub trivago_query: String,
    pub mrt_id: u64,
    pub naver_id: String, // 네이버 호텔 번호(Worker 가 이름으로 찾거나 사용자가 고른다)
    pub bound: Option<Binding>,
    pub alerted: Option<u64>,
    pub last_price: Option<u64>,
    pub paid_auto: bool, // 기준가를 사용자가 넣지 않고 첫 조회 최저가로 채웠는가(조건이 바뀌면 버린다)
    pub paid_by: String, // 그 자동 기준가를 준 업체
}

#[derive(Clone, Debug)]
pub struct Binding {
    pub key: String,
    pub signature: Value,
}

#[derive(Clone, Debug, Default)]
pub struct Candidate {
    pub provider: String,
    pub id: String,
    pub name: String,
    pub detail: String,
}

#[derive(Clone, Debug)]
#[cfg_attr(not(test), allow(dead_code))] // key·signature·comparable 은 예전 저장값·시험용
pub struct Offer {
    pub provider: String,
    pub room: String,
    pub detail: String,
    pub total: u64,
    pub currency: String,
    pub url: String,
    pub key: String,
    pub signature: Value,
    pub confirmed_total: bool,
    pub comparable: bool,
    pub pre_tax: u64, // 마이리얼트립 화면가(1박 세금 전×박수, 제로마진가 등). 없으면 0
}

#[derive(Clone, Default)]
pub struct Report {
    pub message: String,
    pub candidates: Vec<Candidate>,
    pub offers: Vec<Offer>,
    pub checked: String,
    pub busy: bool,
    pub previous: Option<u64>,
}

#[derive(Clone, Default)]
pub struct State {
    pub bookings: Vec<Booking>,
    pub reports: HashMap<u64, Report>,
    pub error: String,
    pub version: u64,
    pub paused: bool,
    pub hist: HashMap<u64, Vec<Value>>, // 조회마다 남긴 최저가·환율 기록
    pub coupons: Vec<Coupon>,           // 하루 한 번 웹에서 찾은 업체 쿠폰(공유판 coupons)
}
/// 웹에서 찾은 업체 쿠폰. 조건이 다 맞는지는 모른다 → 화면엔 '≈ 예상'으로만.
#[derive(Clone, Default, Debug)]
pub struct Coupon {
    pub provider: String,
    pub name: String,
    pub rate: f64, // 0.07 = 7%. 정액이면 0
    pub off: u64,  // 정액(원)
    pub cap: u64,  // 최대 할인(원), 0 = 없음
    pub min: u64,  // 최소 결제(원)
    pub until: String,
    pub url: String,
}
/// 이 판매가에 쓸 수 있는 쿠폰 중 가장 싼 값(원화만, 기한 지난 것 제외)
pub fn coupon_price<'a>(o: &Offer, cs: &'a [Coupon]) -> Option<(u64, &'a Coupon)> {
    if o.currency != "KRW" {
        return None;
    }
    let today = now().0;
    cs.iter()
        .filter(|c| provider_key(&c.provider) == provider_key(&o.provider) && o.total >= c.min && date(&c.until).is_some_and(|d| d >= today))
        .map(|c| {
            let cut = if c.rate > 0.0 { (o.total as f64 * c.rate).round() as u64 } else { c.off };
            (o.total.saturating_sub(if c.cap > 0 { cut.min(c.cap) } else { cut }), c)
        })
        .min_by_key(|(p, _)| *p)
}
/// "7%" 또는 "20,000원" 과 기한 "12/31까지"
pub fn coupon_label(c: &Coupon) -> String {
    let v = if c.rate > 0.0 { format!("{}%", (c.rate * 1000.0).round() / 10.0) } else { format!("{}원", amount(c.off, "KRW").split(' ').next().unwrap_or("")) };
    format!("{v} · {}까지", c.until.get(5..).unwrap_or(&c.until).replace('-', "/"))
}
pub type Shared = Arc<Mutex<State>>;
pub type Poke = mpsc::Sender<()>;

fn text(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_string()
}
fn num(v: &Value, k: &str) -> u64 {
    v[k].as_u64().unwrap_or(0)
}
pub fn now() -> (i64, i32) {
    let t = unsafe { windows::Win32::System::SystemInformation::GetSystemTime() };
    let m = t.wHour as i64 * 60 + t.wMinute as i64 + 540;
    (
        crate::gcal::days(t.wYear as i32, t.wMonth as u32, t.wDay as u32) + m.div_euclid(1440),
        m.rem_euclid(1440) as i32,
    )
}
pub fn date(s: &str) -> Option<i64> {
    if s.len() != 10 || s.get(4..5)? != "-" || s.get(7..8)? != "-" {
        return None;
    }
    let y = s.get(..4)?.parse::<i32>().ok()?;
    let m = s.get(5..7)?.parse::<u32>().ok()?;
    let d = s.get(8..)?.parse::<u32>().ok()?;
    if !(2000..=2199).contains(&y)
        || !(1..=12).contains(&m)
        || d == 0
        || d as i64 > crate::entry::month_len(y, m)
    {
        return None;
    }
    Some(crate::gcal::days(y, m, d))
}
fn stop_minutes(s: &str) -> Option<i64> {
    if s.len() != 16 || s.get(10..11)? != " " || s.get(13..14)? != ":" {
        return None;
    }
    let day = date(s.get(..10)?)?;
    let h = s.get(11..13)?.parse::<u32>().ok()?;
    let m = s.get(14..16)?.parse::<u32>().ok()?;
    (h < 24 && m < 60).then_some(day * 1440 + (h * 60 + m) as i64)
}
pub fn digits(currency: &str) -> Option<u32> {
    match currency {
        "KRW" | "JPY" | "VND" | "CLP" => Some(0),
        "KWD" | "BHD" | "JOD" | "OMR" | "TND" => Some(3),
        "USD" | "EUR" | "GBP" | "CNY" | "HKD" | "TWD" | "AUD" | "CAD" | "CHF" | "SGD" | "THB"
        | "MYR" | "NZD" | "PHP" | "IDR" | "INR" => Some(2),
        _ => None,
    }
}
pub fn money(s: &str, currency: &str) -> Option<u64> {
    let d = digits(currency)? as usize;
    let clean = s.trim().replace(',', "");
    let mut parts = clean.split('.');
    let a = parts.next()?;
    let b = parts.next().unwrap_or("");
    if parts.next().is_some()
        || a.is_empty()
        || !a.bytes().all(|b| b.is_ascii_digit())
        || !b.bytes().all(|b| b.is_ascii_digit())
        || b.len() > d
    {
        return None;
    }
    let n = a.parse::<u64>().ok()?.checked_mul(10u64.pow(d as u32))?;
    n.checked_add(if b.is_empty() {
        0
    } else {
        b.parse::<u64>()
            .ok()?
            .checked_mul(10u64.pow((d - b.len()) as u32))?
    })
}
pub fn amount(n: u64, currency: &str) -> String {
    let d = digits(currency).unwrap_or(2);
    let f = 10u64.pow(d);
    let main = (n / f).to_string();
    let mut out = String::new();
    for (i, c) in main.chars().enumerate() {
        if i > 0 && (main.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    if d > 0 {
        out.push_str(&format!(".{:0width$}", n % f, width = d as usize));
    }
    format!("{out} {currency}")
}
pub fn money_input(n: u64, currency: &str) -> String {
    amount(n, currency)
        .split(' ')
        .next()
        .unwrap_or("")
        .replace(',', "")
}
#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
fn value_money(v: &Value, currency: &str) -> Option<u64> {
    money(
        &v.as_str()
            .map(str::to_string)
            .unwrap_or_else(|| v.to_string()),
        currency,
    )
}
pub fn safe_url(s: &str) -> bool {
    s.starts_with("https://")
        && s.len() < 12000
        && !s.chars().any(|c| c.is_control())
        && !s[8..].split('/').next().unwrap_or("").contains('@')
        && !s[8..].split('/').next().unwrap_or("").is_empty()
}

impl Booking {
    pub fn value(&self) -> Value {
        json!({"id":self.id,"name":self.name,"arrival":self.arrival,"departure":self.departure,"adults":self.adults,"ages":self.ages,"rooms":self.rooms,"paid":self.paid,"currency":self.currency,"original":self.original,"conditions":self.conditions,"min_drop":self.min_drop,"stop":self.stop,"domestic":self.domestic,"enabled":self.enabled,"trivago_id":self.trivago_id,"trivago_query":self.trivago_query,"mrt_id":self.mrt_id,"naver_id":self.naver_id,"bound":self.bound.as_ref().map(|b|json!({"key":b.key,"signature":b.signature})),"alerted":self.alerted,"last_price":self.last_price,"paid_auto":self.paid_auto,"paid_by":self.paid_by})
    }
    pub fn parse(v: &Value) -> std::result::Result<Self, String> {
        let ages = v["ages"]
            .as_array()
            .ok_or("어린이 나이 형식이 올바르지 않습니다")?
            .iter()
            .map(|v| v.as_u64().filter(|n| *n <= 17).map(|n| n as u8))
            .collect::<Option<Vec<_>>>()
            .ok_or("어린이 나이는 0~17세입니다")?;
        let mut b = Self {
            id: num(v, "id"),
            name: text(v, "name"),
            arrival: text(v, "arrival"),
            departure: text(v, "departure"),
            adults: u32::try_from(num(v, "adults")).map_err(|_| "인원이 너무 큽니다")?,
            ages,
            rooms: u32::try_from(num(v, "rooms")).map_err(|_| "객실 수가 너무 큽니다")?,
            paid: num(v, "paid"),
            currency: text(v, "currency"),
            original: text(v, "original"),
            conditions: text(v, "conditions"),
            min_drop: num(v, "min_drop"),
            stop: text(v, "stop"),
            domestic: v["domestic"].as_bool().unwrap_or(false),
            enabled: v["enabled"].as_bool().unwrap_or(true),
            trivago_id: text(v, "trivago_id"),
            trivago_query: text(v, "trivago_query"),
            mrt_id: num(v, "mrt_id"),
            naver_id: text(v, "naver_id"),
            bound: v["bound"].as_object().map(|_| Binding {
                key: text(&v["bound"], "key"),
                signature: v["bound"]["signature"].clone(),
            }),
            alerted: v["alerted"].as_u64(),
            last_price: v["last_price"].as_u64(),
            paid_auto: v["paid_auto"].as_bool().unwrap_or(false),
            paid_by: text(v, "paid_by"),
        };
        if b.id == 0 || b.name.trim().is_empty() || b.name.len() > 500 || b.conditions.len() > 4000
        {
            return Err("호텔명을 적어 주세요".into());
        }
        let a = date(&b.arrival).ok_or("체크인 날짜를 확인해 주세요")?;
        let d = date(&b.departure).ok_or("체크아웃 날짜를 확인해 주세요")?;
        if d <= a || d - a > 90 {
            return Err("숙박 기간은 1~90박이어야 합니다".into());
        }
        if !(1..=32).contains(&b.adults)
            || !(1..=6).contains(&b.rooms)
            || b.rooms > b.adults
            || b.ages.len() > 32
            || b.adults as usize + b.ages.len() > b.rooms as usize * 8
        {
            return Err("객실당 최대 8명이며 객실 수는 성인 수 이하여야 합니다".into());
        }
        if digits(&b.currency).is_none() || b.min_drop == 0 || b.paid > 100_000_000_000_000 {
            return Err("통화·예약 총액·최소 하락액을 확인해 주세요".into());
        }
        if !b.original.is_empty() && !safe_url(&b.original) {
            return Err("예약 링크는 https 주소로 적어 주세요".into());
        }
        if b.stop.is_empty() {
            b.stop = format!("{} 00:00", b.arrival);
        }
        if stop_minutes(&b.stop).is_none_or(|t| t > a * 1440 + 1439) {
            return Err(
                "감시 종료는 체크인까지의 한국 시각 YYYY-MM-DD HH:MM으로 적어 주세요".into(),
            );
        }
        Ok(b)
    }
    pub fn active(&self, day: i64, minute: i32) -> bool {
        self.enabled
            && date(&self.arrival).is_some_and(|a| a >= day)
            && stop_minutes(&self.stop).is_some_and(|t| t > day * 1440 + minute as i64)
    }
}

impl State {
    /// 예전 판이 이 PC 에 남긴 목록(처음 한 번 공유 목록으로 올린다). 못 읽으면 None — 원본 파일은 그대로 둔다.
    fn local() -> Option<Vec<Value>> {
        let v = serde_json::from_slice::<Value>(&crate::clip::read(&crate::data_dir().join("hotel-watch.dat"))?).ok()?;
        Some(v["bookings"].as_array()?.iter().filter(|b| Booking::parse(b).is_ok()).cloned().collect())
    }
    /// 공유 목록 응답으로 바꾼다.
    pub fn take(&mut self, v: &Value) {
        let Some(list) = v["bookings"].as_array() else { return };
        self.bookings = list.iter().filter_map(|b| Booking::parse(b).ok()).collect();
        self.paused = v["paused"].as_bool().unwrap_or(false);
        self.reports = self.bookings.iter().filter(|b| v["reports"][b.id.to_string()].is_object()).map(|b| (b.id, report(&v["reports"][b.id.to_string()]))).collect();
        self.hist = self.bookings.iter().map(|b| (b.id, v["hist"][b.id.to_string()].as_array().cloned().unwrap_or_default())).collect();
        self.coupons = v["coupons"].as_array().into_iter().flatten().map(|c| Coupon {
            provider: text(c, "provider"),
            name: text(c, "name"),
            rate: c["rate"].as_f64().unwrap_or(0.0).clamp(0.0, 0.5),
            off: num(c, "off"),
            cap: num(c, "cap"),
            min: num(c, "min"),
            until: text(c, "until"),
            url: text(c, "url"),
        }).filter(|c| (c.rate > 0.0 || c.off > 0) && safe_url(&c.url)).collect();
        self.error.clear();
        self.version += 1;
    }
}
/// 에포크 밀리초 → 한국 시각 글자(PC 시간대와 무관)
pub fn kst_text(ms: i64) -> String {
    let m = ms.div_euclid(60_000) + 540;
    let min = m.rem_euclid(1440);
    format!("{} {:02}:{:02} (한국)", crate::gcal::date_str(m.div_euclid(1440)), min / 60, min % 60)
}
fn report(r: &Value) -> Report {
    let offers = r["offers"].as_array().into_iter().flatten().filter_map(|o| {
        Some(Offer {
            provider: text(o, "provider"),
            room: text(o, "room"),
            detail: text(o, "detail"),
            total: o["total"].as_u64().filter(|n| *n > 0)?,
            currency: text(o, "currency"),
            url: text(o, "url"),
            key: String::new(),
            signature: Value::Null,
            confirmed_total: o["confirmed"].as_bool().unwrap_or(false),
            comparable: false,
            pre_tax: o["pre"].as_u64().unwrap_or(0),
        })
    });
    let candidates = r["candidates"].as_array().into_iter().flatten().map(|c| Candidate { provider: text(c, "provider"), id: text(c, "id"), name: text(c, "name"), detail: text(c, "detail") });
    Report {
        message: text(r, "message"),
        candidates: candidates.collect(),
        offers: offers.collect(),
        checked: r["checked"].as_i64().map(kst_text).unwrap_or_default(),
        previous: r["previous"].as_u64(),
        ..Default::default()
    }
}
/// 공유 열쇠. 여러 PC 가 함께 쓰는 비공개 기억 폴더(claude-memory)에 두고, 그 폴더가 없는 PC 는 데이터 폴더에 둔다.
/// 파일이 있는데 못 읽으면 새로 만들지 않는다(다른 목록으로 갈라지지 않게).
fn key() -> Option<String> {
    let shared = std::path::PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default()).join("claude-memory");
    let p = if shared.is_dir() { shared.join("notch").join("hotel-key.txt") } else { crate::data_dir().join("hotel-key.txt") };
    if !p.exists() && shared.is_dir() {
        // 다른 PC 가 만든 열쇠가 아직 안 내려왔을 수 있다 → 한 번 받아 보고 그래도 없을 때만 만든다
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("git").arg("-C").arg(&shared).args(["pull", "-q", "--ff-only"]).creation_flags(0x0800_0000).status();
    }
    match std::fs::read_to_string(&p) {
        Ok(k) => Some(k.trim().to_string()).filter(|k| k.len() >= 20 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let k = crate::gcal::random(32).replace(['.', '~'], "_");
            std::fs::create_dir_all(p.parent()?).ok()?;
            std::fs::write(&p, &k).ok()?;
            Some(k)
        }
        Err(_) => None,
    }
}
/// 공유 목록(Cloudflare notch-hotel)에 요청한다. body 가 있으면 POST. 주소는 NOTCH_CAT_HOTEL_RELAY 로 바꿀 수 있다(시험용).
fn remote(path: &str, body: Option<&Value>) -> std::result::Result<Value, String> {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    let k = key().ok_or("공유 열쇠를 읽지 못했습니다")?;
    let base = std::env::var("NOTCH_CAT_HOTEL_RELAY").unwrap_or_else(|_| "https://notch-hotel.distributionjn.workers.dev".into());
    let mut c = std::process::Command::new("curl.exe");
    c.args(["-s", "-m", "20", "-A", "notch-cat", "-w", "\n%{http_code}"]).creation_flags(0x0800_0000);
    c.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped());
    if body.is_some() {
        c.args(["-X", "POST", "-H", "Content-Type: application/json", "--data-binary", "@-"]);
    }
    let mut ch = c.arg(format!("{base}/{k}/{path}")).spawn().map_err(|_| "공유 목록에 연결하지 못했습니다")?;
    if let (Some(b), Some(mut i)) = (body, ch.stdin.take()) {
        let _ = i.write_all(b.to_string().as_bytes());
    }
    let o = ch.wait_with_output().map_err(|_| "공유 목록에 연결하지 못했습니다")?;
    let t = String::from_utf8_lossy(&o.stdout).into_owned();
    let (raw, code) = t.rsplit_once('\n').ok_or("공유 목록에 연결하지 못했습니다")?;
    let v: Value = serde_json::from_str(raw).map_err(|_| "공유 목록 응답을 읽지 못했습니다")?;
    if code.trim() != "200" {
        return Err(v["error"].as_str().unwrap_or("공유 목록이 요청을 받지 않았습니다").into());
    }
    Ok(v)
}

pub fn shared() -> Shared {
    Arc::new(Mutex::new(State::default()))
}
/// 바뀐 예약만 공유 목록에 올린다. 조회 결과·알림 기준은 공유 목록 쪽이 관리한다.
pub fn change(
    shared: &Shared,
    f: impl FnOnce(&mut State) -> std::result::Result<(), String>,
) -> std::result::Result<(), String> {
    let mut next = shared.lock().map_err(|_| "숙소 상태를 읽지 못했습니다")?.clone();
    let before = next.bookings.clone();
    f(&mut next)?;
    let mut last = None;
    for b in &next.bookings {
        if !before.iter().any(|o| o.value() == b.value()) {
            last = Some(remote("put", Some(&b.value()))?);
        }
    }
    if let Some(v) = last {
        shared.lock().map_err(|_| "숙소 상태를 읽지 못했습니다")?.take(&v);
    }
    Ok(())
}
pub fn upsert(shared: &Shared, booking: Booking) -> std::result::Result<(), String> {
    let (day, min) = now();
    if !booking.active(day, min) {
        return Err("체크인과 감시 종료는 현재 이후여야 합니다".into());
    }
    change(shared, |s| {
        if let Some(old) = s.bookings.iter_mut().find(|b| b.id == booking.id) {
            *old = booking.clone();
        } else {
            if s.bookings.len() >= MAX {
                return Err(format!("숙소는 {MAX}개까지 등록할 수 있습니다"));
            }
            s.bookings.push(booking.clone());
        }
        Ok(())
    })
}
pub fn choose(shared: &Shared, id: u64, c: &Candidate) -> std::result::Result<(), String> {
    change(shared, |s| {
        let b = s.bookings.iter_mut().find(|b| b.id == id).ok_or("등록된 예약이 없습니다")?;
        match c.provider.as_str() {
            "trivago" => {
                b.trivago_id = c.id.clone();
                b.trivago_query = c.name.clone();
            }
            "마이리얼트립" => b.mrt_id = c.id.parse().map_err(|_| "호텔 식별값이 올바르지 않습니다")?,
            "네이버호텔" => b.naver_id = c.id.clone(),
            _ => return Err("알 수 없는 서비스입니다".into()),
        }
        // 호텔을 고르기 전 값으로 자동으로 잡힌 기준은 버린다
        if b.paid_auto {
            b.paid = 0;
            b.paid_auto = false;
            b.paid_by.clear();
        }
        b.bound = None;
        b.alerted = None;
        Ok(())
    })
}

#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
pub fn parse_trivago(v: &Value, b: &Booking) -> (Vec<Candidate>, Vec<Offer>) {
    let mut cs = vec![];
    let mut os = vec![];
    for a in v["accommodations"].as_array().into_iter().flatten() {
        let id = text(a, "accommodation_id");
        if id.is_empty() {
            continue;
        }
        cs.push(Candidate {
            provider: "trivago".into(),
            id: id.clone(),
            name: text(a, "accommodation_name"),
            detail: text(a, "country_city"),
        });
        if id != b.trivago_id || a["arrival"] != b.arrival || a["departure"] != b.departure {
            continue;
        }
        for d in a["deals"].as_array().into_iter().flatten() {
            let currency = text(d, "currency");
            let s = text(d, "price_per_stay");
            let raw: String = s
                .chars()
                .filter(|c| c.is_ascii_digit() || *c == ',' || *c == '.')
                .collect();
            // 한국 시장·한국어로 요청한 총액만 읽고 다른 통화를 환산하지 않는다.
            if currency != b.currency {
                continue;
            }
            let Some(total) = money(&raw, &currency).filter(|n| *n > 0) else {
                continue;
            };
            let detail = d["price_attributes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| p["name"].as_str())
                .collect::<Vec<_>>()
                .join(" · ");
            os.push(Offer {
                provider: text(d, "advertiser"),
                room: "대표 최저가 · 객실 미확인".into(),
                detail,
                total,
                currency,
                url: text(d, "deal_url"),
                key: String::new(),
                signature: Value::Null,
                confirmed_total: false,
                comparable: false,
                pre_tax: 0,
            });
        }
    }
    (cs, os)
}
#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
pub fn parse_mrt(v: &Value, b: &Booking) -> Vec<Offer> {
    if b.rooms != 1 || !b.ages.is_empty() || b.currency != "KRW" {
        return vec![];
    }
    if v["success"] != true
        || v["property"]["gid"].as_u64() != Some(b.mrt_id)
        || v["searchParams"]["checkIn"] != b.arrival
        || v["searchParams"]["checkOut"] != b.departure
        || v["searchParams"]["adultCount"].as_u64() != Some(b.adults as u64)
        || v["searchParams"]["childCount"].as_u64() != Some(b.ages.len() as u64)
        || v["noRoomsAvailable"] == true
    {
        return vec![];
    }
    let mut out = vec![];
    for r in v["rooms"].as_array().into_iter().flatten() {
        let p = &r["ratePlan"];
        if p["status"] != "ON_SALE" {
            continue;
        }
        let Some(total) = value_money(&p["totalPrice"], "KRW").filter(|n| *n > 0) else {
            continue;
        };
        let mut attrs = r["attributes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| a["title"].as_str().map(str::to_string))
            .collect::<Vec<_>>();
        attrs.sort();
        let known =
            text(p, "priceDescription").contains("세금포함") && !r["isFreeCancellation"].is_null();
        let key = text(p, "rateOptionId");
        let sig = json!({"property":b.mrt_id,"room":r["roomName"],"providerRoomId":r["providerRoomId"],"attributes":attrs,"freeCancellation":r["isFreeCancellation"],"rateplanId":p["rateplanId"],"rateOptionId":key,"discountType":p["discountType"],"checkInTime":p["checkInTime"],"checkOutTime":p["checkOutTime"]});
        out.push(Offer {
            provider: "마이리얼트립".into(),
            room: text(r, "roomName"),
            detail: attrs.join(" · "),
            total,
            currency: "KRW".into(),
            url: text(&v["property"], "shareWebLink"),
            key: key.clone(),
            signature: sig,
            confirmed_total: known,
            comparable: known
                && !key.is_empty()
                && b.rooms == 1
                && b.ages.is_empty()
                && b.currency == "KRW",
            pre_tax: 0,
        });
    }
    out
}

pub fn quiet(minute: i32) -> bool {
    !(8 * 60..23 * 60).contains(&minute)
}
fn name_key(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}
pub fn pending_candidates(b: &Booking, r: &Report) -> Vec<Candidate> {
    r.candidates
        .iter()
        .filter(|c| match c.provider.as_str() {
            "trivago" => b.trivago_id.is_empty(),
            "마이리얼트립" => b.mrt_id == 0,
            "네이버호텔" => b.naver_id.is_empty(),
            _ => false,
        })
        .cloned()
        .collect()
}
fn provider_key(name: &str) -> String {
    let k = name_key(name);
    match k.as_str() {
        "agoda" | "agodacom" | "아고다" => "agoda".into(),
        "tripcom" | "트립닷컴" => "tripcom".into(),
        "hotelscom" | "호텔스닷컴" => "hotelscom".into(),
        "bookingcom" | "부킹닷컴" => "bookingcom".into(),
        "expedia" | "expediacom" | "익스피디아" => "expedia".into(),
        "myrealtrip" | "myrealtripcom" | "마이리얼트립" => "myrealtrip".into(),
        _ => k,
    }
}
pub fn prices(report: &Report, currency: &str) -> Vec<Offer> {
    let mut out: Vec<Offer> = vec![];
    for o in report
        .offers
        .iter()
        .filter(|o| o.currency == currency && o.total > 0)
    {
        if let Some(old) = out
            .iter_mut()
            .find(|old| provider_key(&old.provider) == provider_key(&o.provider))
        {
            if o.total < old.total {
                *old = o.clone();
            }
        } else {
            out.push(o.clone());
        }
    }
    out.sort_by_key(|o| o.total);
    out
}
#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
pub fn eligible(b: &Booking, o: &Offer) -> bool {
    o.comparable
        && o.confirmed_total
        && o.currency == b.currency
        && b.bound
            .as_ref()
            .is_some_and(|x| x.key == o.key && x.signature == o.signature)
}
#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
pub fn lower(b: &Booking, o: &Offer) -> bool {
    // 요금제를 지정한 기존 예약은 같은 요금제만, 일반 가격 감시는 참고 최저가로 알린다.
    let allowed = if b.bound.is_some() {
        eligible(b, o)
    } else {
        o.currency == b.currency
    };
    allowed
        && o.total > 0
        && b.alerted
            .unwrap_or(b.paid)
            .checked_sub(o.total)
            .is_some_and(|drop| drop >= b.min_drop)
}
#[cfg(test)] // 조회·판단은 Cloudflare(worker.js)로 옮겼다. 시험·미리보기 그림에만 쓴다
pub fn should_notify(b: &Booking, o: &Offer, minute: i32) -> bool {
    !quiet(minute) && lower(b, o)
}
/// 공유 목록을 1분마다 받아 오고, 새 알림을 이 PC 에서 한 번씩 띄운다. 가격 조회는 공유 목록 쪽이 1시간마다 한다.
pub fn spawn(state: Shared, notes: Arc<Mutex<crate::notif::Note>>) -> Poke {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        // 화면 시험은 실서비스에 요청하지 않는다.
        if (std::env::var_os("NOTCH_CAT_TEST").is_some() && std::env::var_os("NOTCH_CAT_HOTEL_LIVE").is_none())
            || std::env::var_os("NOTCH_CAT_SHOT").is_some()
        {
            return;
        }
        let seen_file = crate::data_dir().join("hotel-seen.txt");
        let mut seen = std::fs::read_to_string(&seen_file).ok().and_then(|s| s.trim().parse::<i64>().ok());
        let (mut forced, mut first) = (false, true);
        loop {
            match remote(if forced { "check" } else { "state" }, forced.then(|| json!({})).as_ref()) {
                Ok(mut v) => {
                    // 처음 한 번: 이 PC 에 남은 예전 목록을 올린다(공유 목록이 이미 있으면 저쪽이 거절한다)
                    if std::mem::take(&mut first) && v["bookings"].as_array().is_some_and(|a| a.is_empty()) {
                        if let Some(list) = State::local().filter(|l| !l.is_empty()) {
                            match remote("import", Some(&json!({ "bookings": list }))) {
                                Ok(n) => v = n,
                                Err(e) => crate::log(&format!("hotel: 예전 목록 올리기 실패 {e}")),
                            }
                        }
                    }
                    state.lock().unwrap().take(&v);
                    let now_ms = v["now"].as_i64().unwrap_or(0);
                    let from = *seen.get_or_insert(now_ms); // 처음 켠 PC 는 지난 알림을 다시 띄우지 않는다
                    let mut new: Vec<&Value> = v["alerts"].as_array().into_iter().flatten()
                        .filter(|a| a["t"].as_i64().is_some_and(|t| t > from && t > now_ms - 6 * 3_600_000))
                        .collect();
                    new.sort_by_key(|a| a["t"].as_i64());
                    // 밤에 켠 PC 는 띄우지 않고 기다린다(6시간 지난 알림은 버린다)
                    if !quiet(now().1) {
                        for a in new {
                            seen = a["t"].as_i64().max(seen);
                            let mut n = notes.lock().unwrap();
                            n.ver += 1;
                            n.app = text(a, "app");
                            n.title = text(a, "title");
                            n.body = text(a, "body");
                            n.icon = None;
                            drop(n);
                            std::thread::sleep(Duration::from_secs(6));
                        }
                    }
                    let _ = std::fs::write(&seen_file, seen.unwrap_or(from).to_string());
                }
                Err(e) => crate::log(&format!("hotel: {e}")),
            }
            forced = rx.recv_timeout(Duration::from_secs(60)).is_ok();
            while rx.try_recv().is_ok() {}
        }
    });
    tx
}

#[cfg(test)]
mod tests {
    use super::*;
    fn booking() -> Booking {
        Booking::parse(&json!({"id":1,"name":"시험 호텔","arrival":"2027-01-20","departure":"2027-01-22","adults":2,"ages":[],"rooms":1,"paid":900000,"currency":"KRW","original":"","conditions":"디럭스 트윈 · 조식 불포함 · 17일 18시까지 무료 취소","min_drop":1000,"stop":"2027-01-17 18:00","domestic":true,"mrt_id":12})).unwrap()
    }
    fn offer() -> Offer {
        Offer {
            provider: "마이리얼트립".into(),
            room: "디럭스 트윈".into(),
            detail: "무료취소".into(),
            total: 800000,
            currency: "KRW".into(),
            url: "https://example.com/hotel".into(),
            key: "rate-1".into(),
            signature: json!({"room":"twin","cancel":"2027-01-17 18:00"}),
            confirmed_total: true,
            comparable: true,
            pre_tax: 0,
        }
    }
    #[test]
    fn validates_dates_money_and_guests() {
        assert!(date("2027-02-29").is_none());
        assert!(date("2028-02-29").is_some());
        assert_eq!(money("12,345.67", "USD"), Some(1234567));
        assert_eq!(money("1.1", "KRW"), None);
        assert_eq!(money("1.234", "KWD"), Some(1234));
        assert_eq!(money("NaN", "USD"), None);
        assert_eq!(money("-1", "USD"), None);
        assert_eq!(money("18446744073709551615", "USD"), None);
        let mut v = booking().value();
        v["adults"] = json!(u64::MAX);
        assert!(Booking::parse(&v).is_err());
        v = booking().value();
        v["ages"] = json!([18]);
        assert!(Booking::parse(&v).is_err());
        assert!(stop_minutes("2027-01-17 25:00").is_none());
    }
    #[test]
    fn bound_plan_requires_complete_conditions() {
        let mut b = booking();
        let mut o = offer();
        assert!(!eligible(&b, &o));
        b.bound = Some(Binding {
            key: o.key.clone(),
            signature: o.signature.clone(),
        });
        assert!(lower(&b, &o));
        o.comparable = false;
        assert!(!lower(&b, &o));
        o.comparable = true;
        o.confirmed_total = false;
        assert!(!lower(&b, &o));
        o.confirmed_total = true;
        o.currency = "USD".into();
        assert!(!lower(&b, &o));
        o.currency = "KRW".into();
        o.signature["cancel"] = json!("earlier deadline");
        assert!(!lower(&b, &o));
    }
    #[test]
    fn duplicates_price_rises_thresholds_and_deadlines() {
        let mut b = booking();
        let mut o = offer();
        b.bound = Some(Binding {
            key: o.key.clone(),
            signature: o.signature.clone(),
        });
        b.alerted = Some(800000);
        assert!(!lower(&b, &o));
        o.total = 790000;
        assert!(lower(&b, &o));
        o.total = 900001;
        assert!(!lower(&b, &o));
        o.total = 899500;
        assert!(!lower(&b, &o));
        assert!(!b.active(date("2027-01-17").unwrap(), 18 * 60));
        assert!(b.active(date("2027-01-17").unwrap(), 17 * 60));
    }
    #[test]
    fn trivago_prices_are_references_and_can_trigger_price_alerts() {
        let mut b = booking();
        b.trivago_id = "100-1".into();
        let v = json!({"accommodations":[{"accommodation_id":"100-1","arrival":b.arrival,"departure":b.departure,"deals":[{"advertiser":"Trip.com","currency":"KRW","price_per_night":"1,000 원","price_per_stay":"2,000 원"}]}]});
        let (_, os) = parse_trivago(&v, &b);
        assert_eq!(os[0].total, 2000);
        assert!(!eligible(&b, &os[0]));
        assert!(lower(&b, &os[0]));
        let mut wrong = v.clone();
        wrong["accommodations"][0]["arrival"] = json!("2027-01-21");
        assert!(parse_trivago(&wrong, &b).1.is_empty());
    }
    #[test]
    fn observed_mrt_schema_requires_property_dates_occupancy_and_inclusive_total() {
        let v: Value =
            serde_json::from_str(include_str!("../tests/fixtures/myrealtrip.json")).unwrap();
        let mut b = booking();
        b.mrt_id = 2680934;
        let os = parse_mrt(&v, &b);
        assert!(!os.is_empty());
        assert_eq!(os[0].total, 781426);
        assert!(os[0].confirmed_total);
        assert!(os[0].comparable);
        b.bound = Some(Binding {
            key: os[0].key.clone(),
            signature: os[0].signature.clone(),
        });
        assert!(lower(&b, &os[0]));
        let mut cheaper = v.clone();
        cheaper["rooms"][0]["ratePlan"]["totalPrice"] = json!(700000);
        assert!(lower(&b, &parse_mrt(&cheaper, &b)[0]));
        cheaper["rooms"][0]["attributes"][0]["title"] = json!("무료 취소 불가");
        assert!(!lower(&b, &parse_mrt(&cheaper, &b)[0]));
        let mut wrong = v.clone();
        wrong["property"]["gid"] = json!(42);
        assert!(parse_mrt(&wrong, &b).is_empty());
        wrong = v.clone();
        wrong["searchParams"]["adultCount"] = json!(1);
        assert!(parse_mrt(&wrong, &b).is_empty());
        wrong = v.clone();
        wrong["searchParams"]["checkOut"] = json!("2027-01-21");
        assert!(parse_mrt(&wrong, &b).is_empty());
        wrong = v.clone();
        wrong["rooms"][0]["ratePlan"]["priceDescription"] = json!("세금 별도");
        assert!(!parse_mrt(&wrong, &b)[0].comparable);
        wrong = v.clone();
        wrong["rooms"][0]["ratePlan"]["status"] = json!("SOLD_OUT");
        assert_eq!(parse_mrt(&wrong, &b).len(), os.len() - 1);
        b.rooms = 2;
        assert!(parse_mrt(&v, &b).iter().all(|o| !o.comparable));
    }
    #[test]
    fn observed_trivago_schema_keeps_reference_prices_separate() {
        let v: Value =
            serde_json::from_str(include_str!("../tests/fixtures/trivago.json")).unwrap();
        let mut b = booking();
        b.trivago_id = "100-155465".into();
        let (c, os) = parse_trivago(&v, &b);
        assert_eq!(c.len(), 1);
        assert_eq!(os.len(), 3);
        assert_eq!(os[0].total, 822800);
        assert!(os.iter().all(|o| !o.comparable && !eligible(&b, o)));
    }
    #[test]
    fn quiet_hours_skip_alerts_but_do_not_consume_a_price_drop() {
        let b = booking();
        let o = offer();
        assert!(!should_notify(&b, &o, 0));
        assert!(!should_notify(&b, &o, 7 * 60 + 59));
        assert!(should_notify(&b, &o, 8 * 60));
        assert!(should_notify(&b, &o, 22 * 60 + 59));
        assert!(!should_notify(&b, &o, 23 * 60));
        assert!(!should_notify(&b, &o, 23 * 60 + 59));
        assert!(b.alerted.is_none());
        assert!(should_notify(&b, &o, 8 * 60));
        let mut saved = b.clone();
        saved.alerted = Some(o.total);
        let restored = Booking::parse(&saved.value()).unwrap();
        assert!(!should_notify(&restored, &o, 9 * 60));
    }
    #[test]
    fn price_list_deduplicates_providers_and_never_converts_currencies() {
        let mut r = Report::default();
        let mut a = offer();
        a.provider = "Trip.com".into();
        a.total = 800000;
        r.offers.push(a.clone());
        a.total = 750000;
        r.offers.push(a.clone());
        a.provider = "Agoda".into();
        a.total = 740000;
        r.offers.push(a.clone());
        a.currency = "USD".into();
        a.total = 500;
        r.offers.push(a);
        let ranked = prices(&r, "KRW");
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].provider, "Agoda");
        assert_eq!(ranked[1].total, 750000);
        let mut b = booking();
        b.paid = 0;
        assert!(!lower(&b, &ranked[0]));
    }
    #[test]
    fn retailer_aliases_count_once_without_merging_distinct_brands() {
        let mut r = Report::default();
        for (name, total) in [
            ("Agoda", 800000),
            ("아고다", 790000),
            ("Agoda.com", 795000),
            ("Hotels.com", 810000),
            ("Expedia", 820000),
            ("Trip.com", 830000),
        ] {
            let mut o = offer();
            o.provider = name.into();
            o.total = total;
            r.offers.push(o);
        }
        let ranked = prices(&r, "KRW");
        assert_eq!(ranked.len(), 4);
        assert_eq!(ranked[0].total, 790000);
        assert_eq!(ranked[0].provider, "아고다");
        assert_ne!(provider_key("Trip.com"), provider_key("Tripadvisor"));
        assert_ne!(provider_key("Hotels.com"), provider_key("Expedia"));
    }
    #[test]
    fn auto_baseline_flag_survives_save() {
        let mut b = booking();
        b.paid_auto = true;
        assert!(Booking::parse(&b.value()).unwrap().paid_auto);
        assert!(!booking().paid_auto);
    }
    /// 공유 목록과 주고받기. 시험 열쇠·시험 폴더로만: NOTCH_CAT_HOTEL_RELAY=<주소> USERPROFILE=<빈 폴더> APPDATA=<빈 폴더>
    #[test]
    #[ignore]
    fn shared_list_round_trip() {
        assert!(std::env::var("USERPROFILE").is_ok_and(|p| !std::path::Path::new(&p).join("claude-memory").exists()), "실제 공유 열쇠를 쓰지 않게 빈 USERPROFILE 로");
        let s = shared();
        let mut b = booking();
        b.id = 7;
        b.name = "롯데호텔 서울".into();
        b.paid = 0;
        upsert(&s, b.clone()).unwrap();
        assert_eq!(s.lock().unwrap().bookings[0].name, "롯데호텔 서울");
        change(&s, |st| { st.bookings[0].enabled = false; Ok(()) }).unwrap();
        let v = remote("state", None).unwrap();
        assert_eq!(v["bookings"][0]["enabled"], false);
        remote("del/7", Some(&json!({}))).unwrap();
    }
}
