//! 기존 노치를 건드리지 않고 숨긴 별도 창에서 숙소 화면만 그리는 시험.
#[test]
#[ignore]
fn hotel_panel_snapshot() {
    use super::*;
    use serde_json::json;
    unsafe {
        let dir = PathBuf::from(
            std::env::var("NOTCH_CAT_HOTEL_PREVIEW_DIR").expect("미리보기 저장 폴더 필요"),
        );
        std::fs::create_dir_all(&dir).unwrap();
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let inst = GetModuleHandleW(None).unwrap();
        let class = w!("NotchCatHotelSnapshotOnly");
        unsafe extern "system" fn preview_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
            DefWindowProcW(h, m, w, l)
        }
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(preview_proc),
            hInstance: inst.into(),
            lpszClassName: class,
            ..Default::default()
        });
        let win = CreateWindowExW(
            WS_EX_NOREDIRECTIONBITMAP,
            class,
            w!("숙소 그리기 시험"),
            WS_POPUP,
            -30000,
            -30000,
            1560,
            800,
            None,
            None,
            inst,
            None,
        )
        .unwrap();
        let gfx = Gfx::new(win, 1560, 800, 96.0).unwrap();
        let mut state = hotel::State {
            bookings: vec![],
            reports: HashMap::new(),
            error: String::new(),
            version: 0,
            paused: false,
            hist: HashMap::new(),
            coupons: vec![],
        };
        let sample: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/myrealtrip.json")).unwrap();
        for (id, name) in [
            (1, "예시 · 서울 호텔"),
            (2, "예시 · 가격 변화 확인"),
            (3, "예시 · 호텔 연결 대기"),
            (4, "예시 · 감시 멈춤"),
        ] {
            let mut b=hotel::Booking::parse(&json!({"id":id,"name":name,"arrival":"2027-01-20","departure":"2027-01-22","adults":2,"ages":[],"rooms":1,"paid":900000,"currency":"KRW","conditions":"디럭스 트윈 · 조식 불포함 · 무료 취소","min_drop":1000,"stop":"2027-01-17 18:00","domestic":true,"enabled":id!=4,"mrt_id":2680934})).unwrap();
            let mut report = hotel::Report::default();
            if id < 3 {
                report.offers = hotel::parse_mrt(&sample, &b);
                let trv: serde_json::Value =
                    serde_json::from_str(include_str!("../tests/fixtures/trivago.json")).unwrap();
                b.trivago_id = "100-155465".into();
                report.offers.extend(hotel::parse_trivago(&trv, &b).1);
                // 세전 화면가 예시(공유판 pre)
                for o in report.offers.iter_mut().filter(|o| o.provider == "마이리얼트립") {
                    o.pre_tax = o.total * 91 / 100;
                }
                if id == 2 {
                    report.previous = Some(850000);
                }

                if id == 1 {
                    let o = &report.offers[0];
                    b.bound = Some(hotel::Binding {
                        key: o.key.clone(),
                        signature: o.signature.clone(),
                    });
                } else {
                    for o in &mut report.offers {
                        o.comparable = false;
                    }
                }
            }
            if id == 3 {
                b.mrt_id = 0;
            }
            state.reports.insert(id, report);
            state.hist.insert(id, [781426u64, 769000, 775500, 720154].iter().map(|n| serde_json::json!({"low": n, "fx": 1326.8})).collect());
            state.bookings.push(b);
        }
        // 쿠폰 예시: 예시 1번 호텔의 둘째로 싼 업체에 7% 쿠폰
        let second = hotel::prices(&state.reports[&1], "KRW")[1].provider.clone();
        state.coupons = vec![hotel::Coupon { provider: second, name: "예시 쿠폰".into(), rate: 0.07, cap: 0, off: 0, min: 0, until: "2099-12-31".into(), url: "https://example.com/".into() }];
        gfx.begin();
        gfx.rrect(350.0, 0.0, 860.0, 420.0, 24.0, BG, 1.0);
        let (hits, _) = draw_hotel_panel(
            &gfx,
            &state,
            860.0,
            420.0,
            420.0,
            1.0,
            (-1.0, -1.0),
            0,
            None,
        );
        assert_eq!(hits.len(), 6);
        gfx.text(
            "시험용 예시 화면 · 실제 예약이 아닙니다",
            &gfx.f_tiny,
            350.0,
            445.0,
            860.0,
            LIME,
            1.0,
            Align::Center,
        );
        gfx.capture_test_frame(&dir.join("hotel.raw")).unwrap();
        gfx.begin();
        gfx.rrect(350.0, 0.0, 860.0, 420.0, 24.0, BG, 1.0);
        let (details, _) = draw_hotel_panel(
            &gfx,
            &state,
            860.0,
            420.0,
            420.0,
            1.0,
            (-1.0, -1.0),
            0,
            Some(1),
        );
        assert_eq!(details.len(), 8); // 쿠폰 출처 1
        gfx.text(
            "시험용 예시 화면 · 실제 예약이 아닙니다",
            &gfx.f_tiny,
            350.0,
            445.0,
            860.0,
            LIME,
            1.0,
            Align::Center,
        );
        gfx.capture_test_frame(&dir.join("providers.raw")).unwrap();

        // 등록 칸(물방울): 숙소 판 아래로 나온 모습
        let mut form = hotel_ui::Form::new(hotel_ui::Mode::Edit(None));
        form.vals[0] = "예시 · 서울 호텔".into();
        form.vals[1] = "https://example.com/booking/very/long/link/that/needs/to/scroll/to/the/end".into();
        form.focus = 1;
        form.focused = true;
        form.error = "시험용 예시 · 실제 예약이 아닙니다".into();
        gfx.begin();
        gfx.rrect(350.0, 0.0, 860.0, 420.0, 24.0, BG, 1.0);
        let fh = draw_hotel_form(&gfx, &form, 420.0, 1.0, (-1.0, -1.0));
        assert_eq!(fh.len(), 13); // 닫기 + 글자 칸 10 + 국내 + 저장
        gfx.capture_test_frame(&dir.join("form.raw")).unwrap();
        // 호텔 고르기
        let c = |p: &str, n: &str, d: &str| hotel::Candidate { provider: p.into(), id: "1".into(), name: n.into(), detail: d.into() };
        let mut pick = hotel_ui::Form::new(hotel_ui::Mode::Hotels(1, vec![c("trivago", "예시 호텔 서울", "서울 중구"), c("마이리얼트립", "예시 호텔 부산", "부산 해운대구")]));
        pick.focus = 1;
        gfx.begin();
        gfx.rrect(350.0, 0.0, 860.0, 420.0, 24.0, BG, 1.0);
        assert_eq!(draw_hotel_form(&gfx, &pick, 420.0, 1.0, (-1.0, -1.0)).len(), 4);
        gfx.capture_test_frame(&dir.join("pick.raw")).unwrap();

        state.coupons.clear();
        let b = &mut state.bookings[0];
        b.trivago_id.clear();
        let report = state.reports.get_mut(&b.id).unwrap();
        report.offers.retain(|o| o.provider == "마이리얼트립");
        report.candidates.push(hotel::Candidate {
            provider: "trivago".into(),
            id: "100-155465".into(),
            name: "예시 호텔".into(),
            detail: "서울".into(),
        });
        gfx.begin();
        gfx.rrect(350.0, 0.0, 860.0, 420.0, 24.0, BG, 1.0);
        let (partial, _) = draw_hotel_panel(
            &gfx,
            &state,
            860.0,
            420.0,
            420.0,
            1.0,
            (-1.0, -1.0),
            0,
            Some(1),
        );
        assert_eq!(partial.len(), 5);
        assert!(partial
            .iter()
            .any(|(_, hit)| matches!(hit, Hit::HotelResolve(1))));
        assert!(partial
            .iter()
            .any(|(_, hit)| matches!(hit, Hit::HotelOffer(1, 0))));
        gfx.text(
            "시험용 예시 화면 · 실제 예약이 아닙니다",
            &gfx.f_tiny,
            350.0,
            445.0,
            860.0,
            LIME,
            1.0,
            Align::Center,
        );
        gfx.capture_test_frame(&dir.join("partial.raw")).unwrap();

        assert!(dir.join("hotel.raw").metadata().unwrap().len() > 12);
        let raw = std::fs::read(dir.join("hotel.raw")).unwrap();
        assert!(
            raw[12..]
                .chunks_exact(4)
                .filter(|p| p[1] > 100 && p[1] > p[2].saturating_add(20))
                .count()
                > 200
        );
        drop(gfx);
        let _ = DestroyWindow(win);
    }
}
