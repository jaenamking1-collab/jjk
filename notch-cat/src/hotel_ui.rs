use crate::hotel::{self, Booking, Candidate, Poke, Shared};
use crate::settings::{paint_button, text_of, wz, BAD, BG, FG, FIELD};
use serde_json::json;
use std::cell::RefCell;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::DRAWITEMSTRUCT;
use windows::Win32::UI::HiDpi::GetDpiForSystem;
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::*;
#[derive(Clone)]
enum Mode {
    Edit(Option<Booking>),
    Hotels(u64, Vec<Candidate>),
}
#[derive(Clone)]
struct Form {
    win: HWND,
    fields: Vec<HWND>,
    list: Option<HWND>,
    domestic: Option<HWND>,
    error: HWND,
    fonts: [HFONT; 2],
    brushes: [HBRUSH; 2],
    shared: Shared,
    poke: Poke,
    mode: Mode,
}
thread_local! {static FORM:RefCell<Option<Form>>=const{RefCell::new(None)};}
pub fn hwnd() -> Option<HWND> {
    FORM.with(|f| f.borrow().as_ref().map(|f| f.win))
}
pub unsafe fn edit(shared: Shared, poke: Poke, id: Option<u64>) {
    let old = id.and_then(|id| {
        shared
            .lock()
            .ok()?
            .bookings
            .iter()
            .find(|b| b.id == id)
            .cloned()
    });
    open(shared, poke, Mode::Edit(old));
}
pub unsafe fn resolve(shared: Shared, poke: Poke, id: u64) {
    let cs = {
        let state = shared.lock().unwrap();
        state
            .bookings
            .iter()
            .find(|b| b.id == id)
            .and_then(|b| {
                state
                    .reports
                    .get(&id)
                    .map(|r| hotel::pending_candidates(b, r))
            })
            .unwrap_or_default()
    };
    if !cs.is_empty() {
        open(shared, poke, Mode::Hotels(id, cs));
    }
}
unsafe fn open(shared: Shared, poke: Poke, mode: Mode) {
    if let Some(h) = hwnd() {
        let _ = DestroyWindow(h);
    }
    let inst = GetModuleHandleW(None).unwrap_or_default();
    let cls = w!("NotchCatHotel");
    RegisterClassW(&WNDCLASSW {
        lpfnWndProc: Some(proc),
        hInstance: inst.into(),
        hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
        lpszClassName: cls,
        ..Default::default()
    });
    let mut work = RECT::default();
    let _ = SystemParametersInfoW(
        SPI_GETWORKAREA,
        0,
        Some(&mut work as *mut _ as _),
        Default::default(),
    );
    let (width, height) = (740.0, 535.0);
    let k = (GetDpiForSystem() as f32 / 96.0)
        .min((work.bottom - work.top - 60) as f32 / height)
        .min((work.right - work.left - 32) as f32 / width)
        .max(0.5);
    let px = |v: f32| (v * k).round() as i32;
    let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU;
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: px(width),
        bottom: px(height),
    };
    let _ = AdjustWindowRectEx(&mut rc, style, false, Default::default());
    let (ww, wh) = (rc.right - rc.left, rc.bottom - rc.top);
    let Ok(win) = CreateWindowExW(
        Default::default(),
        cls,
        w!("노치 고양이 · 숙소 등록"),
        style,
        work.left + (work.right - work.left - ww) / 2,
        (work.top + (work.bottom - work.top - wh) / 2).max(work.top),
        ww,
        wh,
        None,
        None,
        inst,
        None,
    ) else {
        return;
    };
    let dark = 1i32;
    let _ = DwmSetWindowAttribute(win, DWMWINDOWATTRIBUTE(20), &dark as *const _ as _, 4);
    let font = |size: f32, bold: bool| {
        CreateFontW(
            -px(size),
            0,
            0,
            0,
            if bold { 700 } else { 400 },
            0,
            0,
            0,
            1,
            0,
            0,
            5,
            0,
            w!("Malgun Gothic"),
        )
    };
    let fonts = [font(12.0, false), font(18.0, true)];
    let mk =
        |cls: PCWSTR, t: &str, style: u32, x: f32, y: f32, w: f32, h: f32, id: i32, font: usize| {
            let ctl = CreateWindowExW(
                Default::default(),
                cls,
                PCWSTR(wz(t).as_ptr()),
                WS_CHILD | WS_VISIBLE | WINDOW_STYLE(style),
                px(x),
                px(y),
                px(w),
                px(h),
                win,
                HMENU(id as usize as _),
                inst,
                None,
            )
            .unwrap_or_default();
            SendMessageW(ctl, WM_SETFONT, WPARAM(fonts[font].0 as usize), LPARAM(1));
            ctl
        };
    let label = |t: &str, x: f32, y: f32, w: f32, h: f32| mk(w!("STATIC"), t, 0, x, y, w, h, -1, 0);
    let button = |t: &str, x: f32, y: f32, w: f32, id: i32| {
        mk(
            w!("BUTTON"),
            t,
            WS_TABSTOP.0 | BS_OWNERDRAW as u32,
            x,
            y,
            w,
            32.0,
            id,
            0,
        )
    };
    let mut f = Form {
        win,
        fields: vec![],
        list: None,
        domestic: None,
        error: HWND::default(),
        fonts,
        brushes: [CreateSolidBrush(BG), CreateSolidBrush(FIELD)],
        shared: shared.clone(),
        poke,
        mode: mode.clone(),
    };
    match mode {
        Mode::Edit(old) => {
            mk(
                w!("STATIC"),
                if old.is_some() {
                    "등록한 호텔 수정"
                } else {
                    "가격을 볼 호텔 등록"
                },
                0,
                24.0,
                20.0,
                690.0,
                30.0,
                -1,
                1,
            );
            label(
                "1시간마다 업체별 최저가를 받습니다. 알림은 08:00~23:00에만 보냅니다.",
                24.0,
                61.0,
                690.0,
                22.0,
            );
            let today = hotel::now().0;
            let values = if let Some(b) = &old {
                vec![
                    b.name.clone(),
                    b.original.clone(),
                    b.arrival.clone(),
                    b.departure.clone(),
                    b.adults.to_string(),
                    b.ages
                        .iter()
                        .map(u8::to_string)
                        .collect::<Vec<_>>()
                        .join(","),
                    b.rooms.to_string(),
                    b.currency.clone(),
                    if b.paid == 0 {
                        String::new()
                    } else {
                        hotel::money_input(b.paid, &b.currency)
                    },
                    hotel::money_input(b.min_drop, &b.currency),
                ]
            } else {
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
                ]
            };
            let labels = [
                "호텔명 (예: 롯데 호텔 서울)",
                "예약 링크 (선택)",
                "체크인 (YYYY-MM-DD)",
                "체크아웃 (YYYY-MM-DD)",
                "성인 인원",
                "어린이 나이 (없으면 빈칸 / 예: 5,8)",
                "객실 수",
                "표시 통화 (기본 KRW)",
                "예약 총액 (빈칸이면 첫 최저가가 기준)",
                "알릴 최소 하락액 (기본 1,000원)",
            ];
            for i in 0..10 {
                let x = 24.0 + (i % 2) as f32 * 356.0;
                let y = 98.0 + (i / 2) as f32 * 62.0;
                label(labels[i], x, y, 332.0, 18.0);
                f.fields.push(mk(
                    w!("EDIT"),
                    &values[i],
                    WS_TABSTOP.0 | ES_AUTOHSCROLL as u32,
                    x,
                    y + 22.0,
                    332.0,
                    27.0,
                    100 + i as i32,
                    0,
                ));
            }
            let check = mk(
                w!("BUTTON"),
                "국내 숙소",
                WS_TABSTOP.0 | BS_AUTOCHECKBOX as u32,
                24.0,
                418.0,
                220.0,
                26.0,
                200,
                0,
            );
            SendMessageW(
                check,
                BM_SETCHECK,
                WPARAM(if old.as_ref().is_none_or(|b| b.domestic) {
                    1
                } else {
                    0
                }),
                LPARAM(0),
            );
            f.domestic = Some(check);
            label("등록하면 호텔명·날짜·인원을 가격 서비스에 보냅니다. 참고가는 객실·취소·추가금 조건을 확인해 주세요.",24.0,453.0,692.0,35.0);
            button("저장하고 감시 시작", 526.0, 491.0, 190.0, IDOK.0);
            button("닫기", 432.0, 491.0, 82.0, IDCANCEL.0);
            f.error = label("", 24.0, 491.0, 395.0, 38.0);
        }
        Mode::Hotels(_, cs) => {
            mk(
                w!("STATIC"),
                "예약한 호텔을 골라 주세요",
                0,
                24.0,
                20.0,
                690.0,
                30.0,
                -1,
                1,
            );
            label(
                "이름이 겹칠 때만 한 번 선택합니다. 지점·도시를 확인해 주세요.",
                24.0,
                67.0,
                690.0,
                34.0,
            );
            let list = mk(
                w!("LISTBOX"),
                "",
                WS_TABSTOP.0 | WS_VSCROLL.0 | LBS_NOTIFY as u32,
                24.0,
                118.0,
                692.0,
                302.0,
                201,
                0,
            );
            for c in &cs {
                let t = wz(&format!("[{}] {} · {}", c.provider, c.name, c.detail));
                SendMessageW(list, LB_ADDSTRING, WPARAM(0), LPARAM(t.as_ptr() as isize));
            }
            SendMessageW(list, LB_SETCURSEL, WPARAM(0), LPARAM(0));
            f.list = Some(list);
            button("선택한 호텔 연결", 526.0, 476.0, 190.0, IDOK.0);
            button("닫기", 432.0, 476.0, 82.0, IDCANCEL.0);
            f.error = label("", 24.0, 476.0, 395.0, 43.0);
        }
    }
    FORM.with(|s| *s.borrow_mut() = Some(f.clone()));
    let _ = ShowWindow(win, SW_SHOW);
    let _ = SetForegroundWindow(win);
    if let Some(h) = f.fields.first().or(f.list.as_ref()) {
        let _ = SetFocus(*h);
    }
}
unsafe fn read(f: &Form, old: &Option<Booking>) -> std::result::Result<Booking, String> {
    let v = f
        .fields
        .iter()
        .map(|h| text_of(*h).trim().to_string())
        .collect::<Vec<_>>();
    let currency = v[7].to_uppercase();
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
            .map(|x| {
                x.trim()
                    .parse::<u8>()
                    .map_err(|_| "어린이 나이를 쉼표로 구분해 주세요")
            })
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    let id = old.as_ref().map(|b| b.id).unwrap_or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_micros()
            .min(u64::MAX as u128) as u64
    });
    let domestic = f
        .domestic
        .is_some_and(|h| SendMessageW(h, BM_GETCHECK, WPARAM(0), LPARAM(0)).0 == 1);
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
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let Some(f) = FORM.with(|s| s.borrow().clone()) else {
        return DefWindowProcW(hwnd, msg, wp, lp);
    };
    match msg {
        WM_ERASEBKGND => {
            let mut rc = RECT::default();
            let _ = GetClientRect(hwnd, &mut rc);
            FillRect(HDC(wp.0 as _), &rc, f.brushes[0]);
            return LRESULT(1);
        }
        WM_CTLCOLORSTATIC | WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX | WM_CTLCOLORBTN => {
            let dc = HDC(wp.0 as _);
            let field = msg == WM_CTLCOLOREDIT || msg == WM_CTLCOLORLISTBOX;
            SetTextColor(dc, if HWND(lp.0 as _) == f.error { BAD } else { FG });
            SetBkColor(dc, if field { FIELD } else { BG });
            return LRESULT(f.brushes[field as usize].0 as isize);
        }
        WM_DRAWITEM => {
            let d = &*(lp.0 as *const DRAWITEMSTRUCT);
            paint_button(d, d.CtlID == IDOK.0 as u32, f.brushes[0]);
            return LRESULT(1);
        }
        WM_COMMAND => {
            let id = (wp.0 & 0xffff) as i32;
            if id == IDCANCEL.0 {
                let _ = DestroyWindow(hwnd);
                return LRESULT(0);
            }
            if id == IDOK.0 {
                let result = match &f.mode {
                    Mode::Edit(old) => read(&f, old).and_then(|b| hotel::upsert(&f.shared, b)),
                    Mode::Hotels(id, cs) => {
                        let n = f
                            .list
                            .map(|h| SendMessageW(h, LB_GETCURSEL, WPARAM(0), LPARAM(0)).0)
                            .unwrap_or(-1);
                        if n < 0 {
                            Err("호텔을 골라 주세요".into())
                        } else {
                            cs.get(n as usize)
                                .ok_or("호텔을 다시 골라 주세요".into())
                                .and_then(|c| hotel::choose(&f.shared, *id, c))
                        }
                    }
                };
                match result {
                    Ok(()) => {
                        let _ = f.poke.send(());
                        let _ = DestroyWindow(hwnd);
                    }
                    Err(e) => {
                        let _ = SetWindowTextW(f.error, PCWSTR(wz(&e).as_ptr()));
                    }
                }
            }
            return LRESULT(0);
        }
        WM_DESTROY => {
            FORM.with(|s| *s.borrow_mut() = None);
            for h in f.fonts {
                let _ = DeleteObject(h);
            }
            for h in f.brushes {
                let _ = DeleteObject(h);
            }
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}
