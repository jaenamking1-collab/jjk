//! 숙소 등록·수정·호텔 고르기 칸. 일정 칸처럼 노치 아래로 물방울처럼 나온다.
//! 여기는 칸의 내용과 자판 규칙만, 그림은 hotel_draw.rs, 자판·포커스 연결은 main.rs(hf_*).
use crate::hotel::{self, Booking, Candidate, Shared};
use serde_json::json;
use std::time::Instant;
use windows::Win32::Foundation::HWND;

pub const LABELS: [&str; 10] = [
    "호텔명 (예: 롯데 호텔 서울)",
    "예약 링크 (선택 · Ctrl+V 붙여넣기)",
    "체크인 (YYYY-MM-DD)",
    "체크아웃 (YYYY-MM-DD)",
    "성인 인원",
    "어린이 나이 (없으면 빈칸 · 예: 5,8)",
    "객실 수",
    "표시 통화 (기본 KRW)",
    "예약 총액 (빈칸이면 첫 최저가가 기준)",
    "알릴 최소 하락액",
];
pub const DOMESTIC: usize = 10; // 글자 칸 다음 칸: 국내 숙소 켜고 끄기

pub enum Mode {
    Edit(Option<Booking>),
    Hotels(u64, Vec<Candidate>),
}

#[derive(PartialEq, Debug)]
pub enum Act {
    None,
    Save,
    Close,
    Paste,
}

pub struct Form {
    pub mode: Mode,
    pub vals: Vec<String>,
    pub domestic: bool,
    pub focus: usize, // 고른 칸(호텔 고르기에선 고른 호텔 번호)
    pub comp: String, // 조합 중인 한글
    pub error: String,
    pub focused: bool,
    pub closing: bool,
    pub parked: bool, // 다른 창으로 가서 접어 둠(적던 것은 남는다)
    pub prev: HWND,   // 칸을 열기 전 앞에 있던 창(닫으면 돌려준다)
    pub caret: Instant,
}

pub fn edit(shared: &Shared, id: Option<u64>) -> Form {
    let old = id.and_then(|id| shared.lock().ok()?.bookings.iter().find(|b| b.id == id).cloned());
    Form::new(Mode::Edit(old))
}

/// 이름이 겹친 호텔 후보. 고를 게 없으면 None.
pub fn resolve(shared: &Shared, id: u64) -> Option<Form> {
    let cs = {
        let state = shared.lock().ok()?;
        let b = state.bookings.iter().find(|b| b.id == id)?;
        hotel::pending_candidates(b, state.reports.get(&id)?)
    };
    (!cs.is_empty()).then(|| Form::new(Mode::Hotels(id, cs)))
}

impl Form {
    pub fn new(mode: Mode) -> Form {
        let (vals, domestic) = match &mode {
            Mode::Edit(Some(b)) => (
                vec![
                    b.name.clone(),
                    b.original.clone(),
                    b.arrival.clone(),
                    b.departure.clone(),
                    b.adults.to_string(),
                    b.ages.iter().map(u8::to_string).collect::<Vec<_>>().join(","),
                    b.rooms.to_string(),
                    b.currency.clone(),
                    if b.paid == 0 { String::new() } else { hotel::money_input(b.paid, &b.currency) },
                    hotel::money_input(b.min_drop, &b.currency),
                ],
                b.domestic,
            ),
            Mode::Edit(None) => {
                let today = hotel::now().0;
                (
                    vec![
                        String::new(),
                        String::new(),
                        crate::gcal::date_str(today + 7),
                        crate::gcal::date_str(today + 8),
                        "2".into(),
                        String::new(),
                        "1".into(),
                        "KRW".into(),
                        String::new(),
                        "1000".into(),
                    ],
                    true,
                )
            }
            Mode::Hotels(..) => (vec![], false),
        };
        Form { mode, vals, domestic, focus: 0, comp: String::new(), error: String::new(), focused: false, closing: false, parked: false, prev: HWND::default(), caret: Instant::now() }
    }

    fn count(&self) -> usize {
        match &self.mode {
            Mode::Edit(_) => DOMESTIC + 1,
            Mode::Hotels(_, cs) => cs.len(),
        }
    }

    /// 칸 고르기(마우스). 국내 숙소 칸은 누를 때마다 켜고 끈다.
    pub fn pick(&mut self, i: usize) {
        if matches!(self.mode, Mode::Edit(_)) && i == DOMESTIC {
            self.domestic = !self.domestic;
        }
        self.focus = i.min(self.count().saturating_sub(1));
        self.comp.clear();
    }

    fn step(&mut self, d: i32) {
        let n = self.count() as i32;
        if n > 0 {
            self.focus = (self.focus as i32 + d).rem_euclid(n) as usize;
        }
        self.comp.clear();
    }

    /// 고른 글자 칸 끝에 붙인다
    // ponytail: 커서는 늘 칸 끝. 가운데 고치기는 지우고 다시 친다 — 불편하다는 말이 나오면 일정 칸(Ent::cur)처럼 커서를 둔다.
    pub fn insert(&mut self, t: &str) {
        if let Some(v) = self.vals.get_mut(self.focus) {
            v.push_str(t);
        }
        self.error.clear();
    }

    pub fn char(&mut self, c: u32) -> Act {
        self.caret = Instant::now();
        match c {
            8 => {
                if let Some(v) = self.vals.get_mut(self.focus) {
                    v.pop();
                }
            }
            22 => return Act::Paste, // Ctrl+V
            32 if self.focus == DOMESTIC && matches!(self.mode, Mode::Edit(_)) => self.domestic = !self.domestic,
            c if c >= 32 && c != 127 => {
                if let Some(ch) = char::from_u32(c) {
                    self.insert(&ch.to_string());
                }
            }
            _ => {} // Enter·Esc·Tab 은 key 에서
        }
        Act::None
    }

    pub fn key(&mut self, k: u32, shift: bool) -> Act {
        self.caret = Instant::now();
        match k {
            0x0D => return Act::Save,
            0x1B => return Act::Close,
            0x09 => self.step(if shift { -1 } else { 1 }),
            0x26 => self.step(-1),
            0x28 => self.step(1),
            _ => {}
        }
        Act::None
    }

    /// 저장(등록·수정) 또는 고른 호텔 연결. 안 되면 까닭을 error 에 두고 false.
    pub fn save(&mut self, shared: &Shared) -> bool {
        let r = match &self.mode {
            Mode::Edit(old) => read(&self.vals, self.domestic, old).and_then(|b| hotel::upsert(shared, b)),
            Mode::Hotels(id, cs) => cs.get(self.focus).ok_or_else(|| "호텔을 골라 주세요".to_string()).and_then(|c| hotel::choose(shared, *id, c)),
        };
        match r {
            Ok(()) => true,
            Err(e) => {
                self.error = e;
                false
            }
        }
    }
}

fn read(vals: &[String], domestic: bool, old: &Option<Booking>) -> std::result::Result<Booking, String> {
    let v = vals.iter().map(|s| s.trim().to_string()).collect::<Vec<_>>();
    let currency = if v[7].is_empty() { "KRW".to_string() } else { v[7].to_uppercase() };
    let paid = if v[8].is_empty() {
        0
    } else {
        hotel::money(&v[8], &currency).ok_or("예약 총액을 숫자로 적어 주세요")?
    };
    let drop = hotel::money(&v[9], &currency).ok_or("최소 하락액을 숫자로 적어 주세요")?;
    let ages = if v[5].is_empty() {
        vec![]
    } else {
        v[5].split(',')
            .map(|x| x.trim().parse::<u8>().map_err(|_| "어린이 나이를 쉼표로 구분해 주세요"))
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    let id = old.as_ref().map(|b| b.id).unwrap_or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_micros()
            .min(u64::MAX as u128) as u64
    });
    let mut b = Booking::parse(
        &json!({"id":id,"name":v[0],"original":v[1],"arrival":v[2],"departure":v[3],"adults":v[4].parse::<u32>().map_err(|_|"성인 수를 확인해 주세요")?,"ages":ages,"rooms":v[6].parse::<u32>().map_err(|_|"객실 수를 확인해 주세요")?,"currency":currency,"paid":paid,"min_drop":drop,"domestic":domestic,"conditions":"","stop":"","enabled":true}),
    )?;
    if let Some(old) = old {
        if old.name == b.name
            && old.arrival == b.arrival
            && old.departure == b.departure
            && old.adults == b.adults
            && old.ages == b.ages
            && old.rooms == b.rooms
            && old.currency == b.currency
            && old.domestic == b.domestic
        {
            b.trivago_id = old.trivago_id.clone();
            b.trivago_query = old.trivago_query.clone();
            b.mrt_id = old.mrt_id;
            b.naver_id = old.naver_id.clone();
            b.last_price = old.last_price;
            b.paid_auto = old.paid_auto && b.paid == old.paid;
            if b.paid_auto {
                b.paid_by = old.paid_by.clone();
            }
            if b.paid == old.paid && b.min_drop == old.min_drop {
                b.alerted = old.alerted;
            }
        } else if old.paid_auto && b.paid == old.paid {
            // 옛 조건에서 자동으로 잡은 기준가를 새 조건에 붙이지 않는다
            b.paid = 0;
        }
    }
    Ok(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typing_moves_and_reads() {
        let mut f = Form::new(Mode::Edit(None));
        for c in "테스트 호텔".chars() {
            f.char(c as u32);
        }
        assert_eq!(f.key(0x09, false), Act::None);
        assert_eq!(f.focus, 1);
        assert_eq!(f.key(0x09, true), Act::None);
        f.char(8);
        assert_eq!(f.vals[0], "테스트 호");
        assert_eq!(f.char(22), Act::Paste);
        f.focus = DOMESTIC;
        f.char(32);
        assert!(!f.domestic);
        f.key(0x28, false); // 마지막 칸에서 아래 → 첫 칸
        assert_eq!(f.focus, 0);
        assert_eq!(f.key(0x0D, false), Act::Save);
        assert_eq!(f.key(0x1B, false), Act::Close);
        let b = read(&f.vals, f.domestic, &None).unwrap();
        assert_eq!((b.name.as_str(), b.adults, b.rooms, b.currency.as_str(), b.domestic), ("테스트 호", 2, 1, "KRW", false));
        f.vals[4] = "둘".into();
        assert_eq!(read(&f.vals, true, &None).unwrap_err(), "성인 수를 확인해 주세요");
    }

    #[test]
    fn auto_baseline_follows_conditions() {
        let mut f = Form::new(Mode::Edit(None));
        f.vals[0] = "예시 호텔".into();
        let mut old = read(&f.vals, true, &None).unwrap();
        old.paid = 700000;
        old.paid_auto = true;
        old.paid_by = "마이리얼트립".into();
        let mut f = Form::new(Mode::Edit(Some(old.clone())));
        let same = read(&f.vals, f.domestic, &Some(old.clone())).unwrap();
        assert!(same.paid_auto && same.paid == 700000 && same.paid_by == "마이리얼트립");
        f.vals[4] = "3".into(); // 인원이 바뀌면 옛 자동 기준가는 버린다
        let moved = read(&f.vals, f.domestic, &Some(old)).unwrap();
        assert_eq!((moved.paid, moved.paid_auto), (0, false));
    }
}
