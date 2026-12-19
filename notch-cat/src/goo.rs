//! 끈적한 물방울 모양(2026-12-19, 'Lull' 릴스 참고): 몸통에서 작은 방울이 볼록 솟아 → 목이 늘어나다 톡 끊기며
//! 떨어져 나가고 → 둥근 판으로 부풀어 출렁 멈춘다. 닫을 때는 거꾸로 작아져 몸통에 다시 붙어 빨려 들어간다.
//! 몸통과 방울을 거리장(SDF)의 부드러운 합(smin)으로 이어 목이 액체처럼 생기고 끊긴다.
//! 윤곽은 격자에서 0 선을 따라(marching squares) 다각형으로 뽑아 그린다.

#[derive(Clone, Copy, Debug)]
pub struct Blob {
    pub cx: f32,
    pub cy: f32,
    pub hw: f32,
    pub hh: f32,
    pub r: f32,
    pub k: f32,   // 몸통과 이어 붙이는 세기(0 = 떨어짐)
    pub wob: f32, // 가장자리 일렁임 크기(px)
    pub ph: f32,  // 일렁임 위상
}

impl Blob {
    pub fn rect(&self) -> [f32; 4] {
        [self.cx - self.hw, self.cy - self.hh, self.hw * 2.0, self.hh * 2.0]
    }
    /// 이어진 목도, 일렁임도 없다 = 그냥 둥근 사각형으로 그려도 된다
    pub fn plain(&self) -> bool {
        self.k <= 0.01 && self.wob <= 0.05
    }
}

fn smooth(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

pub fn sd_rrect(px: f32, py: f32, cx: f32, cy: f32, hw: f32, hh: f32, r: f32) -> f32 {
    let r = r.min(hw).min(hh).max(0.0);
    let qx = (px - cx).abs() - hw + r;
    let qy = (py - cy).abs() - hh + r;
    let (ox, oy) = (qx.max(0.0), qy.max(0.0));
    (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
}

pub fn sd_box(px: f32, py: f32, x0: f32, y0: f32, x1: f32, y1: f32) -> f32 {
    let (cx, cy) = ((x0 + x1) / 2.0, (y0 + y1) / 2.0);
    sd_rrect(px, py, cx, cy, (x1 - x0).abs() / 2.0, (y1 - y0).abs() / 2.0, 0.0)
}

pub fn smin(a: f32, b: f32, k: f32) -> f32 {
    if k <= 0.0 {
        return a.min(b);
    }
    let h = (k - (a - b).abs()).max(0.0) / k;
    a.min(b) - h * h * k * 0.25
}

/// 몸통 변에서 나오는 방울의 지금 모양. 좌표는 '변에서 바깥으로'(along)·'변을 따라'(across).
/// s: 나온 정도(0…1, 스프링이라 1 을 조금 넘었다 돌아온다) · c0: 붙는 자리 · cf: 다 나온 판의 가운데(across)
/// len·wid: 다 나온 판의 along·across 길이 · gap: 몸통과 판 사이 · rf: 다 나온 판의 모서리
/// 돌려주는 값: (along 가운데, across 가운데, along 반길이, across 반길이, 모서리, k, 일렁임)
pub fn local(s: f32, c0: f32, cf: f32, len: f32, wid: f32, gap: f32, rf: f32) -> (f32, f32, f32, f32, f32, f32, f32) {
    // 스프링은 처음이 가장 빠르다 → 제곱으로 펴서 진행의 앞 70% 를 액체 구간(솟음·줄기·끊김)에 쓴다
    let s = s.max(0.0) * s.max(0.0);
    let rb = 18.0_f32.min(len / 2.0).min(wid / 2.0); // 처음 솟는 방울 반지름
    let p1 = smooth(0.0, 0.45, s); // 방울이 솟아 몸통에서 멀어진다
    let pl = smooth(0.45, 1.0, s); // 목이 끊긴 뒤에 판으로 부푼다(바깥으로)
    let pw = smooth(0.42, 0.92, s); // 판으로 부푼다(옆으로 — 조금 먼저)
    let pc = smooth(0.4, 1.0, s);
    let rbs = rb * (0.4 + 0.6 * p1);
    let jelly = (s - 1.0).max(0.0); // 넘쳤을 때: 옆으로 퍼지고 납작해진다
    let along = lerp(2.0 * rbs, len, pl) * (1.0 - 0.3 * jelly);
    let across = lerp(2.0 * rbs, wid, pw) * (1.0 + 0.25 * jelly);
    let near = lerp(-1.6 * rb, gap, p1);
    let ca = near + along / 2.0;
    let cc = lerp(c0, cf, pc);
    let r = lerp(rbs, rf, pc).min(along / 2.0).min(across / 2.0);
    // 목: 솟는 동안 굵게 이어졌다가, 늘어나며 가늘어지다 톡 끊긴다(k/4 가 gap/2 보다 작아지는 s≈0.46)
    let k = 48.0 * (1.0 - smooth(0.38, 0.62, s));
    let wob = 2.0 * (std::f32::consts::PI * (s / 0.6).min(1.0)).sin(); // 작은 방울일 때만 일렁인다(넓은 판이 울퉁불퉁하면 싸 보인다)
    (ca, cc, along / 2.0, across / 2.0, r, k, wob)
}

/// 방울 안 글자가 떠오르는 정도: 판이 거의 다 부푼 뒤(목이 끊기고 카드가 된 다음)에야 나타난다.
pub fn reveal(s: f32) -> f32 {
    ((s.max(0.0) * s.max(0.0) - 0.78) / 0.2).clamp(0.0, 1.0) // local 과 같은 제곱 펴기
}

/// 거리장: 몸통(db)과 방울을 끈적하게 합치되, 몸통 안쪽은 비운다(몸통 위 글자를 덮지 않게).
pub fn field(b: &Blob, x: f32, y: f32, db: f32) -> f32 {
    let mut dd = sd_rrect(x, y, b.cx, b.cy, b.hw, b.hh, b.r);
    if b.wob > 0.0 {
        let ang = (y - b.cy).atan2(x - b.cx);
        dd += b.wob * ((3.0 * ang + b.ph).sin() * 0.7 + (5.0 * ang - b.ph * 1.3).sin() * 0.3);
    }
    smin(db, dd, b.k).max(-(db + 1.0))
}

/// 격자 [x0,x1]×[y0,y1] 에서 f < 0 인 곳의 윤곽(닫힌 다각형들). 가장자리는 f > 0 이어야 닫힌다.
pub fn contour(f: &dyn Fn(f32, f32) -> f32, x0: f32, y0: f32, x1: f32, y1: f32, step: f32) -> Vec<Vec<(f32, f32)>> {
    let nx = (((x1 - x0) / step).ceil() as usize + 1).max(2);
    let ny = (((y1 - y0) / step).ceil() as usize + 1).max(2);
    let mut v = vec![0.0f32; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            v[j * nx + i] = f(x0 + i as f32 * step, y0 + j as f32 * step);
        }
    }
    let at = |i: usize, j: usize| v[j * nx + i];
    // 변 번호: 가로 변 (i,j)-(i+1,j) = 2*(j*nx+i), 세로 변 (i,j)-(i,j+1) = 2*(j*nx+i)+1
    let hid = |i: usize, j: usize| 2 * (j * nx + i);
    let vid = |i: usize, j: usize| 2 * (j * nx + i) + 1;
    let pt = |e: usize| -> (f32, f32) {
        let c = e / 2;
        let (i, j) = (c % nx, c / nx);
        let (i2, j2) = if e % 2 == 0 { (i + 1, j) } else { (i, j + 1) };
        let (a, b) = (at(i, j), at(i2, j2));
        let t = if (a - b).abs() < 1e-9 { 0.5 } else { (a / (a - b)).clamp(0.0, 1.0) };
        (x0 + (i as f32 + (i2 as f32 - i as f32) * t) * step, y0 + (j as f32 + (j2 as f32 - j as f32) * t) * step)
    };
    let mut segs: Vec<(usize, usize)> = Vec::new();
    for j in 0..ny - 1 {
        for i in 0..nx - 1 {
            let (a, b, c, d) = (at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
            let m = (a < 0.0) as u8 | ((b < 0.0) as u8) << 1 | ((c < 0.0) as u8) << 2 | ((d < 0.0) as u8) << 3;
            let (t, r, bo, l) = (hid(i, j), vid(i + 1, j), hid(i, j + 1), vid(i, j));
            let center = (a + b + c + d) / 4.0 < 0.0;
            match m {
                0 | 15 => {}
                1 | 14 => segs.push((l, t)),
                2 | 13 => segs.push((t, r)),
                3 | 12 => segs.push((l, r)),
                4 | 11 => segs.push((r, bo)),
                6 | 9 => segs.push((t, bo)),
                7 | 8 => segs.push((l, bo)),
                5 => {
                    if center { segs.push((l, bo)); segs.push((t, r)); } else { segs.push((l, t)); segs.push((r, bo)); }
                }
                10 => {
                    if center { segs.push((l, t)); segs.push((r, bo)); } else { segs.push((t, r)); segs.push((l, bo)); }
                }
                _ => {}
            }
        }
    }
    let mut by: std::collections::HashMap<usize, Vec<usize>> = std::collections::HashMap::new();
    for (k, s) in segs.iter().enumerate() {
        by.entry(s.0).or_default().push(k);
        by.entry(s.1).or_default().push(k);
    }
    let mut used = vec![false; segs.len()];
    let mut loops = Vec::new();
    for k0 in 0..segs.len() {
        if used[k0] {
            continue;
        }
        used[k0] = true;
        let start = segs[k0].0;
        let mut cur = segs[k0].1;
        let mut lp = vec![pt(start), pt(cur)];
        while cur != start {
            let Some(&n) = by.get(&cur).and_then(|l| l.iter().find(|&&q| !used[q])) else { break };
            used[n] = true;
            cur = if segs[n].0 == cur { segs[n].1 } else { segs[n].0 };
            if cur != start {
                lp.push(pt(cur));
            }
        }
        if lp.len() >= 3 {
            loops.push(lp);
        }
    }
    loops
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(p: &[(f32, f32)]) -> f32 {
        let mut a = 0.0;
        for i in 0..p.len() {
            let (x0, y0) = p[i];
            let (x1, y1) = p[(i + 1) % p.len()];
            a += x0 * y1 - x1 * y0;
        }
        (a / 2.0).abs()
    }

    #[test]
    fn circle_contour_area() {
        let l = contour(&|x, y| (x * x + y * y).sqrt() - 20.0, -30.0, -30.0, 30.0, 30.0, 2.0);
        assert_eq!(l.len(), 1);
        let a = area(&l[0]);
        assert!((a - std::f32::consts::PI * 400.0).abs() < 25.0, "{a}");
    }

    #[test]
    fn two_far_circles_two_loops() {
        let f = |x: f32, y: f32| ((x + 30.0).hypot(y) - 10.0).min((x - 30.0).hypot(y) - 10.0);
        assert_eq!(contour(&f, -50.0, -20.0, 50.0, 20.0, 2.0).len(), 2);
    }

    // 몸통 변(along 0)과 방울 사이 한가운데가 이어졌나
    fn joined(s: f32) -> bool {
        let (ca, cc, ha, hc, r, k, _) = local(s, 0.0, 0.0, 112.0, 560.0, 18.0, 22.0);
        let near = ca - ha;
        if near <= 0.0 {
            return true;
        }
        let b = Blob { cx: cc, cy: ca, hw: hc, hh: ha, r, k, wob: 0.0, ph: 0.0 };
        let y = near / 2.0;
        field(&b, 0.0, y, y) < 0.0 // 몸통 = along<0 → 거리 y
    }

    #[test]
    fn neck_buds_then_snaps() {
        assert!(joined(0.3), "솟는 동안 이어져 있어야");
        assert!(joined(0.67), "목이 늘어난 채 이어져 있어야");
        assert!(!joined(0.85), "부풀면 끊겨야");
        assert!(!joined(1.0));
    }

    #[test]
    fn settles_on_final_rect() {
        let (ca, cc, ha, hc, r, k, w) = local(1.0, 0.0, 5.0, 112.0, 560.0, 18.0, 22.0);
        assert!((ca - ha - 18.0).abs() < 0.01 && (ha - 56.0).abs() < 0.01 && (hc - 280.0).abs() < 0.01);
        assert!((cc - 5.0).abs() < 0.01 && (r - 22.0).abs() < 0.01 && k == 0.0 && w.abs() < 1e-4);
    }
}

/// 움직임 낱장 뽑기(눈으로 확인용): NOTCH_CAT_GOOSHOT=<폴더> cargo test --release goo_frames -- --ignored
#[cfg(test)]
mod frames {
    use super::*;

    #[test]
    #[ignore]
    fn goo_frames() {
        let Ok(dir) = std::env::var("NOTCH_CAT_GOOSHOT") else { return };
        let (w, h) = (400usize, 260usize);
        let (cx, base) = (200.0f32, 60.0f32);
        for (n, s) in [0.1f32, 0.25, 0.35, 0.42, 0.45, 0.47, 0.5, 0.6, 0.75, 0.9, 1.12, 1.0].iter().enumerate() {
            let (ca, cc, ha, hc, r, k, wob) = local(*s, cx, cx, 112.0, 300.0, 18.0, 22.0);
            let b = Blob { cx: cc, cy: base + ca, hw: hc, hh: ha, r, k, wob, ph: s * 7.0 };
            let mut px = vec![0u8; w * h];
            for y in 0..h {
                for x in 0..w {
                    let (fx, fy) = (x as f32, y as f32);
                    let db = sd_box(fx, fy, 60.0, -60.0, 340.0, base);
                    let v = if db < 0.0 { -db.min(0.0).max(-1.0) } else { (0.5 - field(&b, fx, fy, db)).clamp(0.0, 1.0) };
                    px[y * w + x] = (255.0 - v * 235.0) as u8;
                }
            }
            let mut out = format!("P5\n{w} {h}\n255\n").into_bytes();
            out.extend(px);
            std::fs::write(format!("{dir}/f{n:02}.pgm"), out).unwrap();
        }
    }
}

/// 소개 영상용 연속 장면(실제 스프링 속도, 60장/초): NOTCH_CAT_GOOSEQ=<폴더> cargo test --release goo_seq -- --ignored
#[cfg(test)]
mod seq {
    use super::*;
    use crate::spring::Spring;

    #[test]
    #[ignore]
    fn goo_seq() {
        let Ok(dir) = std::env::var("NOTCH_CAT_GOOSEQ") else { return };
        let (w, h) = (720usize, 406usize);
        let (cx, base) = (360.0f32, 70.0f32);
        let mut sp = Spring::new(0.0, 80.0, 0.6);
        let (mut jx, mut jy) = (Spring::new(100.0, 260.0, 0.35), Spring::new(100.0, 260.0, 0.35));
        let mut kicked = false;
        for n in 0..240 {
            let tsec = n as f32 / 60.0;
            if (0.3..2.4).contains(&tsec) { sp.target = 1.0; sp.tune(80.0, 0.6) } else if tsec >= 2.4 { sp.target = 0.0; sp.tune(420.0, 0.9) }
            if sp.target == 1.0 && !kicked && sp.pos > 0.85 { kicked = true; jx.vel += 170.0; jy.vel -= 130.0; }
            sp.step(1.0 / 60.0); jx.step(1.0 / 60.0); jy.step(1.0 / 60.0);
            let s = sp.pos.max(0.0);
            let (ca, cc, ha, hc, r, k, wob) = local(s, cx, cx, 120.0, 420.0, 18.0, 22.0);
            let near = ca - ha;
            let (ha, hc) = (ha * jy.pos / 100.0, hc * jx.pos / 100.0);
            let b = Blob { cx: cc, cy: base + near + ha, hw: hc, hh: ha, r: r.min(ha).min(hc), k, wob, ph: s * 7.0 };
            let mut px = vec![0u8; w * h * 3];
            for y in 0..h {
                for x in 0..w {
                    let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                    let db = sd_rrect(fx, fy, cx, base - 60.0, 170.0, 60.0, 26.0);
                    let d = if s < 0.005 { db } else { smin(db, sd_rrect(fx, fy, b.cx, b.cy, b.hw, b.hh, b.r) + if b.wob > 0.0 { let a = (fy - b.cy).atan2(fx - b.cx); b.wob * ((3.0 * a + b.ph).sin() * 0.7 + (5.0 * a - b.ph * 1.3).sin() * 0.3) } else { 0.0 }, b.k) };
                    let a = (0.5 - d).clamp(0.0, 1.0);
                    let bg = [236.0, 233.0, 228.0];
                    let fg = [14.0, 14.0, 16.0];
                    for c in 0..3 {
                        px[(y * w + x) * 3 + c] = (bg[c] * (1.0 - a) + fg[c] * a) as u8;
                    }
                }
            }
            let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
            out.extend(px);
            std::fs::write(format!("{dir}/s{n:03}.ppm"), out).unwrap();
        }
    }
}
