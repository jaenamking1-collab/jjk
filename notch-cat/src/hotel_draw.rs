impl App {
    unsafe fn draw_hotels(&mut self, h: f32) {
        let state = self.hotels.lock().unwrap().clone();
        let (hits, page) = draw_hotel_panel(
            &self.g,
            &state,
            self.w.pos,
            h,
            self.open_h,
            self.pgf.pos,
            self.mouse,
            self.hotel_page,
            self.hotel_selected,
        );
        self.hotel_page = page;
        self.hits.extend(hits);
    }
}
unsafe fn draw_hotel_panel(
    g: &Gfx,
    state: &hotel::State,
    w: f32,
    h: f32,
    open_h: f32,
    fade: f32,
    mouse: (f32, f32),
    mut page: usize,
    selected: Option<u64>,
) -> (Vec<([f32; 4], Hit)>, usize) {
    let x = (WIN_W - w) / 2.0;
    let p = ((h - BAR_H) / (open_h - BAR_H)).clamp(0.0, 1.0);
    let a = ((p - 0.35) / 0.65).clamp(0.0, 1.0) * fade.clamp(0.0, 1.0);
    if a <= 0.0 {
        return (vec![], page);
    }
    let (l, r) = (x + 24.0, x + w - 24.0);
    let (mx, my) = mouse;
    let over = |b: [f32; 4]| p > 0.9 && mx >= b[0] && mx < b[2] && my >= b[1] && my < b[3];
    let mut hits = vec![];
    let mut button = |label: &str, b: [f32; 4], hit: Hit| {
        g.rrect(
            b[0],
            b[1],
            b[2] - b[0],
            b[3] - b[1],
            14.0,
            LIME,
            a * if over(b) { 0.28 } else { 0.14 },
        );
        g.text(
            label,
            &g.f_bar,
            b[0],
            b[1] + 6.0,
            b[2] - b[0],
            LIME,
            a,
            Align::Center,
        );
        hits.push((b, hit));
    };
    let pages;
    if let Some(b) = selected.and_then(|id| state.bookings.iter().find(|b| b.id == id)) {
        let report = state.reports.get(&b.id).cloned().unwrap_or_default();
        let pending = hotel::pending_candidates(b, &report);
        button("‹", [l, 18.0, l + 38.0, 46.0], Hit::HotelBack);
        if !pending.is_empty() {
            button(
                "업체 연결",
                [r - 300.0, 18.0, r - 197.0, 46.0],
                Hit::HotelResolve(b.id),
            );
        }
        button("수정", [r - 70.0, 18.0, r, 46.0], Hit::HotelEdit(b.id));
        button(
            if b.enabled {
                "감시 멈춤"
            } else {
                "감시 켜기"
            },
            [r - 185.0, 18.0, r - 82.0, 46.0],
            Hit::HotelToggle(b.id),
        );
        drop(button);
        g.text(
            &b.name,
            &g.f_sub,
            l + 48.0,
            23.0,
            r - l - if pending.is_empty() { 245.0 } else { 360.0 },
            FG,
            a,
            Align::Left,
        );
        let ranked = hotel::prices(&report, &b.currency);
        pages = ranked.len().div_ceil(4).max(1);
        page = page.min(pages - 1);
        let baseline = if b.paid == 0 {
            "첫 가격을 기다리는 중".into()
        } else {
            format!(
                "기준 {}{}",
                hotel::amount(b.paid, &b.currency),
                if b.paid_auto { format!(" (첫 조회 {})", if b.paid_by.is_empty() { "업체 미기록" } else { &b.paid_by }) } else { String::new() }
            )
        };
        // 최근 조회 최저가 흐름(오래된 것 → 지금)과 그때 환율(원화가 환율 따라 움직이는지 보려고)
        let hist = state.hist.get(&b.id).map(|h| &h[h.len().saturating_sub(4)..]).unwrap_or(&[]);
        let previous = if hist.len() > 1 {
            let flow = hist.iter().filter_map(|h| h["low"].as_u64()).map(|n| hotel::amount(n, &b.currency).split(' ').next().unwrap_or("").to_string()).collect::<Vec<_>>().join(" → ");
            let fx = hist.last().and_then(|h| h["fx"].as_f64()).map(|x| format!(" · 1달러 {x:.0}원")).unwrap_or_default();
            format!(" · 최저 흐름 {flow}{fx}")
        } else {
            String::new()
        };
        g.text(
            &format!("{} → {} · {}{}", b.arrival, b.departure, baseline, previous),
            &g.f_tiny,
            l,
            60.0,
            r - l,
            LIME,
            a * 0.9,
            Align::Left,
        );
        if ranked.is_empty() {
            g.para(
                if report.busy {
                    "가격을 확인하고 있습니다"
                } else if report.message.is_empty() {
                    "등록한 조건으로 가격을 받고 있습니다"
                } else {
                    &report.message
                },
                &g.f_body,
                l,
                135.0,
                r - l,
                FG,
                a * 0.85,
            );
        }
        // 예약 사이트는 보통 1박 값을 보여 준다 → 총액과 함께 1박 값도 적어 같은 단위로 비교하게 한다
        let nights = hotel::date(&b.departure).zip(hotel::date(&b.arrival)).map_or(1, |(d, a)| (d - a).max(1) as u64);
        for (k, o) in ranked.iter().enumerate().skip(page * 4).take(4) {
            let y = 90.0 + (k % 4) as f32 * 68.0;
            let rect = [l, y, r, y + 60.0];
            let lowest = k == 0;
            g.rrect(
                l,
                y,
                r - l,
                60.0,
                12.0,
                LIME,
                a * if over(rect) {
                    0.2
                } else if lowest {
                    0.13
                } else {
                    0.055
                },
            );
            g.text(
                &format!(
                    "{}{}{}",
                    o.provider,
                    if o.confirmed_total { "" } else { "  · 참고가" },
                    if lowest { "  · 최저" } else { "" }
                ),
                &g.f_body,
                l + 14.0,
                y + 9.0,
                330.0,
                if lowest { LIME } else { FG },
                a,
                Align::Left,
            );
            g.text(
                &hotel::amount(o.total, &o.currency),
                &g.f_body,
                l + 350.0,
                y + 9.0,
                r - l - 364.0,
                if lowest { LIME } else { FG },
                a,
                Align::Right,
            );
            // 웹에서 찾은 업체 쿠폰이 있으면 오른쪽에 따로 '쿠폰가 ≈'(예상)를 적고, 누르면 쿠폰 출처를 연다(2026-12-10)
            let cp = hotel::coupon_price(o, &state.coupons);
            if let Some((p, c)) = cp {
                let t = format!("쿠폰가 ≈ {} · {} ↗", hotel::amount(p, &o.currency), hotel::coupon_label(c));
                let tw = g.measure(&t, &g.f_tiny) + 4.0;
                g.text(&t, &g.f_tiny, r - 14.0 - tw, y + 35.0, tw, SUN, a, Align::Right);
                hits.push(([r - 14.0 - tw, y + 30.0, r - 8.0, y + 54.0], Hit::HotelCoupon(b.id, k)));
            }
            g.text(
                &format!(
                    "{}박 총액(쿠폰 전) · 1박 {} · {}",
                    nights,
                    hotel::amount(o.total / nights, &o.currency).split(' ').next().unwrap_or(""),
                    if o.detail.is_empty() { format!("{} · 객실·취소·추가금 조건 확인 필요", o.room) } else { format!("{} · {}", o.room, o.detail) }
                ),
                &g.f_tiny,
                l + 14.0,
                y + 35.0,
                if cp.is_some() { (r - l) * 0.48 } else { r - l - 28.0 },
                FG,
                a * 0.7,
                Align::Left,
            );
            hits.push((rect, Hit::HotelOffer(b.id, k)));
        }
        g.text(
            &format!(
                "{} · {}곳 비교 · 총 숙박 요금 · 누르면 예약 사이트",
                report.checked,
                ranked.len()
            ),
            &g.f_tiny,
            l,
            369.0,
            r - l,
            FG,
            a * 0.6,
            Align::Left,
        );
    } else {
        button("＋ 호텔 등록", [r - 130.0, 18.0, r, 46.0], Hit::HotelAdd);
        button(
            "지금 확인",
            [r - 246.0, 18.0, r - 142.0, 46.0],
            Hit::HotelCheck,
        );
        drop(button);
        g.text("숙소 가격", &g.f_sub, l, 23.0, 270.0, FG, a, Align::Left);
        g.text(
            "1시간마다 갱신 · 금액은 업체 판매가(쿠폰 전) · 노란 쿠폰≈ 은 웹에서 찾은 쿠폰 예상가 · 호텔을 누르면 가격 목록",
            &g.f_tiny,
            l,
            59.0,
            r - l,
            LIME,
            a * 0.9,
            Align::Left,
        );
        pages = state.bookings.len().div_ceil(4).max(1);
        page = page.min(pages - 1);
        if !state.error.is_empty() {
            g.para(&state.error, &g.f_body, l, 135.0, r - l, WARN, a);
        } else if state.bookings.is_empty() {
            g.para("호텔을 등록해 두시면 가격은 자동으로 받아 옵니다.\n예약한 총액을 넣거나 처음 받은 최저가를 기준으로 삼을 수 있습니다.\n더 낮은 새 최저가가 나오면 노치에서 알려드립니다.",&g.f_body,l,135.0,r-l,FG,a*0.9);
        }
        for (i, b) in state.bookings.iter().skip(page * 4).take(4).enumerate() {
            let y = 90.0 + i as f32 * 68.0;
            let rect = [l, y, r, y + 60.0];
            let rep = state.reports.get(&b.id);
            let ranked = rep
                .map(|r| hotel::prices(r, &b.currency))
                .unwrap_or_default();
            let lowest = ranked.first();
            g.rrect(
                l,
                y,
                r - l,
                60.0,
                12.0,
                LIME,
                a * if over(rect) { 0.16 } else { 0.065 },
            );
            g.text(
                &b.name,
                &g.f_body,
                l + 14.0,
                y + 8.0,
                350.0,
                FG,
                a,
                Align::Left,
            );
            let change = if let (Some(prev), Some(o)) = (rep.and_then(|r| r.previous), lowest) {
                if o.total < prev {
                    format!(" · 직전보다 {} ↓", hotel::amount(prev - o.total, &b.currency))
                } else if o.total > prev {
                    format!(" · 직전보다 {} ↑", hotel::amount(o.total - prev, &b.currency))
                } else {
                    String::new()
                }
            } else {
                String::new()
            };
            let (day, min) = hotel::now();
            let status = if !b.enabled {
                "감시 멈춤".into()
            } else if !b.active(day, min) {
                "감시 종료".into()
            } else if rep.is_some_and(|r| r.busy) {
                "확인 중".into()
            } else if let Some(o) = lowest {
                format!("{}{change}", hotel::amount(o.total, &o.currency))
            } else if rep.is_some_and(|r| !r.candidates.is_empty()) {
                "호텔 선택 필요".into()
            } else {
                "가격 조회 대기".into()
            };
            g.text(
                &status,
                &g.f_body,
                l + 365.0,
                y + 8.0,
                r - l - 379.0,
                if lowest.is_some() { LIME } else { SUN },
                a,
                Align::Right,
            );
            g.text(
                &format!(
                    "{} → {} · {}명 · {}객실",
                    b.arrival.get(5..).unwrap_or(&b.arrival),
                    b.departure.get(5..).unwrap_or(&b.departure),
                    b.adults as usize + b.ages.len(),
                    b.rooms
                ),
                &g.f_tiny,
                l + 14.0,
                y + 35.0,
                180.0,
                FG,
                a * 0.7,
                Align::Left,
            );
            // 첫 화면에서 바로: 업체별 최저가 싼 순서 4곳(2026-12-04 사용자 요청, 원화는 만 원 단위로 줄임).
            // 한 줄 글 대신 업체마다 작은 칸으로 나눠, 가장 싼 곳은 연두로 칠한다(2026-12-10 사용자 요청). 자리가 모자라면 비싼 쪽부터 뺀다.
            if ranked.is_empty() {
                g.text("조회 중", &g.f_tiny, l + 200.0, y + 35.0, r - l - 214.0, FG, a * 0.6, Align::Right);
            }
            let mut chips = Vec::new();
            let mut total = 0.0;
            for o in ranked.iter().take(4) {
                let mut v = if o.currency == "KRW" { format!("{:.1}만", o.total as f64 / 10000.0) } else { hotel::amount(o.total, &o.currency) };
                // 2026-12-12 사용자: 마이리얼트립 화면가(제로마진가 세금 전)도 첫 화면에
                if o.pre_tax > 0 && o.currency == "KRW" {
                    v = format!("{v}(세전 {:.1}만)", o.pre_tax as f64 / 10000.0);
                }
                let (nw, vw) = (g.measure(&o.provider, &g.f_tiny), g.measure(&v, &g.f_tiny));
                let cv = hotel::coupon_price(o, &state.coupons).map(|(p, _)| format!("쿠폰≈{:.1}만", p as f64 / 10000.0)).unwrap_or_default();
                let cw = if cv.is_empty() { 0.0 } else { 5.0 + g.measure(&cv, &g.f_tiny) };
                let w = 9.0 + nw + 5.0 + vw + cw + 9.0;
                if total + w > r - l - 214.0 {
                    break;
                }
                total += w + 6.0;
                chips.push((o, v, nw, vw, cv, cw, w));
            }
            let mut x0 = r - 12.0 - (total - 6.0).max(0.0); // 싼 곳이 왼쪽, 오른쪽 끝에 맞춘다
            for (k, (o, v, nw, vw, cv, cw, w)) in chips.into_iter().enumerate() {
                let best = k == 0;
                g.rrect(x0, y + 32.0, w, 20.0, 10.0, if best { LIME } else { FG }, a * if best { 0.2 } else { 0.07 });
                g.text(&o.provider, &g.f_tiny, x0 + 9.0, y + 34.5, nw + 2.0, FG, a * if best { 0.9 } else { 0.6 }, Align::Left);
                g.text(&v, &g.f_tiny, x0 + 9.0 + nw + 5.0, y + 34.5, vw + 2.0, if best { LIME } else { FG }, a * if best { 1.0 } else { 0.85 }, Align::Left);
                if cw > 0.0 {
                    g.text(&cv, &g.f_tiny, x0 + 9.0 + nw + 5.0 + vw + 5.0, y + 34.5, cw, SUN, a, Align::Left);
                }
                x0 += w + 6.0;
            }
            hits.push((rect, Hit::HotelView(b.id)));
        }
    }
    if pages > 1 {
        for (label, b, delta) in [
            ("‹", [r - 110.0, 386.0, r - 80.0, 410.0], -1),
            ("›", [r - 30.0, 386.0, r, 410.0], 1),
        ] {
            g.text(label, &g.f_sub, b[0], b[1], 30.0, LIME, a, Align::Center);
            hits.push((b, Hit::HotelPage(delta)));
        }
        g.text(
            &format!("{}/{}", page + 1, pages),
            &g.f_tiny,
            r - 80.0,
            390.0,
            50.0,
            FG,
            a,
            Align::Center,
        );
    }
    let footer = if hotel::quiet(hotel::now().1) {
        "알림 쉬는 시간 · 오전 8시부터 · 참고가는 객실 조건 확인"
    } else {
        "알림 08:00~23:00 · 참고 최저가는 객실·취소·추가금 확인"
    };
    g.text(
        footer,
        &g.f_tiny,
        l,
        391.0,
        r - l - 120.0,
        LIME,
        a * 0.8,
        Align::Left,
    );
    if p <= 0.9 {
        hits.clear();
    }
    (hits, page)
}
impl App {
    unsafe fn draw_hotel_form(&mut self, h: f32) {
        let t = self.drop.pos;
        if self.hf.as_ref().is_some_and(|f| f.closing) && t < 0.02 && self.drop.target == 0.0 {
            self.hf = None;
            return;
        }
        let Some(f) = self.hf.as_ref() else { return };
        let hits = draw_hotel_form(&self.g, f, h, t, self.mouse);
        self.hits.extend(hits);
    }
}
/// 숙소 등록·수정·호텔 고르기 칸: 일정 칸처럼 노치 아래로 물방울처럼 나온다.
unsafe fn draw_hotel_form(g: &Gfx, f: &hotel_ui::Form, h: f32, t: f32, mouse: (f32, f32)) -> Vec<([f32; 4], Hit)> {
    use hotel_ui::{Mode, DOMESTIC, LABELS};
    let Some((top, _)) = drop_blob(g, h, t, HF_W, HF_H) else { return vec![] };
    let a = ((t - 0.55) / 0.4).clamp(0.0, 1.0); // 칸이 거의 다 나온 뒤에 글자가 떠오른다
    if a <= 0.0 || f.closing {
        return vec![];
    }
    let cx = WIN_W / 2.0;
    let (l, r) = (cx - HF_W / 2.0 + 22.0, cx + HF_W / 2.0 - 22.0);
    let (mx, my) = mouse;
    let over = |b: [f32; 4]| mx >= b[0] && mx < b[2] && my >= b[1] && my < b[3];
    let mut hits = vec![];
    let edit = matches!(f.mode, Mode::Edit(_));
    let title = match &f.mode {
        Mode::Edit(Some(_)) => "등록한 호텔 수정",
        Mode::Edit(None) => "가격을 볼 호텔 등록",
        Mode::Hotels(..) => "예약한 호텔을 골라 주세요",
    };
    g.text(title, &g.f_sub, l, top + 13.0, 300.0, FG, a, Align::Left);
    let note = if edit { "호텔명·날짜·인원을 가격 서비스에 보냅니다" } else { "이름이 겹칠 때만 한 번 고릅니다 · 지점·도시 확인" };
    g.text(note, &g.f_tiny, l + 300.0, top + 19.0, r - l - 340.0, LIME, a * 0.8, Align::Right);
    let xb = [r - 26.0, top + 14.0, r, top + 38.0];
    g.ellipse(r - 13.0, top + 26.0, 12.0, 12.0, FG, a * if over(xb) { 0.18 } else { 0.07 });
    ribbon(g, &[(r - 17.0, top + 22.0), (r - 9.0, top + 30.0)], |_| 1.5, FG, a * 0.8);
    ribbon(g, &[(r - 9.0, top + 22.0), (r - 17.0, top + 30.0)], |_| 1.5, FG, a * 0.8);
    hits.push((xb, Hit::HfClose));
    let blink = f.focused && (f.caret.elapsed().as_millis() / 530) % 2 == 0;
    match &f.mode {
        Mode::Edit(_) => {
            let cw = (r - l - 16.0) / 2.0;
            for i in 0..DOMESTIC {
                let x = l + (i % 2) as f32 * (cw + 16.0);
                let y = top + 48.0 + (i / 2) as f32 * 48.0;
                let on = f.focus == i;
                g.text(LABELS[i], &g.f_tiny, x + 2.0, y, cw, LIME, a * if on { 1.0 } else { 0.75 }, Align::Left);
                let b = [x, y + 16.0, x + cw, y + 44.0];
                g.rrect(b[0], b[1], cw, 28.0, 9.0, FG, a * if on && f.focused { 0.13 } else if over(b) { 0.09 } else { 0.05 });
                if on && f.focused {
                    g.rrect(b[0], b[3] - 2.0, cw, 2.0, 1.0, LIME, a * 0.8); // 고른 칸 밑줄
                }
                // 칸보다 길면 끝(적는 자리)이 보이게 앞을 줄인다
                let room = cw - 22.0;
                let mut s = if on { format!("{}{}", f.vals[i], f.comp) } else { f.vals[i].clone() };
                if g.measure(&s, &g.f_body) > room {
                    while s.chars().count() > 1 && g.measure(&format!("…{s}"), &g.f_body) > room {
                        s.remove(0);
                    }
                    s = format!("…{s}");
                }
                g.text(&s, &g.f_body, x + 10.0, y + 21.0, room, FG, a, Align::Left);
                if on && blink {
                    let cxp = x + 10.0 + if s.is_empty() { 0.0 } else { g.measure(&s, &g.f_body) + 1.0 };
                    g.rrect(cxp.min(b[2] - 8.0), y + 22.0, 1.6, 16.0, 0.8, LIME, a);
                }
                hits.push((b, Hit::HfField(i)));
            }
            let by = top + HF_H - 40.0;
            let db = [l, by, l + 132.0, by + 28.0];
            let on = f.focus == DOMESTIC && f.focused;
            g.rrect(db[0], db[1], 132.0, 28.0, 14.0, LIME, a * if f.domestic { 0.26 } else if over(db) || on { 0.14 } else { 0.07 });
            if on {
                g.rrect(db[0] + 14.0, db[3] - 2.0, 104.0, 2.0, 1.0, LIME, a * 0.8);
            }
            g.text(if f.domestic { "✓ 국내 숙소" } else { "국내 숙소 아님" }, &g.f_bar, db[0], by + 6.0, 132.0, LIME, a, Align::Center);
            hits.push((db, Hit::HfField(DOMESTIC)));
        }
        Mode::Hotels(_, cs) => {
            let first = f.focus.saturating_sub(6);
            for (k, c) in cs.iter().enumerate().skip(first).take(7) {
                let y = top + 50.0 + (k - first) as f32 * 32.0;
                let b = [l, y, r, y + 28.0];
                g.rrect(l, y, r - l, 28.0, 9.0, LIME, a * if k == f.focus { 0.22 } else if over(b) { 0.1 } else { 0.04 });
                g.text(&format!("[{}] {} · {}", c.provider, c.name, c.detail), &g.f_body, l + 10.0, y + 4.0, r - l - 20.0, FG, a, Align::Left);
                hits.push((b, Hit::HfField(k)));
            }
        }
    }
    // 아래 줄: 안내(안 되면 까닭을 주황으로) · 저장
    let by = top + HF_H - 40.0;
    let sb = [r - 170.0, by, r, by + 28.0];
    g.rrect(sb[0], by, 170.0, 28.0, 14.0, LIME, a * if over(sb) { 0.34 } else { 0.22 });
    g.text(if edit { "저장하고 감시 시작" } else { "선택한 호텔 연결" }, &g.f_bar, sb[0], by + 6.0, 170.0, LIME, a, Align::Center);
    hits.push((sb, Hit::HfSave));
    let ml = if edit { l + 144.0 } else { l };
    let (msg, col, ma) = if !f.error.is_empty() {
        (f.error.as_str(), WARN, 1.0)
    } else if !edit {
        ("↑↓ 고르기 · Enter 연결 · Esc 닫기", LIME, 0.8)
    } else if f.focused {
        ("Tab·↑↓ 칸 이동 · Enter 저장 · Esc 닫기", LIME, 0.8)
    } else {
        ("칸을 눌러 적어 주세요", LIME, 0.8)
    };
    g.text(msg, &g.f_tiny, ml, by + 8.0, sb[0] - ml - 10.0, col, a * ma, Align::Left);
    hits
}
