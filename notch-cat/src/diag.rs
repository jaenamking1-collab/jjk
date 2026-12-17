//! 상태 보고(2026-12-16). 왜: 클라우드 창은 PC 안을 못 봐서, 노치가 이상하면 매번 사용자에게 PowerShell 을 부탁했다
//! (사용자: "왜 매번 나에게 해달라 하지?"). 켜고 2분 뒤·10분마다 판 지문·달력 상태·최근 기록 줄(gcal·update·hotel 만)을
//! Cloudflare notch-hotel 의 /diag 에 올린다. 읽기는 비밀값이 있어야 된다. 일정 제목·가사·클립보드는 보내지 않는다
//! (보내는 기록 줄에는 제목이 없다: gcal 은 개수·날짜·오류 코드만 적는다).
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const KEYS: [&str; 6] = ["gcal", "update", "hotel", "restart", "panic", "full"];

pub fn lines(log: &str) -> Vec<String> {
    let mut v: Vec<String> = log.lines().rev().filter(|l| KEYS.iter().any(|k| l.contains(k))).take(40).map(|l| l.chars().take(300).collect()).collect();
    v.reverse();
    v
}

pub fn spawn(cal: Arc<Mutex<crate::gcal::Cal>>) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(120));
        let ver = std::env::current_exe().ok().and_then(|p| std::fs::read(p).ok()).map(|d| crate::update::sha256(&d)[..8].to_string()).unwrap_or_default();
        let pc = std::env::var("COMPUTERNAME").unwrap_or_default();
        let base = std::env::var("NOTCH_CAT_HOTEL_RELAY").unwrap_or_else(|_| "https://notch-hotel.distributionjn.workers.dev".into());
        loop {
            let c = cal.lock().map(|c| json!({"ready": c.ready, "accounts": c.accounts, "cals": c.cals.len(), "events": c.events.len(), "note": c.note, "stamp": c.stamp})).unwrap_or_default();
            let body = json!({"pc": pc, "ver": ver, "cal": c, "lines": lines(&std::fs::read_to_string(crate::data_dir().join("log.txt")).unwrap_or_default())});
            post(&format!("{base}/diag"), &body.to_string());
            std::thread::sleep(Duration::from_secs(600));
        }
    });
}

fn post(url: &str, body: &str) {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    let Ok(mut ch) = std::process::Command::new("curl.exe")
        .args(["-s", "-m", "20", "-A", "notch-cat", "-o", "NUL", "-X", "POST", "-H", "Content-Type: application/json", "--data-binary", "@-", url])
        .creation_flags(0x0800_0000)
        .stdin(std::process::Stdio::piped())
        .spawn()
    else { return };
    if let Some(mut i) = ch.stdin.take() {
        let _ = i.write_all(body.as_bytes());
    }
    let _ = ch.wait();
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_only_status_lines() {
        let l = super::lines("12-16 10:00:00 gcal: 계정 2\n12-16 10:00:01 가사 받음 어떤노래\n12-16 10:00:02 update: 같음\n");
        assert_eq!(l, vec!["12-16 10:00:00 gcal: 계정 2", "12-16 10:00:02 update: 같음"]);
    }
}
