//! 숙소 가격 감시. 공개 MCP 두 곳을 직접 호출하며 LLM·API 키가 필요 없다.
//! 업체별 참고 최저가를 비교하고 한국 시각 08~23시에 가격 하락을 알린다.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use windows::core::HSTRING;
use windows::Foundation::{AsyncStatus, IAsyncOperationWithProgress, Uri};
use windows::Storage::Streams::UnicodeEncoding;
use windows::Web::Http::{
    HttpClient, HttpMethod, HttpRequestMessage, HttpResponseMessage, HttpStringContent,
};

pub const MAX: usize = 30;
const EVERY: Duration = Duration::from_secs(3600);
const RETRY: Duration = Duration::from_secs(30 * 60);
const TRIVAGO: &str = "https://mcp.trivago.com/mcp";
const MRT: &str = "https://mcp-servers.myrealtrip.com/mcp";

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
    pub bound: Option<Binding>,
    pub alerted: Option<u64>,
    pub last_price: Option<u64>,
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
}

#[derive(Clone, Default)]
pub struct Report {
    pub message: String,
    pub candidates: Vec<Candidate>,
    pub offers: Vec<Offer>,
    pub checked: String,
    pub due: Option<Instant>,
    pub busy: bool,
    pub started: Option<Instant>,
    pub resolved_trivago: String,
    pub resolved_trivago_query: String,
    pub resolved_mrt: u64,
    pub previous: Option<u64>,
}

#[derive(Clone)]
pub struct State {
    pub bookings: Vec<Booking>,
    pub reports: HashMap<u64, Report>,
    pub error: String,
    pub version: u64,
    pub paused: bool,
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
        json!({"id":self.id,"name":self.name,"arrival":self.arrival,"departure":self.departure,"adults":self.adults,"ages":self.ages,"rooms":self.rooms,"paid":self.paid,"currency":self.currency,"original":self.original,"conditions":self.conditions,"min_drop":self.min_drop,"stop":self.stop,"domestic":self.domestic,"enabled":self.enabled,"trivago_id":self.trivago_id,"trivago_query":self.trivago_query,"mrt_id":self.mrt_id,"bound":self.bound.as_ref().map(|b|json!({"key":b.key,"signature":b.signature})),"alerted":self.alerted,"last_price":self.last_price})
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
            bound: v["bound"].as_object().map(|_| Binding {
                key: text(&v["bound"], "key"),
                signature: v["bound"]["signature"].clone(),
            }),
            alerted: v["alerted"].as_u64(),
            last_price: v["last_price"].as_u64(),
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
    fn load() -> Self {
        let mut s = Self {
            bookings: vec![],
            reports: HashMap::new(),
            error: String::new(),
            version: 0,
            paused: false,
        };
        let p = crate::data_dir().join("hotel-watch.dat");
        if !p.exists() {
            return s;
        }
        match crate::clip::read(&p).and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
            Some(v) if v["version"] == 1 && v["bookings"].is_array() => {
                for v in v["bookings"].as_array().unwrap() {
                    match Booking::parse(v) {
                        Ok(b) if !s.bookings.iter().any(|old| old.id == b.id) => s.bookings.push(b),
                        _ => {
                            s.error =
                                "저장된 숙소 정보를 읽지 못했습니다. 원본을 보존했습니다".into();
                            break;
                        }
                    }
                }
                s.paused = v["paused"].as_bool().unwrap_or(false);
                if s.bookings.len() > MAX {
                    s.error = "저장된 숙소 수가 한도를 넘었습니다".into();
                }
            }
            _ => s.error = "숙소 파일을 복호화하거나 읽지 못했습니다. 원본을 보존했습니다".into(),
        }
        s
    }
    fn save(&self) -> std::result::Result<(), String> {
        if !self.error.is_empty() {
            return Err(self.error.clone());
        }
        let v = json!({"version":1,"paused":self.paused,"bookings":self.bookings.iter().map(Booking::value).collect::<Vec<_>>()});
        if crate::clip::write(
            &crate::data_dir().join("hotel-watch.dat"),
            v.to_string().as_bytes(),
        ) {
            Ok(())
        } else {
            Err("숙소 정보를 암호화해 저장하지 못했습니다".into())
        }
    }
}

pub fn shared() -> Shared {
    Arc::new(Mutex::new(State::load()))
}
pub fn change(
    shared: &Shared,
    f: impl FnOnce(&mut State) -> std::result::Result<(), String>,
) -> std::result::Result<(), String> {
    let mut old = shared.lock().map_err(|_| "숙소 상태를 읽지 못했습니다")?;
    if !old.error.is_empty() {
        return Err(old.error.clone());
    }
    let mut next = old.clone();
    f(&mut next)?;
    next.save()?;
    next.version += 1;
    *old = next;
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
        s.reports.remove(&booking.id);
        Ok(())
    })
}
pub fn choose(shared: &Shared, id: u64, c: &Candidate) -> std::result::Result<(), String> {
    change(shared, |s| {
        let b = s
            .bookings
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or("등록된 예약이 없습니다")?;
        match c.provider.as_str() {
            "trivago" => {
                b.trivago_id = c.id.clone();
                b.trivago_query = c.name.clone();
            }
            "마이리얼트립" => {
                b.mrt_id =
                    c.id.parse()
                        .map_err(|_| "호텔 식별값이 올바르지 않습니다")?;
                b.bound = None;
                b.alerted = None;
            }
            _ => return Err("알 수 없는 서비스입니다".into()),
        }
        if let Some(r) = s.reports.get_mut(&id) {
            r.due = Some(Instant::now());
            r.offers.clear();
            r.started = None;
        }
        Ok(())
    })
}
fn wait<T: windows::core::RuntimeType + 'static, P: windows::core::RuntimeType + 'static>(
    op: IAsyncOperationWithProgress<T, P>,
) -> std::result::Result<T, String> {
    let until = Instant::now() + Duration::from_secs(40);
    while op.Status().map_err(|_| "연결 상태를 읽지 못했습니다")? == AsyncStatus::Started
    {
        if Instant::now() >= until {
            let _ = op.Cancel();
            return Err("연결 시간이 초과됐습니다".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    op.GetResults()
        .map_err(|_| "서비스 연결에 실패했습니다. 네트워크와 지역 차단 여부를 확인해 주세요".into())
}

struct Mcp {
    client: HttpClient,
    url: &'static str,
    session: Option<String>,
    next: u64,
}
impl Mcp {
    fn open(url: &'static str) -> std::result::Result<Self, String> {
        let filter = windows::Web::Http::Filters::HttpBaseProtocolFilter::new()
            .map_err(|_| "연결을 만들지 못했습니다")?;
        filter
            .SetAllowAutoRedirect(false)
            .map_err(|_| "연결 설정에 실패했습니다")?;
        let mut m = Self {
            client: HttpClient::Create(&filter).map_err(|_| "연결을 만들지 못했습니다")?,
            url,
            session: None,
            next: 0,
        };
        m.rpc("initialize",json!({"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"notch-cat","version":"0.1.0"}}),false)?;
        m.rpc("notifications/initialized", Value::Null, true)?;
        Ok(m)
    }
    fn rpc(
        &mut self,
        method: &str,
        params: Value,
        notification: bool,
    ) -> std::result::Result<Value, String> {
        self.next += 1;
        let mut body = json!({"jsonrpc":"2.0","method":method});
        if !notification {
            body["id"] = json!(self.next);
        }
        if !params.is_null() {
            body["params"] = params;
        }
        let req = HttpRequestMessage::Create(
            &HttpMethod::Post().map_err(|_| "요청을 만들지 못했습니다")?,
            &Uri::CreateUri(&HSTRING::from(self.url)).map_err(|_| "주소가 올바르지 않습니다")?,
        )
        .map_err(|_| "요청을 만들지 못했습니다")?;
        let h = req.Headers().map_err(|_| "요청 헤더를 만들지 못했습니다")?;
        let _ = h.TryAppendWithoutValidation(
            &HSTRING::from("Accept"),
            &HSTRING::from("application/json, text/event-stream"),
        );
        let _ = h.TryAppendWithoutValidation(
            &HSTRING::from("MCP-Protocol-Version"),
            &HSTRING::from("2025-03-26"),
        );
        if let Some(s) = &self.session {
            let _ =
                h.TryAppendWithoutValidation(&HSTRING::from("Mcp-Session-Id"), &HSTRING::from(s));
        }
        let content = HttpStringContent::CreateFromStringWithEncodingAndMediaType(
            &HSTRING::from(body.to_string()),
            UnicodeEncoding::Utf8,
            &HSTRING::from("application/json"),
        )
        .map_err(|_| "요청 내용을 만들지 못했습니다")?;
        req.SetContent(&content)
            .map_err(|_| "요청 내용을 넣지 못했습니다")?;
        let response: HttpResponseMessage = wait(
            self.client
                .SendRequestAsync(&req)
                .map_err(|_| "서비스에 연결하지 못했습니다")?,
        )?;
        let code = response
            .StatusCode()
            .map_err(|_| "응답 상태를 읽지 못했습니다")?
            .0;
        if code == 429 {
            return Err("조회가 많아 서비스가 잠시 제한했습니다. 30분 뒤 다시 확인합니다".into());
        }
        if code == 403 {
            return Err("서비스가 접속을 거절했습니다. 지역 차단 여부를 확인해 주세요".into());
        }
        if !(200..300).contains(&code) {
            return Err(format!("가격 서비스가 정상 응답하지 않았습니다 ({code})"));
        }
        if let Ok(h) = response.Headers() {
            if let Ok(s) = h.Lookup(&HSTRING::from("Mcp-Session-Id")) {
                self.session = Some(s.to_string());
            }
        }
        if notification {
            return Ok(Value::Null);
        }
        let content = response.Content().map_err(|_| "응답을 읽지 못했습니다")?;
        let raw = wait(
            content
                .ReadAsStringAsync()
                .map_err(|_| "응답을 읽지 못했습니다")?,
        )?
        .to_string();
        if raw.len() > 12 * 1024 * 1024 {
            return Err("가격 응답이 너무 큽니다".into());
        }
        parse_rpc(&raw, self.next)
    }
    fn call(&mut self, name: &str, args: Value) -> std::result::Result<Value, String> {
        let v = self.rpc("tools/call", json!({"name":name,"arguments":args}), false)?;
        payload(&v)
    }
}
fn parse_rpc(raw: &str, id: u64) -> std::result::Result<Value, String> {
    let parse = |s: &str| -> Option<Value> {
        let v: Value = serde_json::from_str(s).ok()?;
        (v["id"].as_u64() == Some(id)).then_some(v)
    };
    let v = if raw.trim_start().starts_with('{') {
        parse(raw)
    } else {
        let mut found = None;
        let mut data = String::new();
        for line in raw.replace("\r\n", "\n").lines().chain(std::iter::once("")) {
            if line.is_empty() {
                if let Some(v) = parse(&data) {
                    found = Some(v);
                    break;
                }
                data.clear();
            } else if let Some(s) = line.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                data.push_str(s.trim_start());
            }
        }
        found
    }
    .ok_or("가격 응답 형식을 읽지 못했습니다")?;
    if !v["error"].is_null() {
        return Err("가격 서비스가 요청을 처리하지 못했습니다".into());
    }
    Ok(v["result"].clone())
}
fn payload(v: &Value) -> std::result::Result<Value, String> {
    if v["isError"].as_bool() == Some(true) {
        return Err("가격 서비스가 조회 오류를 반환했습니다".into());
    }
    if v["structuredContent"].is_object() {
        return Ok(v["structuredContent"].clone());
    }
    for c in v["content"].as_array().into_iter().flatten() {
        if c["type"] == "text" {
            if let Some(s) = c["text"].as_str() {
                if let Ok(j) = serde_json::from_str(s) {
                    return Ok(j);
                }
            }
        }
    }
    Err("가격 서비스가 읽을 수 있는 데이터를 반환하지 않았습니다".into())
}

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
            });
        }
    }
    (cs, os)
}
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
fn name_aliases(name: &str) -> Vec<String> {
    let mut out = vec![name_key(name)];
    if let Some((current, old)) = name.split_once("(구:") {
        out.push(name_key(current));
        if let Some(old) = old.split(')').next() {
            out.push(name_key(old));
        }
    } else if let Some(old) = name.split("구:").nth(1).and_then(|s| s.split(')').next()) {
        out.push(name_key(old));
    }
    out.retain(|s| !s.is_empty());
    out.sort();
    out.dedup();
    out
}
fn unique_hotel_names(names: &[String], provider: &str, cs: &[Candidate]) -> Option<Candidate> {
    let keys = names
        .iter()
        .flat_map(|s| name_aliases(s))
        .collect::<Vec<_>>();
    let mut hits: Vec<&Candidate> = vec![];
    for c in cs.iter().filter(|c| c.provider == provider) {
        if name_aliases(&c.name).iter().any(|k| keys.contains(k))
            && !hits.iter().any(|old| old.id == c.id)
        {
            hits.push(c);
        }
    }
    (hits.len() == 1).then(|| hits[0].clone())
}
#[cfg(test)]
fn unique_hotel(name: &str, provider: &str, cs: &[Candidate]) -> Option<String> {
    unique_hotel_names(&[name.to_string()], provider, cs).map(|c| c.id)
}
pub fn pending_candidates(b: &Booking, r: &Report) -> Vec<Candidate> {
    r.candidates
        .iter()
        .filter(|c| match c.provider.as_str() {
            "trivago" => b.trivago_id.is_empty(),
            "마이리얼트립" => b.mrt_id == 0,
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
fn merge_candidates(report: &mut Report, candidates: Vec<Candidate>) {
    for c in candidates {
        if !report
            .candidates
            .iter()
            .any(|old| old.provider == c.provider && old.id == c.id)
        {
            report.candidates.push(c);
        }
    }
}
fn add_trivago_result(report: &mut Report, b: &mut Booking, v: &Value, names: &[String]) {
    let (cs, _) = parse_trivago(v, b);
    if b.trivago_id.is_empty() {
        if let Some(c) = unique_hotel_names(names, "trivago", &cs) {
            b.trivago_id = c.id;
            b.trivago_query = c.name;
        }
    } else if let Some(c) = cs.iter().find(|c| c.id == b.trivago_id) {
        b.trivago_query = c.name.clone();
    }
    let (_, offers) = parse_trivago(v, b);
    report.offers.extend(offers);
    merge_candidates(report, cs);
}
fn mrt_context_matches(v: &Value, b: &Booking) -> bool {
    v["success"] == true
        && v["property"]["gid"].as_u64() == Some(b.mrt_id)
        && v["searchParams"]["checkIn"] == b.arrival
        && v["searchParams"]["checkOut"] == b.departure
        && v["searchParams"]["adultCount"].as_u64() == Some(b.adults as u64)
        && v["searchParams"]["childCount"].as_u64() == Some(b.ages.len() as u64)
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
fn check(original: &Booking) -> Report {
    let mut b = original.clone();
    let mut report = Report::default();
    let mut errors = vec![];
    let mut names = vec![b.name.clone()];
    if !b.trivago_query.is_empty() {
        names.push(b.trivago_query.clone());
    }
    let query = if b.trivago_query.is_empty() {
        b.name.clone()
    } else {
        b.trivago_query.clone()
    };
    let common = json!({"arrival":b.arrival,"departure":b.departure,"adults":b.adults,"children":b.ages.len(),"children_ages":b.ages.iter().map(u8::to_string).collect::<Vec<_>>().join("-"),"rooms":b.rooms,"country":"KR","currency":b.currency,"language":"KO_KR"});
    let mut trivago = match Mcp::open(TRIVAGO) {
        Ok(m) => Some(m),
        Err(e) => {
            errors.push(format!("트리바고: {e}"));
            None
        }
    };
    let mut first = None;
    if let Some(m) = trivago.as_mut() {
        let mut args = common.clone();
        args["query"] = json!(query);
        match m.call("trivago-accommodation-search", args) {
            Ok(v) => {
                add_trivago_result(&mut report, &mut b, &v, &names);
                first = Some(v);
            }
            Err(e) => errors.push(format!("트리바고: {e}")),
        }
    }
    if !b.trivago_query.is_empty() {
        names.push(b.trivago_query.clone());
    }
    let mut identity = None;
    match Mcp::open(MRT).and_then(|mut m|{
        if b.mrt_id==0{
            let keyword=if b.trivago_query.is_empty(){b.name.clone()}else{b.trivago_query.clone()};
            let v=m.call("searchStays",json!({"keyword":keyword,"checkIn":b.arrival,"checkOut":b.departure,"adultCount":b.adults,"childCount":b.ages.len(),"isDomestic":b.domestic,"size":5}))?;
            let cs=v["stays"].as_array().into_iter().flatten().filter_map(|s|s["gid"].as_u64().map(|id|Candidate{provider:"마이리얼트립".into(),id:id.to_string(),name:text(s,"name"),detail:text(s,"description")})).collect::<Vec<_>>();
            if let Some(c)=unique_hotel_names(&names,"마이리얼트립",&cs){b.mrt_id=c.id.parse().unwrap_or(0);}
            merge_candidates(&mut report,cs);
        }
        if b.mrt_id>0{
            let v=m.call("getStayDetail",json!({"gid":b.mrt_id,"checkIn":b.arrival,"checkOut":b.departure,"adultCount":b.adults,"childCount":b.ages.len()}))?;
            if mrt_context_matches(&v,&b){
                let name=text(&v["property"],"name");if !name.is_empty(){names.push(name);}
                report.offers.extend(parse_mrt(&v,&b));identity=Some(v);
            }
        }Ok(())
    }){Ok(())=>{},Err(e)=>errors.push(format!("마이리얼트립: {e}"))}
    // 사용자 별칭으로 놓친 호텔을 이미 확인된 다른 서비스의 정식 명칭으로 다시 찾는다.
    if let Some(v) = &first {
        add_trivago_result(&mut report, &mut b, v, &names);
    }
    let trivago_count = prices(&report, &b.currency)
        .iter()
        .filter(|o| provider_key(&o.provider) != "myrealtrip")
        .count();
    // 동일한 날짜·인원·객실·통화로만 보조 검색한다. 조건을 바꿔 업체 수를 채우지 않는다.
    if first.is_some() && trivago_count < 3 {
        if let (Some(m), Some(detail)) = (trivago.as_mut(), identity.as_ref()) {
            let lat = detail["location"]["latitude"].as_f64();
            let lon = detail["location"]["longitude"].as_f64();
            let mut args = common.clone();
            let call = if let (Some(lat), Some(lon)) = (lat, lon) {
                if lat.is_finite()
                    && lon.is_finite()
                    && (-90.0..=90.0).contains(&lat)
                    && (-180.0..=180.0).contains(&lon)
                {
                    args["latitude"] = json!(lat);
                    args["longitude"] = json!(lon);
                    Some("trivago-accommodation-radius-search")
                } else {
                    None
                }
            } else {
                names
                    .last()
                    .filter(|name| name_key(name) != name_key(&query))
                    .map(|name| {
                        args["query"] = json!(name);
                        "trivago-accommodation-search"
                    })
            };
            if let Some(tool) = call {
                match m.call(tool, args) {
                    Ok(v) => add_trivago_result(&mut report, &mut b, &v, &names),
                    Err(e) => errors.push(format!("트리바고 보조 검색: {e}")),
                }
            }
        }
    }
    report.resolved_trivago = b.trivago_id.clone();
    report.resolved_trivago_query = b.trivago_query.clone();
    report.resolved_mrt = b.mrt_id;
    report.offers.sort_by_key(|o| o.total);
    let (day, min) = now();
    report.checked = format!(
        "{} {:02}:{:02} (한국)",
        crate::gcal::date_str(day),
        min / 60,
        min % 60
    );
    report.due = Some(Instant::now() + if errors.is_empty() { EVERY } else { RETRY });
    let ranked = prices(&report, &b.currency);
    let pending = pending_candidates(&b, &report);
    report.message = if !errors.is_empty() {
        errors.join(" / ")
    } else if !pending.is_empty() {
        format!(
            "현재 {}곳 · 미연결 가격 서비스의 호텔을 선택해 주세요",
            ranked.len()
        )
    } else if ranked.is_empty() {
        "현재 조회 가능한 가격이 없습니다".into()
    } else {
        format!(
            "현재 {}곳 비교 · 1시간마다 갱신 · 알림 08:00~23:00",
            ranked.len()
        )
    };
    // 개인 호텔명·투숙 날짜·요금은 기록하지 않고 실제 비교 업체 수만 진단한다.
    crate::log(&format!(
        "숙소 가격: 비교 {}곳 · 트리바고 경유 {}곳 · 마이리얼트립 {}곳 · 미연결 {}건",
        ranked.len(),
        ranked
            .iter()
            .filter(|o| provider_key(&o.provider) != "myrealtrip")
            .count(),
        ranked
            .iter()
            .filter(|o| provider_key(&o.provider) == "myrealtrip")
            .count(),
        pending.len()
    ));
    report
}
pub fn eligible(b: &Booking, o: &Offer) -> bool {
    o.comparable
        && o.confirmed_total
        && o.currency == b.currency
        && b.bound
            .as_ref()
            .is_some_and(|x| x.key == o.key && x.signature == o.signature)
}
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
pub fn should_notify(b: &Booking, o: &Offer, minute: i32) -> bool {
    !quiet(minute) && lower(b, o)
}
pub fn spawn(state: Shared, notes: Arc<Mutex<crate::notif::Note>>) -> Poke {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        // 화면 시험은 실서비스에 요청하지 않는다.
        if (std::env::var_os("NOTCH_CAT_TEST").is_some()
            && std::env::var_os("NOTCH_CAT_HOTEL_LIVE").is_none())
            || std::env::var_os("NOTCH_CAT_SHOT").is_some()
        {
            return;
        }
        loop {
            let forced = rx.recv_timeout(Duration::from_secs(30)).is_ok();
            let snapshot = {
                let s = state.lock().unwrap();
                if s.paused || !s.error.is_empty() {
                    continue;
                }
                s.bookings.clone()
            };
            let (day, min) = now();
            for b in snapshot.into_iter().filter(|b| b.active(day, min)) {
                {
                    let mut s = state.lock().unwrap();
                    let rep = s.reports.entry(b.id).or_default();
                    if !forced && rep.due.is_some_and(|d| d > Instant::now()) {
                        continue;
                    }
                    // 수동 확인도 60초 안에는 다시 보내지 않는다.
                    if rep.busy
                        || rep
                            .started
                            .is_some_and(|t| t.elapsed() < Duration::from_secs(60))
                    {
                        continue;
                    }
                    rep.busy = true;
                    rep.started = Some(Instant::now());
                    rep.message = "가격을 확인하고 있습니다".into();
                    s.version += 1;
                }
                let mut report = check(&b);
                report.started = Some(Instant::now());
                report.previous = b.last_price;
                let mut updated = b.clone();
                updated.trivago_id = report.resolved_trivago.clone();
                updated.trivago_query = report.resolved_trivago_query.clone();
                updated.mrt_id = report.resolved_mrt;
                let ranked = prices(&report, &b.currency);
                if let Some(o) = ranked.first() {
                    updated.last_price = Some(o.total);
                    if updated.paid == 0 {
                        updated.paid = o.total;
                    }
                }
                let best = if b.paid == 0 {
                    None
                } else {
                    ranked
                        .iter()
                        .filter(|o| should_notify(&updated, o, now().1))
                        .min_by_key(|o| o.total)
                        .cloned()
                };
                if let Some(o) = &best {
                    updated.alerted = Some(o.total);
                }
                let mut send = None;
                {
                    let mut s = state.lock().unwrap();
                    if s.paused
                        || !s
                            .bookings
                            .iter()
                            .any(|current| current.value() == b.value())
                    {
                        if let Some(r) = s.reports.get_mut(&b.id) {
                            r.busy = false;
                            r.started = None;
                            r.due = Some(Instant::now());
                        }
                        s.version += 1;
                        continue;
                    }
                    let mut next = s.clone();
                    if let Some(current) = next.bookings.iter_mut().find(|x| x.id == b.id) {
                        *current = updated;
                    }
                    match next.save() {
                        Ok(()) => {
                            s.bookings = next.bookings;
                            send = best;
                        }
                        Err(e) => s.error = e,
                    }
                    s.reports.insert(b.id, report);
                    s.version += 1;
                }
                if let Some(o) = send {
                    if quiet(now().1) {
                        continue;
                    }
                    let mut n = notes.lock().unwrap();
                    n.ver += 1;
                    n.app = if eligible(&b, &o) {
                        "숙소 가격"
                    } else {
                        "숙소 가격 · 참고 최저가"
                    }
                    .into();
                    n.title = format!(
                        "{} · {} 하락",
                        b.name,
                        amount(b.alerted.unwrap_or(b.paid) - o.total, &b.currency)
                    );
                    n.body = format!(
                        "{} · {} · {}",
                        if eligible(&b, &o) {
                            "동일 요금제"
                        } else {
                            "조건 확인 필요"
                        },
                        o.provider,
                        amount(o.total, &o.currency)
                    );
                    n.icon = None;
                    drop(n);
                    std::thread::sleep(Duration::from_secs(6));
                }
            }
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
    fn mcp_json_sse_and_error_handling() {
        assert_eq!(
            parse_rpc("{\"id\":2,\"result\":{\"a\":1}}", 2).unwrap()["a"],
            1
        );
        assert_eq!(
            parse_rpc(
                "event: message\r\ndata: {\"id\":2,\"result\":{\"a\":1}}\r\n\r\n",
                2
            )
            .unwrap()["a"],
            1
        );
        assert!(parse_rpc("{\"id\":3,\"result\":{}}", 2).is_err());
        assert!(parse_rpc("{\"id\":2,\"error\":{}}", 2).is_err());
        assert!(payload(&json!({"isError":true,"content":[{"type":"text","text":"{}"}]})).is_err());
        assert_eq!(
            payload(&json!({"content":[{"type":"text","text":"{\"stays\":[]}"}]})).unwrap()
                ["stays"],
            json!([])
        );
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
    fn hotel_identity_ignores_spaces_but_never_picks_an_ambiguous_branch() {
        let mut cs = vec![Candidate {
            provider: "trivago".into(),
            id: "100-1".into(),
            name: "롯데 호텔 서울".into(),
            detail: "서울".into(),
        }];
        assert_eq!(
            unique_hotel("롯데호텔서울", "trivago", &cs).as_deref(),
            Some("100-1")
        );
        assert!(unique_hotel("롯데호텔월드", "trivago", &cs).is_none());
        cs.push(Candidate {
            provider: "trivago".into(),
            id: "100-2".into(),
            name: "롯데 호텔 서울".into(),
            detail: "다른 지점".into(),
        });
        assert!(unique_hotel("롯데호텔서울", "trivago", &cs).is_none());
        assert!(unique_hotel("", "trivago", &cs).is_none());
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
    fn confirmed_former_hotel_name_restores_missing_comparison_source() {
        let v: Value =
            serde_json::from_str(include_str!("../tests/fixtures/trivago.json")).unwrap();
        let mrt: Value =
            serde_json::from_str(include_str!("../tests/fixtures/myrealtrip.json")).unwrap();
        let mut b = booking();
        b.mrt_id = 2680934;
        let mut r = Report::default();
        r.offers.extend(parse_mrt(&mrt, &b));
        let mut names = vec![b.name.clone()];
        add_trivago_result(&mut r, &mut b, &v, &names);
        assert!(b.trivago_id.is_empty());
        assert_eq!(prices(&r, "KRW").len(), 1);
        assert_eq!(pending_candidates(&b, &r).len(), 1);
        assert!(mrt_context_matches(&mrt, &b));
        names.push(text(&mrt["property"], "name"));
        add_trivago_result(&mut r, &mut b, &v, &names);
        assert_eq!(b.trivago_id, "100-155465");
        assert_eq!(b.trivago_query, "롯데 호텔 서울");
        assert!(pending_candidates(&b, &r).is_empty());
        let ranked = prices(&r, "KRW");
        assert_eq!(ranked.len(), 4);
        assert_eq!(
            ranked
                .iter()
                .map(|o| o.provider.as_str())
                .collect::<Vec<_>>(),
            vec!["roomsXXL", "마이리얼트립", "Trip.com", "Klook"]
        );
        assert!(ranked.windows(2).all(|w| w[0].total <= w[1].total));
        // 이미 연결한 호텔은 이름이 비슷한 다른 지점으로 바꾸지 않는다.
        b.trivago_id = "100-another-property".into();
        r.offers.clear();
        add_trivago_result(&mut r, &mut b, &v, &names);
        assert!(r.offers.is_empty());
        assert_eq!(b.trivago_id, "100-another-property");
        let mut wrong = mrt.clone();
        wrong["searchParams"]["checkIn"] = json!("2027-01-21");
        assert!(!mrt_context_matches(&wrong, &b));
    }
    #[test]
    fn partial_connections_remain_selectable_and_existing_data_survives() {
        let mut b = booking();
        b.alerted = Some(800000);
        b.last_price = Some(810000);
        let mut old = b.value();
        old.as_object_mut().unwrap().remove("trivago_query");
        let mut restored = Booking::parse(&old).unwrap();
        assert!(restored.trivago_query.is_empty());
        assert_eq!(restored.mrt_id, b.mrt_id);
        assert_eq!(restored.alerted, b.alerted);
        assert_eq!(restored.last_price, b.last_price);
        assert_eq!(restored.conditions, b.conditions);
        let mut r = Report::default();
        r.offers.push(offer());
        r.candidates = vec![
            Candidate {
                provider: "trivago".into(),
                id: "100-1".into(),
                name: "동명이인 호텔".into(),
                detail: "지점 1".into(),
            },
            Candidate {
                provider: "trivago".into(),
                id: "100-2".into(),
                name: "동명이인 호텔".into(),
                detail: "지점 2".into(),
            },
            Candidate {
                provider: "마이리얼트립".into(),
                id: b.mrt_id.to_string(),
                ..Default::default()
            },
        ];
        assert!(unique_hotel("동명이인 호텔", "trivago", &r.candidates).is_none());
        assert_eq!(prices(&r, "KRW").len(), 1);
        assert_eq!(pending_candidates(&restored, &r).len(), 2);
        restored.trivago_id = "100-2".into();
        restored.trivago_query = "정식 호텔 이름".into();
        assert!(pending_candidates(&restored, &r).is_empty());
        assert_eq!(
            Booking::parse(&restored.value()).unwrap().trivago_query,
            "정식 호텔 이름"
        );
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
    #[ignore]
    fn approved_live_sample() {
        // 사용자가 외부 전송을 명시적으로 허용한 공개 호텔·가상 날짜·인원이다.
        let mut b = booking();
        b.name = "롯데호텔 서울".into();
        b.mrt_id = 2680934;
        let r = check(&b);
        assert!(
            !r.resolved_trivago.is_empty(),
            "트리바고 숙소 연결 필요: {}",
            r.message
        );
        assert_eq!(r.resolved_mrt, b.mrt_id);
        let ranked = prices(&r, &b.currency);
        println!(
            "가상 시험 업체 {}곳: {}",
            ranked.len(),
            ranked
                .iter()
                .map(|o| o.provider.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
        assert!(
            ranked.len() >= 3,
            "가상 시험에 반환된 가격 {}곳: {}",
            ranked.len(),
            r.message
        );
    }
}
