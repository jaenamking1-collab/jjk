package kr.jjk.examradar;

import android.Manifest;
import android.animation.ArgbEvaluator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.location.LocationManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.SparseArray;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 시험감독 레이더 (베타)
 * 1) 기준 잡기: 빈 교실에서 1분 동안 보이는 와이파이·블루투스 신호를 '원래 있던 것'으로 저장
 * 2) 감시: 기준에 없던 신호가 가까이 나타나면 화면이 깜빡이고 진동
 * 3) 찾기: 항목을 누르면 대략 거리와 가까워짐/멀어짐을 실시간으로 표시
 */
public class MainActivity extends Activity {

    // 색: 디자인.md '대비 강한 조합' + 경고는 쨍한 오렌지
    static final int NAVY = 0xFF111827, NAVY2 = 0xFF1F2A44, WHITE = 0xFFF3F4F6, LIME = 0xFFA3E635,
            ORANGE = 0xFFFF4C02, SKY = 0xFF60A5FA, DIM = 0xFF8FA3C7;

    static final int MODE_IDLE = 0, MODE_BASELINE = 1, MODE_WATCH = 2;
    static final int BASELINE_SECONDS = 60;
    static final long GONE_MS = 45_000;      // 이만큼 안 보이면 사라진 것으로
    static final int REQ_PERM = 7;

    static class Dev {
        String key, name, kind;   // kind: 기기 종류 설명
        boolean wifi, phoneLike, named, direct;
        String svc = "";          // 블루투스 서비스 번호들(기록장 기기 정보·지문용)
        boolean laptop;           // 와이파이: 윈도우 노트북 핫스팟 이름
        double gapEma;            // 블루투스: 평소 신호 간격(ms) — 띄엄띄엄 내는 기기는 더 오래 기다렸다 흐리게
        boolean routerVar;        // 와이파이: 공유기가 함께 내는 보조 신호(임의 주소지만 공유기 주소와 2~3번째 바이트가 같음)
        boolean appliance;        // 와이파이: 가전 연결용 신호([LG_KimchiRefrigerator]0696, Samsung Fridge_… 등)
        boolean school;           // 스쿨넷(학교 공유기) — 이름이 규칙에 맞거나, 같은 공유기의 다른 주소
        boolean gone;             // 와이파이: 최근 검색에 두 번 연속 안 나옴(꺼짐)
        int miss;
        int lastLoc;              // 마지막으로 잡혔을 때 감독관이 서 있던 곳(순회)
        String typeShort, typeLong; // 블루투스 기기 종류 짐작(휴대폰·이어폰·시계·TV 등)
        int rank = 1;             // (확인 우선순위) 3 휴대폰 가능성 · 2 개인 기기 · 1 모름 · 0 TV·비콘·PC 등
        int cert = 0;             // (판별 확실도) 3 이름·기기 표시 · 2 신호 유형·서비스 번호 · 1 제조사만
        int manu = -1;            // 블루투스 제조사 번호
        int rssi;
        int txPower = 127;        // 블루투스가 알려 주는 송신 세기(127 = 모름)
        double ema = Double.NaN;
        long firstSeen, lastSeen;
        int hits;
        final ArrayList<double[]> hist = new ArrayList<>(); // [시각, ema]
        final ArrayList<long[]> raw = new ArrayList<>();    // [시각, 원본 세기] 최근 5초
        final ArrayList<Long> seenSecs = new ArrayList<>(); // 실제로 잡힌 초(최근 60초)
        final HashMap<Integer, Double> roomPeak = new HashMap<>(); // 순회: 교실별 가장 센 세기
        final HashMap<Integer, Double> roomMed = new HashMap<>();  // 순회: 멈춰서 잰 교실별 중앙값
        final HashMap<Integer, Integer> roomCnt = new HashMap<>(); // 그 곳을 몇 번 쟀나
        final HashSet<Integer> roomShort = new HashSet<>();        // 표본 부족으로 판정 보류한 곳
    }

    final Map<String, Dev> devs = new HashMap<>();
    final Set<String> baseline = new HashSet<>();
    final Set<String> acked = new HashSet<>();   // 경고 확인을 누른 새 기기
    int mode = MODE_IDLE;
    long baselineEnd, baselineStart;
    boolean wide = false, sound = false;
    String findKey = null;
    boolean patrol = false;   // 복도 순회 모드
    int room = 1;             // 순회: 지금 서 있는 반 번호
    int grade = 1;            // 순회: 학년 (위치 코드 = 학년×100 + 반)

    int loc() { return grade * 100 + room; }

    // 학년·반이 아닌 곳(교무실·과학실 등): 학년 자리에 9, 위치 코드 = 900 + 순번
    static final ArrayList<String> places = new ArrayList<>();

    static String roomName(int code) {
        if (code >= 900) { int i = code - 901; return i >= 0 && i < places.size() ? places.get(i) : "장소 " + (i + 1); }
        return code >= 100 ? (code / 100) + "학년 " + (code % 100) + "반" : code + "반";
    }

    void loadPlaces() {
        places.clear();
        try {
            org.json.JSONArray a = new org.json.JSONArray(prefs.getString("places", "[]"));
            for (int i = 0; i < a.length(); i++) places.add(a.getString(i));
        } catch (Exception ignored) { }
    }

    void savePlaces() { prefs.edit().putString("places", new org.json.JSONArray(places).toString()).apply(); }

    int placeCode(String name) {
        name = name.trim();
        int i = places.indexOf(name);
        if (i < 0) { places.add(name); savePlaces(); i = places.size() - 1; }
        return 901 + i;
    }

    void choose(int code) {
        grade = code / 100; room = code % 100;
        prefs.edit().putInt("grade", grade).putInt("room", room).apply();
        render(System.currentTimeMillis());
    }

    /** 학년 버튼 1·2·3 + '기타 장소' */
    void addGradeButtons(LinearLayout row, Button[] arr) {
        for (int gi = 0; gi < 4; gi++) {
            final int gg = gi + 1;
            arr[gi] = btn(gi < 3 ? gg + "학년" : "기타 장소", NAVY, WHITE);
            arr[gi].setTextSize(gi < 3 ? 16 : 14);
            arr[gi].setOnClickListener(v -> { if (gg <= 3) choose(gg * 100 + 1); else pickPlace(); });
            row.addView(arr[gi], weighted(dp(46), gi == 0 ? 0 : dp(6)));
        }
    }

    /** 학년을 고르면 그 아래에 1~5반 버튼(누르면 그 반으로) */
    final Button[] classBtns = new Button[5], classBtns2 = new Button[5];
    LinearLayout classRow, classRow2;
    LinearLayout addClassButtons(Button[] arr) {
        LinearLayout row = new LinearLayout(this);
        for (int ci = 0; ci < 5; ci++) {
            final int cc = ci + 1;
            arr[ci] = btn(cc + "반", NAVY, WHITE);
            arr[ci].setTextSize(16);
            arr[ci].setOnClickListener(v -> { if (grade != 9) choose(grade * 100 + cc); });
            row.addView(arr[ci], weighted(dp(46), ci == 0 ? 0 : dp(6)));
        }
        return row;
    }
    void styleClassButtons(Button[] arr, LinearLayout row) {
        if (row == null) return;
        row.setVisibility(grade == 9 ? View.GONE : View.VISIBLE);
        for (int i = 0; i < 5; i++) {
            boolean on = room == i + 1;
            styleBtn(arr[i], on ? LIME : NAVY, on ? NAVY : WHITE);
        }
    }

    void styleGradeButtons(Button[] arr) {
        for (int i = 0; i < 4; i++) {
            boolean on = i < 3 ? grade == i + 1 : grade == 9;
            styleBtn(arr[i], on ? WHITE : NAVY, on ? NAVY : WHITE);
        }
    }

    void pickPlace() {
        String[] items = new String[places.size() + 1];
        for (int i = 0; i < places.size(); i++) items[i] = places.get(i);
        items[places.size()] = "+ 새 장소 추가 (교무실, 과학실 등)";
        new AlertDialog.Builder(this).setTitle("어느 곳인가요?")
                .setItems(items, (d, w) -> { if (w < places.size()) choose(901 + w); else askPlaceName(code -> choose(code)); })
                .show();
    }

    interface CodeCb { void on(int code); }

    /** 이름을 받아 위치 코드로: "2학년 3반"·"2-3"이면 반, 아니면 장소 */
    void askPlaceName(CodeCb cb) {
        android.widget.EditText et = new android.widget.EditText(this);
        et.setHint("예: 교무실, 2학년 3반, 2-3");
        et.setSingleLine(true);
        new AlertDialog.Builder(this).setTitle("곳 이름").setView(et)
                .setPositiveButton("확인", (d, w) -> {
                    String s = et.getText().toString().trim();
                    if (s.isEmpty()) return;
                    java.util.regex.Matcher m = java.util.regex.Pattern.compile("^([1-3])\\s*(?:학년|-)\\s*(\\d{1,2})\\s*반?$").matcher(s);
                    if (m.find()) cb.on(Integer.parseInt(m.group(1)) * 100 + Integer.parseInt(m.group(2)));
                    else cb.on(placeCode(s));
                })
                .setNegativeButton("취소", null).show();
    }

    /** 잘못된 곳에 저장된 기준을 맞는 곳으로 옮긴다(이미 있으면 합친다) */
    void moveRoom(int from, int to) {
        if (from == to) return;
        RoomBase src = rooms.remove(from);
        if (src == null) return;
        RoomBase dst = roomOf(to);
        dst.keys.addAll(src.keys);
        dst.fp.putAll(src.fp);
        dst.t = Math.max(dst.t, src.t);
        rebuildBaseline();
        saveRooms();
        toast(roomLabel(from) + " → " + roomLabel(to) + " 로 옮겼습니다.");
        render(System.currentTimeMillis());
    }
    long lastWifiScanOk = 0, lastWifiResult = 0, bleStartedAt = 0;
    boolean wifiThrottled = false;

    SharedPreferences prefs;
    WifiManager wifi;
    BluetoothLeScanner ble;
    final Handler h = new Handler(Looper.getMainLooper());
    ToneGenerator tone;
    Vibrator vib;
    ValueAnimator flash;
    long lastBeep = 0, lastVibe = 0;

    // 화면 요소
    FrameLayout root;
    LinearLayout main, findView;
    TextView status, statusSub, baseInfo, tip, findName, findDist, findTrend, findRaw;
    View findBarFill;
    LinearLayout list;
    Button btnStopW;
    Button btnBase, btnWatch, btnRange, btnSound, btnAck, btnPatrol, btnUpdate, btnClearAll;
    LinearLayout patrolBox;
    final Button[] gradeBtns = new Button[4];
    Button btnMeasure;
    TextView roomText, topText;
    final Button[] tabBtns = new Button[6];
    int tab = 0; // 0 전체 · 1 와이파이(공유기) · 2 핫스팟 · 3 휴대폰 · 4 이어폰 · 5 그 밖 블루투스
    static int kindTab(Dev d) {
        if (d.wifi) return isRandomMac(d) && !d.routerVar && !applianceQuiet(d) ? 2 : 1;
        if ("이어폰".equals(d.typeShort)) return 4;
        if ("휴대폰".equals(d.typeShort) || "애플 기기".equals(d.typeShort) || "삼성 기기".equals(d.typeShort)) return 3;
        return 5;
    }
    static boolean randomKey(String k) {
        try { return (Integer.parseInt(k.substring(2, 4), 16) & 0x02) != 0; } catch (Exception e) { return false; }
    }
    static int recTab(Rec r, String key) {
        if (r.cur != null) return kindTab(r.cur);
        if (r.wifi) return randomKey(key) ? 2 : 1;
        String k = r.kind == null ? "" : r.kind;
        if (k.contains("이어폰")) return 4;
        if (k.contains("휴대폰")) return 3;
        return 5;
    }
    boolean inTab(Dev d) { return tab == 0 || kindTab(d) == tab; }

    // ───────────────────────── 생명주기 ─────────────────────────

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(NAVY);
        getWindow().setNavigationBarColor(NAVY);
        prefs = getSharedPreferences("radar", MODE_PRIVATE);
        baseline.addAll(prefs.getStringSet("baseline", Collections.emptySet()));
        schoolMid.addAll(prefs.getStringSet("schoolMid", Collections.emptySet()));
        wide = prefs.getBoolean("wide", false);
        sound = false; // 시험 중이라 소리는 쓰지 않는다(진동·화면만, 2026-12-06 사용자)
        patrol = prefs.getBoolean("patrol", true); // 주로 복도 순회로 쓴다(사용자)
        room = prefs.getInt("room", 1);
        grade = prefs.getInt("grade", 1);
        loadLog();
        loadLedger();
        loadPlaces();
        loadRooms();
        collectUntil = prefs.getLong("collectUntil", 0); // 앱이 다시 켜져도 자동 쌓기 남은 시간 유지
        for (String z : prefs.getString("quietZones", "").split(",")) if (!z.isEmpty()) try { quietZones.add(Integer.parseInt(z)); } catch (Exception ignored) { }
        wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        try { tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 80); } catch (Exception ignored) { }
        buildUi();
        IntentFilter inf = new IntentFilter(ACTION_INSTALL);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(installRx, inf, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(installRx, inf);
        askPermissions();
        checkUpdate(false);
        Intent in0 = getIntent();
        if (in0 != null && (Intent.ACTION_VIEW.equals(in0.getAction()) || Intent.ACTION_SEND.equals(in0.getAction()))) handleIncoming(in0);
        else if (rooms.isEmpty() && !prefs.getBoolean("askedImport", false)) {
            prefs.edit().putBoolean("askedImport", true).apply();
            new AlertDialog.Builder(this)
                    .setTitle("다른 태블릿에서 쓰던 자료가 있나요?")
                    .setMessage("쓰던 태블릿의 '기준' 탭 → '다른 태블릿으로 보내기'로 받은 파일이 있으면 바로 가져올 수 있습니다. 반별 기준·기록·설정이 한 번에 옮겨집니다.")
                    .setPositiveButton("가져오기", (d, w) -> pickImport())
                    .setNegativeButton("처음 쓰는 것", null).show();
        }
    }

    // ───────────────────────── 앱 안 업데이트 ─────────────────────────

    static final String UPD_BASE = "https://jaenamking1-collab.github.io/jjk/exam-radar/";
    static final String ACTION_INSTALL = "kr.jjk.examradar.INSTALL_RESULT";
    int remoteCode = 0;
    String remoteName = "";

    @SuppressWarnings("deprecation")
    int myCode() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode; } catch (Exception e) { return 0; }
    }

    String myName() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    static HttpURLConnection open(String u) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(20000);
        c.setUseCaches(false);
        return c;
    }

    /** 인터넷이 있으면 새 버전이 있는지 본다. 시험장에서 인터넷이 없어도 앱은 그대로 돈다. */
    void checkUpdate(boolean manual) {
        new Thread(() -> {
            try {
                HttpURLConnection c = open(UPD_BASE + "version.json?t=" + System.currentTimeMillis());
                StringBuilder sb = new StringBuilder();
                try (InputStream in = c.getInputStream()) {
                    byte[] b = new byte[4096]; int r;
                    while ((r = in.read(b)) > 0) sb.append(new String(b, 0, r, "UTF-8"));
                }
                org.json.JSONObject j = new org.json.JSONObject(sb.toString());
                int code = j.getInt("versionCode");
                String name = j.optString("versionName", "");
                runOnUiThread(() -> {
                    remoteCode = code; remoteName = name;
                    if (code > myCode()) {
                        btnUpdate.setVisibility(View.VISIBLE);
                        btnUpdate.setEnabled(true);
                        btnUpdate.setText("새 버전 " + name + " 업데이트");
                    } else {
                        btnUpdate.setVisibility(View.GONE);
                        if (manual) toast("최신 버전입니다 (" + myName() + ")");
                    }
                });
            } catch (Exception e) {
                if (manual) runOnUiThread(() -> toast("인터넷에 연결되어 있지 않아 확인하지 못했습니다."));
            }
        }).start();
    }

    void doUpdate() {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(this)
                    .setTitle("한 번만 허용해 주세요")
                    .setMessage("이 앱이 스스로 업데이트하려면 '이 출처 허용'을 켜야 합니다.\n다음 화면에서 켠 뒤 뒤로 돌아와 업데이트를 다시 누르세요.")
                    .setPositiveButton("허용하러 가기", (d, w) -> startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            android.net.Uri.parse("package:" + getPackageName()))))
                    .setNegativeButton("나중에", null).show();
            return;
        }
        btnUpdate.setEnabled(false);
        btnUpdate.setText("받는 중…");
        new Thread(() -> {
            try {
                PackageInstaller pi = getPackageManager().getPackageInstaller();
                int id = pi.createSession(new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL));
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    HttpURLConnection c = open(UPD_BASE + "exam-radar-beta.apk?t=" + System.currentTimeMillis());
                    long len = c.getContentLengthLong();
                    try (InputStream in = c.getInputStream(); OutputStream out = s.openWrite("app.apk", 0, len > 0 ? len : -1)) {
                        byte[] b = new byte[65536]; int r; long tot = 0;
                        while ((r = in.read(b)) > 0) {
                            out.write(b, 0, r); tot += r;
                            if (len > 0) { final int pct = (int) (tot * 100 / len); runOnUiThread(() -> btnUpdate.setText("받는 중 " + pct + "%")); }
                        }
                        s.fsync(out);
                    }
                    Intent i = new Intent(ACTION_INSTALL).setPackage(getPackageName());
                    int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    s.commit(PendingIntent.getBroadcast(this, 1, i, fl).getIntentSender());
                }
                runOnUiThread(() -> btnUpdate.setText("설치 확인 창을 기다리는 중…"));
            } catch (Exception e) {
                runOnUiThread(() -> {
                    btnUpdate.setEnabled(true);
                    btnUpdate.setText("업데이트 다시 시도");
                    toast("받지 못했습니다. 와이파이 연결을 확인해 주세요.");
                });
            }
        }).start();
    }

    final BroadcastReceiver installRx = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -99);
            if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                @SuppressWarnings("deprecation") Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); startActivity(confirm); }
            } else if (st != PackageInstaller.STATUS_SUCCESS) {
                btnUpdate.setEnabled(true);
                btnUpdate.setText("업데이트 다시 시도");
                toast("설치되지 않았습니다. 다시 눌러 주세요.");
            }
        }
    };

    void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }

    @Override
    protected void onResume() {
        super.onResume();
        if (hasPerms()) startScanning();
        h.removeCallbacks(tick);
        h.post(tick);
        // 감시 중에 앱을 벗어났다 돌아오면 그동안은 검색이 멈춰 있었다 → 숨기지 않고 알린다(0.85)
        if (mode == MODE_WATCH && pausedAt > 0) {
            long gap = System.currentTimeMillis() - pausedAt;
            if (gap >= 5_000) {
                buzz(new long[]{0, 400, 200, 400});
                new AlertDialog.Builder(this)
                        .setTitle("감시가 " + (gap >= 60_000 ? (gap / 60_000) + "분 " : "") + ((gap / 1000) % 60) + "초 동안 멈췄습니다")
                        .setMessage(hm(pausedAt) + " ~ " + hm(System.currentTimeMillis()) + " 동안 앱이 화면에 없어서 신호를 보지 못했습니다.\n\n"
                                + "그 사이에 켰다 끈 기기는 잡히지 않았습니다. 지금 켜져 있는 기기는 다시 잡힙니다.\n\n"
                                + "감시 중에는 다른 앱을 열거나 전원 버튼으로 화면을 끄지 마세요.")
                        .setPositiveButton("확인", null).show();
            }
        }
        pausedAt = 0;
        // 앱으로 돌아올 때도 새 버전 확인(10분에 한 번까지)
        long t = System.currentTimeMillis();
        if (t - lastUpdCheck > 10 * 60_000L) { lastUpdCheck = t; checkUpdate(false); }
    }

    long lastUpdCheck = System.currentTimeMillis();
    long pausedAt = 0;          // 감시 중 앱이 화면에서 빠진 시각
    long scanBadSince = 0, scanBadBuzz = 0;

    /** 확실히 검색이 안 되는 상태(스위치 꺼짐·블루투스 검색 실패). 조용한 곳(수신 없음)은 넣지 않는다 — 시험날엔 신호가 없는 게 정상이라 */
    String scanBroken() {
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm != null && Build.VERSION.SDK_INT >= 28 && !lm.isLocationEnabled()) return "위치";
        BluetoothAdapter ad = btAdapter();
        if (ad == null || !ad.isEnabled()) return "블루투스";
        if (wifi != null && !wifi.isWifiEnabled()) return "와이파이";
        if (ble == null && bleFail != 0) return "블루투스 검색";
        return null;
    }

    @Override
    protected void onPause() {
        super.onPause();
        // 감시 중이면 화면이 켜져 있는 동안 계속 돈다. 앱을 벗어나면 검색을 멈춘다.
        stopScanning();
        h.removeCallbacks(tick);
        if (recording) stopRec(true); // 앱을 벗어나면 카메라를 놓아야 한다 — 찍힌 데까지 저장
        pausedAt = mode == MODE_WATCH ? System.currentTimeMillis() : 0;
        saveLog();
        if (ledgerDirty) saveLedger();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (tone != null) tone.release();
        try { unregisterReceiver(installRx); } catch (Exception ignored) { }
    }

    @Override
    public void onBackPressed() {
        if (findKey != null) { closeFinder(); return; }
        super.onBackPressed();
    }

    // ───────────────────────── 권한 ─────────────────────────

    String[] neededPerms() {
        List<String> p = new ArrayList<>();
        p.add(Manifest.permission.ACCESS_FINE_LOCATION);
        p.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (Build.VERSION.SDK_INT >= 31) p.add(Manifest.permission.BLUETOOTH_SCAN);
        if (Build.VERSION.SDK_INT >= 33) p.add(Manifest.permission.NEARBY_WIFI_DEVICES);
        return p.toArray(new String[0]);
    }

    boolean hasPerms() {
        for (String s : neededPerms())
            if (checkSelfPermission(s) != PackageManager.PERMISSION_GRANTED
                    && !s.equals(Manifest.permission.ACCESS_COARSE_LOCATION)) return false;
        return true;
    }

    void askPermissions() {
        if (hasPerms()) { checkSwitches(); return; }
        new AlertDialog.Builder(this)
                .setTitle("권한이 필요합니다")
                .setMessage("주변 와이파이·블루투스 신호를 보려면 '위치'와 '근처 기기' 권한이 필요합니다.\n\n"
                        + "위치는 신호 검색에만 쓰고, 어디에도 저장하거나 보내지 않습니다.")
                .setPositiveButton("허용하러 가기", (d, w) -> requestPermissions(neededPerms(), REQ_PERM))
                .setCancelable(false)
                .show();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_CAM) {
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startRec();
            else toast("동영상을 찍으려면 카메라 권한이 필요합니다.");
            return;
        }
        if (code == REQ_STORAGE) {
            if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) saveShot(System.currentTimeMillis());
            else toast("사진을 저장하려면 저장공간 권한이 필요합니다.");
            return;
        }
        if (code != REQ_PERM) return;
        if (hasPerms()) { checkSwitches(); startScanning(); }
        else {
            new AlertDialog.Builder(this)
                    .setTitle("권한이 꺼져 있습니다")
                    .setMessage("설정 → 애플리케이션 → 시험감독 레이더 → 권한에서 '위치'(정확한 위치)와 '근처 기기'를 허용해 주세요.")
                    .setPositiveButton("설정 열기", (d, w) -> {
                        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        i.setData(android.net.Uri.parse("package:" + getPackageName()));
                        startActivity(i);
                    })
                    .setNegativeButton("닫기", null).show();
        }
    }

    /** 위치·와이파이·블루투스 스위치가 꺼져 있으면 알려 준다 */
    void checkSwitches() {
        List<String> off = new ArrayList<>();
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        boolean locOn = Build.VERSION.SDK_INT >= 28 ? lm.isLocationEnabled()
                : lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) || lm.isProviderEnabled(LocationManager.GPS_PROVIDER);
        if (!locOn) off.add("위치");
        if (wifi != null && !wifi.isWifiEnabled()) off.add("와이파이");
        BluetoothAdapter ad = btAdapter();
        if (ad == null || !ad.isEnabled()) off.add("블루투스");
        if (off.isEmpty()) return;
        String what = String.join(", ", off);
        String target = off.get(0).equals("위치") ? Settings.ACTION_LOCATION_SOURCE_SETTINGS
                : off.get(0).equals("와이파이") ? Settings.ACTION_WIFI_SETTINGS : Settings.ACTION_BLUETOOTH_SETTINGS;
        new AlertDialog.Builder(this)
                .setTitle(what + " 꺼짐")
                .setMessage(what + "을(를) 켜야 신호가 보입니다.\n와이파이는 어디에도 연결하지 않아도 됩니다. 스위치만 켜 두세요.")
                .setPositiveButton("켜러 가기", (d, w) -> startActivity(new Intent(target)))
                .setNegativeButton("나중에", null).show();
    }

    BluetoothAdapter btAdapter() {
        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        return bm == null ? null : bm.getAdapter();
    }

    // ───────────────────────── 검색 ─────────────────────────

    final BroadcastReceiver wifiRx = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { readWifi(); }
    };
    boolean wifiRxOn = false;

    void startScanning() {
        if (!wifiRxOn) {
            registerReceiver(wifiRx, new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION));
            wifiRxOn = true;
        }
        startBle();
    }

    void stopScanning() {
        if (wifiRxOn) { try { unregisterReceiver(wifiRx); } catch (Exception ignored) { } wifiRxOn = false; }
        stopBle();
    }

    @SuppressWarnings("deprecation")
    /** 검색 제한(2분 4번)이 걸린 기기는 언제나 30초 간격, 아니면 4초 */
    long wifiGap() { return (Build.VERSION.SDK_INT == 28 || wifiThrottled) ? 30_000 : 4_000; }

    void kickWifiScan() {
        if (wifi == null) return;
        long t = System.currentTimeMillis();
        // 간격 안이면 새 검색을 요청하지 않고 결과만 읽는다(허용 횟수를 앞에서 다 써 버리지 않게)
        if (t - lastKick < wifiGap()) { readWifi(); return; }
        lastKick = t;
        try {
            boolean ok = wifi.startScan();
            if (ok) { lastWifiScanOk = System.currentTimeMillis(); wifiThrottled = false; }
            else wifiThrottled = true;
        } catch (SecurityException ignored) { }
        readWifi();
    }

    void readWifi() {
        if (wifi == null) return;
        List<android.net.wifi.ScanResult> rs;
        try { rs = wifi.getScanResults(); } catch (SecurityException e) { return; }
        if (rs == null) return;
        long nowUs = SystemClock.elapsedRealtime() * 1000L;
        long now = System.currentTimeMillis();
        long newest = 0;
        for (android.net.wifi.ScanResult r : rs) newest = Math.max(newest, now - (nowUs - r.timestamp) / 1000L);
        // 새 검색 결과가 왔는데 거기에 두 번 연속 안 나온 와이파이는 꺼진 것으로 본다.
        // (한 번만 빠진 건 일부 채널만 훑은 검색일 수 있어서 한 번 더 본다)
        if (newest > lastBatch + 1000) {
            lastBatch = newest;
            for (Dev d : devs.values()) {
                if (!d.wifi) continue;
                if (newest - d.lastSeen > 5000) { d.miss++; if (d.miss >= 2) d.gone = true; }
            }
        }
        // 스쿨넷 공유기 한 대는 이름 숨김·다른 이름 주소를 여러 개 같이 낸다(첫 바이트에 '임의 주소' 표시를 켜고 가운데는 같게).
        // 이름이 스쿨넷인 주소의 가운데 4바이트를 기억해 두고, 같은 가운데를 가진 주소는 이름이 달라도 학교 와이파이로 본다.
        boolean midAdded = false;
        for (android.net.wifi.ScanResult r : rs) {
            String mid = macMid(r.BSSID);
            if (mid != null && schoolSsid(ssidOf(r)) && schoolMid.add(mid)) midAdded = true;
            String ro = routerOui(r.BSSID);
            if (ro != null && !randomBssid(r.BSSID)) routerOuis.add(ro);
        }
        if (midAdded) prefs.edit().putStringSet("schoolMid", new HashSet<>(schoolMid)).apply();
        for (android.net.wifi.ScanResult r : rs) {
            if (nowUs - r.timestamp > 40_000_000L) continue; // 40초보다 오래된 결과는 버림
            String key = "W:" + r.BSSID;
            Dev d = devs.get(key);
            long seenAt = now - (nowUs - r.timestamp) / 1000L;
            if (d == null) {
                d = new Dev(); d.key = key; d.wifi = true; d.firstSeen = seenAt; devs.put(key, d);
            }
            if (seenAt <= d.lastSeen) continue; // 같은 결과를 두 번 세지 않음
            String ssid = ssidOf(r);
            d.name = ssid.isEmpty() ? "(이름 숨김)" : ssid;
            // 와이파이 다이렉트(DIRECT-…)는 프린터·TV·화면 공유기가 대부분. 이름에 휴대폰 단서가 있을 때만 휴대폰으로 본다.
            d.direct = ssid.startsWith("DIRECT-");
            String mid = macMid(r.BSSID);
            boolean school = schoolSsid(ssid) || (mid != null && schoolMid.contains(mid));
            d.school = school;
            // 집 실측(2026-12-06): '휴대폰 핫스팟 의심' 52개 중 대부분이 이웃 공유기의 보조 신호였다
            // (예: 38:f4:5e:04:09:ff 공유기 → 12:f4:5e:04:09:ff 이름 숨김). 첫 바이트만 바꾸고 2~3번째 바이트는 그대로 둔다.
            String ro = routerOui(r.BSSID);
            d.routerVar = randomBssid(r.BSSID) && ro != null && routerOuis.contains(ro);
            // 윈도우 '모바일 핫스팟' 기본 이름은 컴퓨터 이름 + 숫자 4자리(DESKTOP-AB12CD 1234, LAPTOP-… 1234) → 노트북
            d.laptop = !school && ssid.matches("(?i)(DESKTOP|LAPTOP)-[A-Z0-9]+( [0-9]{4})?");
            // 집 실측(2026-12-06 13:09): 엘지 가전 연결 신호 '[LG_CookTop]cb7e' 등이 임의 주소라 핫스팟으로 떴다.
            // 가전 연결 신호는 이름이 '[' 로 시작하거나 가전 이름(Fridge·A/C 등)이 들어 있다.
            d.appliance = !school && ssid.matches("(?i)^\\[.*|.*(fridge|refrigerator|a/c|aircon|cooktop|washer|dryer|oven|dishwasher|purifier|styler|tv_).*");
            d.phoneLike = !school && !d.laptop && !d.routerVar && !applianceQuiet(d) && (d.direct ? ssid.toLowerCase(Locale.ROOT).matches(".*(galaxy|iphone|phone|sm-|redmi|pixel|android).*")
                    : looksLikePhone(ssid, r));
            d.kind = (school ? "스쿨넷(학교 와이파이) · " : d.routerVar ? "공유기 보조 신호 · " : applianceQuiet(d) ? "가전 연결 신호(냉장고·에어컨 등) · " : d.laptop ? "노트북 핫스팟(윈도우 기본 이름) · " : d.phoneLike ? "휴대폰 핫스팟 의심 · " : d.direct ? "와이파이 다이렉트(프린터·TV·화면 공유 등) · " : "와이파이 · ") + (r.frequency >= 5900 ? "6GHz" : r.frequency >= 4900 ? "5GHz" : "2.4GHz");
            feed(d, r.level, seenAt);
            lastWifiResult = now;
        }
    }

    @SuppressWarnings("deprecation")
    final HashSet<String> schoolMid = new HashSet<>(); // 스쿨넷 공유기 주소의 가운데 4바이트(bb:cc:dd:ee)

    /** 'aa:bb:cc:dd:ee:ff' → 'bb:cc:dd:ee'. 같은 공유기의 여러 주소는 보통 첫 바이트·끝자리만 다르다. */
    final HashSet<String> routerOuis = new HashSet<>(); // 고정 주소 공유기의 2~3번째 바이트("f4:5e")
    static String routerOui(String bssid) {
        if (bssid == null || bssid.length() < 17) return null;
        return bssid.substring(3, 8).toLowerCase(Locale.ROOT);
    }
    static boolean randomBssid(String bssid) {
        try { return (Integer.parseInt(bssid.substring(0, 2), 16) & 0x02) != 0; } catch (Exception e) { return false; }
    }

    static String macMid(String bssid) {
        if (bssid == null || bssid.length() < 17) return null;
        return bssid.substring(3, 14).toLowerCase(Locale.ROOT);
    }

    static String ssidOf(android.net.wifi.ScanResult r) {
        if (Build.VERSION.SDK_INT >= 33 && r.getWifiSsid() != null) {
            String s = r.getWifiSsid().toString();
            if (s.startsWith("\"") && s.endsWith("\"") && s.length() >= 2) return s.substring(1, s.length() - 1);
            return s.equals("<unknown ssid>") ? "" : s;
        }
        return r.SSID == null ? "" : r.SSID;
    }

    static boolean nameHintsPhone(String ssid) {
        String s = ssid.toLowerCase(Locale.ROOT);
        String[] hints = {"iphone", "galaxy", "androidap", "android", "redmi", "xiaomi", "pixel", "note", "의 ", "hotspot", "핫스팟", "phone", "sm-"};
        for (String k : hints) if (s.contains(k)) return true;
        return false;
    }

    static boolean looksLikePhone(String ssid, android.net.wifi.ScanResult r) {
        if (nameHintsPhone(ssid)) return true;
        // 휴대폰 핫스팟은 보통 '임의 주소'(두 번째 자리 비트가 켜짐)를 쓴다
        try {
            int b0 = Integer.parseInt(r.BSSID.substring(0, 2), 16);
            if ((b0 & 0x02) != 0) return true;
        } catch (Exception ignored) { }
        return false;
    }

    final ScanCallback bleCb = new ScanCallback() {
        @Override public void onScanResult(int type, ScanResult r) { lastBleResult = System.currentTimeMillis(); bleFail = 0; onBle(r); }
        @Override public void onBatchScanResults(List<ScanResult> rs) { lastBleResult = System.currentTimeMillis(); for (ScanResult r : rs) onBle(r); }
        @Override public void onScanFailed(int code) { bleFail = code; ble = null; }
    };

    // 검색이 살아 있는지: '아무것도 안 잡힘'과 '검색이 멈춤'을 구별하려고
    long lastBleResult = 0, lastWifiFresh = 0;
    int bleFail = 0;

    void startBle() {
        BluetoothAdapter ad = btAdapter();
        if (ad == null || !ad.isEnabled()) return;
        try {
            ble = ad.getBluetoothLeScanner();
            if (ble == null) return;
            ScanSettings s = new ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                    .setReportDelay(0).build();
            ble.startScan(null, s, bleCb);
            bleStartedAt = System.currentTimeMillis();
        } catch (SecurityException | IllegalStateException ignored) { }
    }

    void stopBle() {
        if (ble == null) return;
        try { ble.stopScan(bleCb); } catch (Exception ignored) { }
        ble = null;
    }

    void onBle(ScanResult r) {
        // 세기 127 등 0 이상은 '세기 모름'(안드로이드가 못 잰 값). 그대로 넣으면 가장 센 세기·거리가 엉망이 된다(2026-12-06 집 기록, 애플 나의 찾기 신호)
        if (r.getRssi() >= 0) return;
        String key = "B:" + r.getDevice().getAddress();
        long now = System.currentTimeMillis();
        Dev d = devs.get(key);
        boolean fresh = d == null;
        if (fresh) { d = new Dev(); d.key = key; d.wifi = false; d.firstSeen = now; devs.put(key, d); }
        ScanRecord rec = r.getScanRecord();
        String nm = rec == null ? null : rec.getDeviceName();
        int manu = -1;
        if (rec != null) {
            SparseArray<byte[]> m = rec.getManufacturerSpecificData();
            if (m != null && m.size() > 0) manu = m.keyAt(0);
        }
        d.manu = manu;
        if (rec != null && rec.getServiceUuids() != null) {
            StringBuilder u = new StringBuilder();
            for (android.os.ParcelUuid pu : rec.getServiceUuids()) {
                String x = pu.getUuid().toString();
                u.append(x.startsWith("0000") && x.endsWith("-0000-1000-8000-00805f9b34fb") ? x.substring(4, 8).toUpperCase(Locale.ROOT) : x).append(' ');
            }
            d.svc = u.toString().trim();
        }
        if (nm != null && !nm.trim().isEmpty()) d.named = true;
        String maker = maker(manu);
        d.name = (nm != null && !nm.trim().isEmpty()) ? nm.trim() : (maker != null ? maker + " 기기" : "이름 없는 기기");
        classifyBle(d, rec, nm);
        d.phoneLike = d.rank == 3;
        d.kind = "블루투스 · " + (d.typeLong != null ? d.typeLong : maker != null ? maker + " 기기 (종류 모름)" : "종류 모름");
        int tx = r.getTxPower();
        if (tx != ScanResult.TX_POWER_NOT_PRESENT) d.txPower = tx;
        else if (rec != null && rec.getTxPowerLevel() != Integer.MIN_VALUE) d.txPower = rec.getTxPowerLevel();
        feed(d, r.getRssi(), now);
        if (fresh && mode == MODE_WATCH) absorbRotation(d);
    }

    // ───────────────────────── 블루투스 기기 종류 짐작 ─────────────────────────
    // 우선순위(rank): 3 휴대폰 · 2 이어폰/시계/종류 있는 개인 기기 · 1 모름 · 0 TV·비콘·노트북 등(시험과 거리 먼 것)

    // 판별 근거의 확실도(우선순위와 따로): 이름·기기 표시 3, 애플 신호 유형·서비스 번호 2, 제조사만 1
    static int curCert = 1;

    static void setType(Dev d, String shortName, String longName, int rank) {
        // 더 확실한 근거가 이미 있으면 덮어쓰지 않는다. 같은 확실도면 우선순위가 높은 쪽.
        if (d.typeShort != null && (d.cert > curCert || (d.cert == curCert && d.rank > rank))) return;
        d.typeShort = shortName; d.typeLong = longName; d.rank = rank; d.cert = curCert;
    }

    static int uuid16(android.os.ParcelUuid u) {
        String s = u.getUuid().toString();
        if (!s.endsWith("-0000-1000-8000-00805f9b34fb")) return -1;
        try { return Integer.parseInt(s.substring(4, 8), 16); } catch (Exception e) { return -1; }
    }

    void classifyBle(Dev d, ScanRecord rec, String nm) {
        if (rec == null) return;
        // 1) 이름
        curCert = 3;
        if (nm != null) {
            String n = nm.toLowerCase(Locale.ROOT);
            if (n.matches(".*(buds|airpods|pods|earbud|earphone|headset|헤드셋|이어폰|wf-|wh-|tws|qcy|beats).*")) setType(d, "이어폰", "이어폰·헤드셋 (이름)", 2);
            else if (n.matches(".*(watch|band|fit|워치|밴드|garmin|amazfit).*")) setType(d, "시계·밴드", "스마트워치·밴드 (이름)", 2);
            else if (n.matches(".*(iphone|galaxy [asmz]|galaxy note|phone|폰|redmi|pixel|sm-[agsnf]).*")) setType(d, "휴대폰", "휴대폰 (이름)", 3);
            else if (n.matches(".*(macbook|laptop|desktop|-pc|노트북|book).*")) setType(d, "노트북·PC", "노트북·PC (이름)", 0);
            // 태블릿은 학생 개인 기기일 수 있어 노트북·PC 와 달리 경고 쪽으로 둔다('portable' 같은 단어에 걸리지 않게 tab 은 낱말로만)
            else if (n.matches(".*(ipad|tablet|galaxy tab|(^|[^a-z])tab([^a-z]|$)).*")) setType(d, "태블릿", "태블릿 (이름)", 2);
            else if (n.matches(".*(tv|\\[tv\\]|speaker|soundbar|스피커|jbl|projector|프로젝터|printer|프린터|chromecast).*")) setType(d, "TV·스피커", "TV·스피커·프린터 등 (이름)", 0);
        }
        curCert = 3;
        // 2) 기기 겉모습 번호(Appearance) — 광고 원본에서 직접 읽는다
        byte[] raw = rec.getBytes();
        if (raw != null) {
            int i = 0;
            while (i < raw.length - 1) {
                int len = raw[i] & 0xff;
                if (len == 0 || i + len >= raw.length) break;
                int type = raw[i + 1] & 0xff;
                if (type == 0x19 && len >= 3) {
                    int ap = (raw[i + 2] & 0xff) | ((raw[i + 3] & 0xff) << 8);
                    int cat = ap >> 6;
                    if (cat == 1) setType(d, "휴대폰", "휴대폰 (기기 표시)", 3);
                    else if (cat == 3) setType(d, "시계·밴드", "시계 (기기 표시)", 2);
                    else if (cat == 37) setType(d, "이어폰", "이어폰·헤드셋 (기기 표시)", 2);
                    else if (cat == 33) setType(d, "오디오 기기", "오디오 기기 (스피커·수신기 등, 기기 표시)", 1);
                    else if (cat == 2 && (ap & 0x3f) == 7) setType(d, "태블릿", "태블릿 (기기 표시)", 2);
                    else if (cat == 2 && (ap & 0x3f) == 3) setType(d, "노트북·PC", "노트북 (기기 표시)", 0);
                    else if (cat == 2) setType(d, "노트북·PC", "컴퓨터 (기기 표시)", 0);
                    else if (cat == 5 || cat == 10) setType(d, "TV·스피커", "화면·미디어 기기 (기기 표시)", 0);
                    else if (cat == 8 || cat == 9) setType(d, "태그", "분실방지 태그 (기기 표시)", 1);
                    else if (cat == 15) setType(d, "입력기기", "키보드·마우스 등 (기기 표시)", 0);
                }
                i += len + 1;
            }
        }
        curCert = 2;
        // 3) 애플: 신호 유형(첫 바이트)으로 종류가 꽤 갈린다(공개 분석 자료 기준, 추정)
        byte[] ap = rec.getManufacturerSpecificData(0x004C);
        if (ap != null && ap.length >= 1) {
            int i = 0;
            while (i < ap.length) {
                int t = ap[i] & 0xff;
                if (t == 0x10 || t == 0x05 || t == 0x0F) setType(d, "애플 기기", "애플 기기 (아이폰·워치·패드·맥 중, 사용 중 신호)", 3);
                else if (t == 0x07) setType(d, "이어폰", "에어팟 등 애플 이어폰 (추정)", 2);
                else if (t == 0x0C) setType(d, "애플 기기", "애플 기기 (아이폰·맥 등, 이어받기 신호)", 3);
                else if (t == 0x12) {
                    // 나의 찾기: 짧은 꼴(2바이트)은 주인 폰 곁, 긴 꼴(25바이트 안팎)은 주인 폰과 떨어진 상태.
                    // 2026-12-06 집 실측: 케이스 연 에어팟(같은 주소)이 처음엔 이어폰 신호, 폰과 떨어지자 이 긴 꼴로만 나왔다.
                    // 시험 중엔 폰을 걷으니 학생 에어팟이 이 꼴로 나온다 → 이어폰과 똑같이(기준 금지·늘 경고) 다룬다.
                    int fl = i + 1 < ap.length ? ap[i + 1] & 0xff : 0;
                    if (fl >= 20) setType(d, "이어폰", "에어팟·에어태그·꺼진 아이폰 등 (애플 '나의 찾기', 주인 폰과 떨어짐) · 상태 " + (i + 2 < ap.length ? String.format(Locale.ROOT, "%02X", ap[i + 2] & 0xff) : "?"), 2);
                    else setType(d, "태그", "애플 '나의 찾기' 신호 (주인 폰 곁에 있는 애플 기기)", 1);
                }
                else if (t == 0x09) setType(d, "TV·스피커", "애플 TV·스피커 (추정)", 0);
                if (i + 1 >= ap.length) break;
                i += 2 + (ap[i + 1] & 0xff);
            }
        }
        curCert = 2;
        // 3-1) 마이크로소프트 연결 신호(CDP 비콘): 둘째 바이트 아래 5비트가 기기 종류(MS-CDP 공개 규격).
        //      윈도우 노트북·PC 와, '휴대폰과 연결'을 켠 안드로이드폰·아이폰이 같은 제조사 번호(6)를 써서 여기서 가른다.
        byte[] ms = rec.getManufacturerSpecificData(0x0006);
        if (ms != null && ms.length >= 2 && (ms[0] & 0xff) == 0x01) {
            int dt = ms[1] & 0x1f;
            if (dt == 9 || dt == 15 || dt == 16 || dt == 13 || dt == 14) setType(d, "노트북·PC", "윈도우 노트북·PC (마이크로소프트 연결 신호)", 0);
            else if (dt == 8) setType(d, "휴대폰", "안드로이드 휴대폰 (윈도우 '휴대폰과 연결' 신호)", 3);
            else if (dt == 6) setType(d, "휴대폰", "아이폰 (윈도우 연결 신호)", 3);
            else if (dt == 7) setType(d, "태블릿", "아이패드 (윈도우 연결 신호)", 2);
            else if (dt == 1) setType(d, "TV·스피커", "엑스박스 (마이크로소프트)", 0);
            else if (dt == 11) setType(d, "휴대폰", "윈도우 폰", 3);
            else if (dt == 12) setType(d, "노트북·PC", "리눅스 PC (마이크로소프트 연결 신호)", 0);
        }
        // 4) 서비스 번호
        List<android.os.ParcelUuid> us = new ArrayList<>();
        if (rec.getServiceUuids() != null) us.addAll(rec.getServiceUuids());
        if (rec.getServiceData() != null) us.addAll(rec.getServiceData().keySet());
        for (android.os.ParcelUuid u : us) {
            switch (uuid16(u)) {
                case 0xFE2C: setType(d, "이어폰", "이어폰 등 (구글 빠른 연결 신호)", 2); break;
                case 0xFD5A: case 0xFD69: setType(d, "삼성 기기", "삼성 휴대폰·이어폰·워치 중 하나 (내 디바이스 찾기 신호)", 2); break;
                case 0xFEF3: case 0xFE9F: case 0xFCF1: setType(d, "구글 신호", "구글 서비스 신호 (기기 종류 모름)", 2); break;
                case 0xFD6F: setType(d, "휴대폰", "휴대폰 (접촉 확인 신호)", 3); break;
                case 0xFEED: case 0xFEEC: setType(d, "태그", "분실방지 태그(Tile 등)", 1); break;
                case 0xFE95: setType(d, "시계·밴드", "샤오미 기기(밴드 등) 추정", 2); break;
                case 0x180D: setType(d, "시계·밴드", "심박 측정 기기(밴드·시계)", 2); break;
                case 0xFEAA: {
                    // 같은 번호라도 0x40·0x41 프레임은 구글 '내 기기 찾기'(분실물 찾기) 신호다
                    byte[] sd = rec.getServiceData(u);
                    int fr = sd != null && sd.length > 0 ? sd[0] & 0xff : -1;
                    if (fr == 0x40 || fr == 0x41) setType(d, "찾기 신호", "구글 분실물 찾기 신호 (휴대폰·이어폰·태그 등)", 2);
                    else setType(d, "비콘", "비콘(Eddystone)", 0);
                    break;
                }
                default: break;
            }
        }
        curCert = 1;
        // 5) 제조사만 있을 때의 대략
        int m = d.manu;
        if (d.typeShort == null) {
            if (m == 0x0006) setType(d, "노트북·PC", "윈도우 PC·마우스 등 (마이크로소프트 신호, 종류 모름)", 0);
            else if (m == 0x00C4) setType(d, "TV·스피커", "LG 기기 (TV 등 추정)", 0);
            else if (m == 0x0075) setType(d, "삼성 기기", "삼성 기기 (휴대폰·이어폰·워치·TV 중, 종류 모름)", 1);
            else if (m == 0x004C) setType(d, "애플 기기", "애플 기기 (종류 모름)", 1);
            else if (m == 0x0087) setType(d, "시계·밴드", "가민 시계 추정", 2);
            else if (m == 0x0157 || m == 0x038F) setType(d, "시계·밴드", "샤오미·화미 기기(밴드 등) 추정", 2);
        }
    }

    static String maker(int id) {
        switch (id) {
            case 0x004C: return "애플";
            case 0x0075: return "삼성";
            case 0x00E0: return "구글";
            case 0x0006: return "마이크로소프트";
            case 0x038F: return "샤오미";
            case 0x0157: return "화미(어메이즈핏)";
            case 0x0087: return "가민";
            case 0x0059: return "노르딕";
            case 0x012D: return "소니";
            case 0x00C4: return "LG";
            default: return null;
        }
    }

    /**
     * 요즘 폰·이어폰은 개인정보 보호로 블루투스 주소를 주기적으로 바꾼다.
     * 새로 나타난 기기와 같은 제조사의 '기준 기기'가 방금 사라졌고 세기도 비슷하면 같은 기기로 보고 기준에 넣는다.
     */
    void absorbRotation(Dev nd) {
        if (nd.manu < 0) return;
        long now = System.currentTimeMillis();
        for (Dev o : devs.values()) {
            if (o == nd || o.wifi || o.manu != nd.manu) continue;
            if (!baseline.contains(o.key) && !sessionIgnored.contains(o.key)) continue;
            // 같은 종류여야 한다(휴대폰↔휴대폰). 종류를 모르면 그대로 둔다.
            if (o.typeShort != null && nd.typeShort != null && !o.typeShort.equals(nd.typeShort)) continue;
            // 진짜 주소 바뀜은 옛 주소가 끊기는 '바로 그때' 새 주소가 나온다: 1.5~8초 사이만 인정.
            // (블루투스를 껐다 켜면 보통 8초 넘게 걸려 새 신호로 경고된다. 2026-11-27 실험에서 2분 기준으로는 껐다 켠 갤럭시가 묻혔다)
            long gap = now - o.lastSeen;
            if (gap < 1_500 || gap > 8_000) continue;
            if (!Double.isNaN(o.ema) && Math.abs(o.ema - nd.rssi) <= 8) {
                // 같은 기기라는 보장이 없으므로 기준에 넣지 않고, 이번 감시 동안만 '확인 필요'로 낮춘다
                // 시작 때 정리한 기기가 주소를 바꾼 것이면 계속 빼 주고, 기준 기기면 '확인 필요'로만 낮춘다
                // 추정 연결로 면제를 이어 주지 않는다(다른 학생 기기가 흡수될 수 있음). '확인 필요'로만 낮춘다.
                rotCand.add(nd.key);
                return;
            }
        }
    }

    void feed(Dev d, int rssi, long at) {
        d.rssi = rssi;
        // 찾는 중인 기기는 더 빨리 따라가게(반응 우선), 나머지는 차분하게(흔들림 줄이기)
        double a = 0.4;
        d.raw.add(new long[]{at, rssi});
        long sec = at / 1000;
        if (d.seenSecs.isEmpty() || d.seenSecs.get(d.seenSecs.size() - 1) != sec) d.seenSecs.add(sec);
        while (!d.seenSecs.isEmpty() && d.seenSecs.get(0) < sec - 60) d.seenSecs.remove(0);
        while (!d.raw.isEmpty() && at - d.raw.get(0)[0] > 5000) d.raw.remove(0);
        d.ema = Double.isNaN(d.ema) ? rssi : d.ema * (1 - a) + rssi * a;
        if (!d.wifi && d.lastSeen > 0 && at > d.lastSeen && at - d.lastSeen < 120_000) {
            long g = at - d.lastSeen;
            d.gapEma = d.gapEma <= 0 ? g : d.gapEma * 0.8 + g * 0.2;
        }
        d.lastSeen = Math.max(d.lastSeen, at);
        d.hits++;
        d.gone = false;
        d.miss = 0;
        d.lastLoc = confirmedLoc;
        d.hist.add(new double[]{at, d.ema});
        while (d.hist.size() > 40) d.hist.remove(0);
        if (mode == MODE_BASELINE && baseWorthy(d)) addBase(d);
        if (patrol && mode == MODE_WATCH) {
            Double p = d.roomPeak.get(loc());
            if (p == null || d.ema > p) d.roomPeak.put(loc(), d.ema);
        }
        // 방향 칸·자리 재기에는 찾는 주소 하나의 원본 값만 넣는다(같은 묶음의 다른 기기 값이 섞이면 엉뚱한 쪽을 가리킨다)
        if (findKey != null && d.key.equals(findKey)) {
            if (dirScanning) binVals.get(((int) (azimuth / 45)) % 8).add(rssi);
            if (spotting && at >= spotStart) spotBuf.add(rssi);
        }
        if (d.wifi) lastWifiFresh = Math.max(lastWifiFresh, at);
        ledgerFeed(d, rssi, at);
        // 재기 시작 전에 관측된 값(검색 실패 때 다시 오는 옛 결과 등)은 이 곳 값으로 세지 않는다
        if ((measuring && at >= measureStart) || (surveying && at >= surveyStart)) {
            ArrayList<Integer> l = mbuf.get(d.key);
            if (l == null) { l = new ArrayList<>(); mbuf.put(d.key, l); }
            l.add(rssi);
        }
    }

    // ───────────────────────── 순회: 멈춰서 재기 ─────────────────────────

    // 고정 시간 대신 '충분히 모이면' 끝낸다: 최소 5초, 최대 15초.
    // 블루투스는 1초에 여러 번 와서 금방 15개가 차고, 와이파이는 4초마다 1번이라 3번 모이려면 12초쯤 걸린다.
    static final int MEASURE_MS = 15000, MEASURE_MIN_MS = 5000;
    boolean measuring = false;
    int measureLoc = 0, confirmedLoc = 0; // 재는 반(고정) / 감독관이 실제로 서 있다고 확인된 곳
    long measureEnd = 0, measureStart = 0;

    boolean enoughSamples(long now) {
        for (Dev d : devs.values()) {
            if (!isAlert(d, now)) continue;
            // 검색 제한(30초 간격) 기기는 와이파이 새 값을 기다리지 않는다(어차피 보류 처리)
            if (d.wifi && wifiGap() >= 30_000) continue;
            ArrayList<Integer> l = mbuf.get(d.key);
            if (l == null || l.size() < (d.wifi ? 3 : 15)) return false;
        }
        return true;
    }
    final Map<String, ArrayList<Integer>> mbuf = new HashMap<>();

    void startMeasure() {
        if (mode != MODE_WATCH) { toast("이 버튼은 감시 중에 씁니다. 새 기기가 뜨면 반 앞마다 눌러 어느 반인지 찾습니다."); return; }
        if (measuring) return;
        mbuf.clear();
        measuring = true;
        // 누른 그 순간의 반으로 고정(재는 중에 ▶를 눌러도 결과는 이 반에 저장). 실제로 서 있는 곳도 이 반으로 확정.
        measureLoc = loc();
        confirmedLoc = measureLoc;
        // 자체 점검: 누른 곳(확정 위치)과 와이파이 위치 추정이 맞았는지 센다
        long tn = System.currentTimeMillis();
        String ck = estFresh(tn, 10_000) ? (estLoc == measureLoc ? "locHit" : "locMiss") : "locUnsure";
        prefs.edit().putInt(ck, prefs.getInt(ck, 0) + 1).apply();
        measureStart = System.currentTimeMillis();
        measureEnd = measureStart + MEASURE_MS;
        kickWifiScan();
        render(System.currentTimeMillis());
    }

    /** 재는 동안 모은 값의 '가운데 값'(중앙값)을 그 교실 값으로 쓴다. 순간적으로 튀는 값에 덜 흔들린다. */
    void finishMeasure() {
        measuring = false;
        int n = 0;
        for (Map.Entry<String, ArrayList<Integer>> e : mbuf.entrySet()) {
            Dev d = devs.get(e.getKey());
            ArrayList<Integer> l = e.getValue();
            if (d == null || l.isEmpty()) continue;
            // 와이파이는 새 값 2개, 블루투스는 5개가 안 되면 이 곳 판정을 보류한다
            if (l.size() < (d.wifi ? 2 : 5)) { d.roomShort.add(measureLoc); continue; }
            d.roomShort.remove(measureLoc);
            Collections.sort(l);
            double med = l.size() % 2 == 1 ? l.get(l.size() / 2) : (l.get(l.size() / 2 - 1) + l.get(l.size() / 2)) / 2.0;
            d.roomMed.put(measureLoc, med);
            Integer c = d.roomCnt.get(measureLoc);
            d.roomCnt.put(measureLoc, c == null ? 1 : c + 1);
            n++;
        }
        mbuf.clear();
        buzz(new long[]{0, 80});
        if (sound && tone != null) tone.startTone(ToneGenerator.TONE_PROP_ACK, 150);
        toast(roomName(measureLoc) + " 앞 측정 끝 (신호 " + n + "개). 다음 잴 반으로 넘깁니다.");
        if (grade != 9 && loc() == measureLoc) setRoom(room + 1); else render(System.currentTimeMillis());
    }

    /**
     * 순회 판정. 세기 차이는 몸 가림만으로도 10dB 넘게 흔들릴 수 있어 '확실'이라 하지 않는다.
     * '잰 곳 중' 상대 비교라는 점과, 기기가 잰 곳 밖(위층·복도)에 있을 수도 있다는 점을 드러낸다.
     */
    static String verdict(Dev d) {
        Map<Integer, Double> m = d.roomMed;
        if (m.isEmpty()) return d.roomShort.isEmpty() ? null : (d.wifi ? "재는 동안 와이파이 결과가 적어 이 곳 판정 보류 · 다시 재 보세요" : "재는 동안 신호가 띄엄띄엄 잡혀 이 곳 판정 보류 · 다시 재 보세요");
        int b1 = -1, b2 = -1; double v1 = -999, v2 = -999;
        for (Map.Entry<Integer, Double> e : m.entrySet()) {
            double v = e.getValue();
            if (v > v1) { b2 = b1; v2 = v1; b1 = e.getKey(); v1 = v; }
            else if (v > v2) { b2 = e.getKey(); v2 = v; }
        }
        Integer cnt = d.roomCnt.get(b1);
        String again = cnt != null && cnt >= 2 ? " · " + cnt + "번 잼" : "";
        if (v1 < -85) return "잰 곳 모두 약함 · 위치 판단 어려움 (아래층·바깥일 수 있음)";
        // 세 곳 이상 쟀는데 어디서나 약하고 비슷하면 바닥·벽 너머(아래층 학교·바깥)일 가능성이 크다
        if (m.size() >= 3) {
            double vmin = 0;
            for (double v : m.values()) vmin = Math.min(vmin, v);
            if (v1 < (d.wifi ? -78 : -75) && v1 - vmin < 6) return "어디서나 약하고 비슷함 · 위치 판단 어려움 (아래층·바깥일 수 있음, " + m.size() + "곳 잼)";
        }
        if (b2 < 0) return "잰 곳: " + roomName(b1) + "뿐 · 옆도 재야 비교됩니다" + again;
        double diff = v1 - v2;
        if (diff < 3) return "차이 근소 · 판정 불가 (" + roomName(b1) + "·" + roomName(b2) + " 같은 자세로 다시 재기)";
        String c = diff >= 6 ? "잰 곳 중 뚜렷하게 강함" : "잰 곳 중 조금 강함";
        return roomName(b1) + " 쪽 · " + c + " (" + roomName(b2) + "보다 " + Math.round(diff) + "dB)" + again;
    }

    // ───────────────────────── 판단 ─────────────────────────

    // 순회 모드는 복도에서 벽 너머 교실을 봐야 하니 항상 넓게
    int wifiLimit() { return (wide || patrol) ? -88 : -75; }
    int bleLimit() { return (wide || patrol) ? -85 : -72; }

    /** 순회: 이 기기 신호가 가장 셌던 교실 번호(없으면 -1) */
    static int bestRoom(Dev d) {
        int best = -1; double v = -999;
        for (Map.Entry<Integer, Double> e : d.roomMed.entrySet())
            if (e.getValue() > v) { v = e.getValue(); best = e.getKey(); }
        return best;
    }

    static String trendWord(Dev d) {
        double tr = trend(d);
        return tr >= 2.5 ? "▲ 가까워짐" : tr <= -2.5 ? "▼ 멀어짐" : "● 그대로";
    }

    boolean showUnknown = false; // '확인 필요' 칸 펼침
    boolean healthy = true;      // 검색이 살아 있나

    /** 이름도 제조사도 없는 블루투스 신호: 비콘·가전·주소를 바꾸는 기기 조각이 대부분이라 기본은 숨김 */
    static boolean noise(Dev d) { return !d.wifi && !d.named && maker(d.manu) == null && d.typeShort == null; }

    /** 이름 없는 신호라도 아주 가깝고(약 2m 안) 30초 넘게 머물면 책상 위 기기일 수 있어 경고한다 */
    static boolean closeAndStaying(Dev d, long now) { return recentMed(d, now) >= -62 && secsIn(d, now, 30) >= 20; }

    // ── 세 칸 분류: 새 신호(경고) / 확인 필요(표시만) / 기준(안 보임) ──
    final HashSet<String> rotCand = new HashSet<>(); // 이번 감시 동안 '주소 바뀐 기준 기기 후보'

    /** 경고에서 빼 주는 것은 '주소가 정확히 같은' 기준뿐. 단 기준에 있던 임의 주소 와이파이(누군가의 핫스팟)는 빼 주지 않는다. */
    /** 학교(우리·옆 학교) 와이파이 이름인가: 기본 'G+숫자(_숫자)'(스쿨넷) + 직접 등록한 이름 규칙 */
    boolean schoolSsid(String name) {
        if (name == null) return false;
        // 기본: 'G + 숫자' 또는 'G + 숫자 + _ + 숫자' (G18_003, G58_012 스쿨넷, 옆 학교 G003). Galaxy 처럼 뒤에 글자가 붙으면 안 맞는다.
        // 실측(2026-11-30 교무실 기록): G18-058, G18-058_IoT 처럼 '-' 와 '_IoT' 꼴도 스쿨넷이라 함께 뺀다
        if (name.matches("(?i)G[0-9]+([_-][0-9]+)?([_-]?(IoT|5G|2G|Guest))?")) return true;
        // 학교 IoT 공유기(층-번호 꼴, 예: AP-1-04-IoT, 2026-11-30 사용자 확인)
        if (name.matches("(?i)AP-[0-9]+-[0-9]+([_-]?(IoT|5G|2G|Guest))?")) return true;
        RoomBase sc = rooms.get(ROOM_SCHOOL);
        if (sc == null) return false;
        if (sc.keys.contains("SN:" + name)) return true;
        for (String k : sc.keys) {
            if (k.startsWith("SP:") && name.startsWith(k.substring(3))) return true;
            if (k.startsWith("SD:") && matchesDigits(name, k.substring(3))) return true;
        }
        return false;
    }

    boolean exempt(Dev d) {
        if (sessionIgnored.contains(d.key)) return true;          // 이번 시험에서만 무시
        RoomBase sc = rooms.get(ROOM_SCHOOL);
        if (sc != null && sc.keys.contains(d.key)) return true;  // 사람이 확인한 학교 장비
        // 무선 이어폰은 기준으로 빼 주지 않는다: 기준 잴 때 방 끝에 둔 에어팟까지 기준에 들어가 시험 중 못 잡았다(2026-12-06 사용자).
        // 빼려면 '이번 시험에서만 무시'(위 sessionIgnored)만 쓴다.
        if (isEarphone(d)) return false;
        // 학생이 없는 시간에 서로 다른 2일 이상 같은 주소로 보인 기기 = 상시 기기(임의 주소 핫스팟도 포함)
        if (baseline.contains(d.key) && daysOf(d.key) >= 2) return true;
        if (d.wifi) {
            // 학교 와이파이 이름 규칙(스쿨넷 G18_+번호 기본, 직접 등록한 G003 등).
            // 학교 공유기도 이름을 여러 개 낼 때 '임의 주소' 표시를 쓰므로 주소 종류와 상관없이 적용한다(2026-11-27 실측: G18_003)
            if (d.school || schoolSsid(d.name)) return true;
            // 교실 무선 영상 공유기(NEXI)는 기본으로 뺀다(고유 주소일 때)
            if (!isRandomMac(d) && isDisplaySharer(d)) return true;
        }
        if (d.wifi && (d.routerVar || applianceQuiet(d))) return true; // 공유기 보조 신호(학생 핫스팟 아님)
        // 고정 주소 공유기가 멀리서 약하게 들락날락하는 것(이웃집·아래층 학교)은 경고하지 않는다. 가까이 센 것(-70 이상)은 그대로 본다(휴대용 와이파이 에그 등).
        if (d.wifi && !isRandomMac(d) && !d.direct && !Double.isNaN(d.ema) && d.ema < -70 && !nameHintsPhone(d.name)) return true; // 옛 폰은 핫스팟 주소가 고정이라 폰 이름이면 약해도 본다
        RoomBase ig = rooms.get(ROOM_IGNORED);
        if (ig != null && ig.keys.contains(d.key)) return true; // 예전 버전에서 '무시'를 누른 것
        if (!baseline.contains(d.key)) return false;
        return !(d.wifi && isRandomMac(d));
    }

    /** 가전 연결 신호는 이름만으로는 믿지 않는다: 핫스팟 이름을 '[LG_…'로 바꿀 수 있으므로(챗GPT 검증 2026-12-07) 약할 때(-70 미만)만 뺀다 */
    static boolean applianceQuiet(Dev d) { return d.wifi && d.appliance && !Double.isNaN(d.ema) && d.ema < -70; }

    static boolean isPc(Dev d) { return !d.wifi && "노트북·PC".equals(d.typeShort); }
    static boolean isEarphone(Dev d) { return !d.wifi && "이어폰".equals(d.typeShort); }
    /** 기준에 넣을 만한 신호인가(무선 이어폰은 넣지 않음) */
    static boolean baseWorthy(Dev d) { return !isEarphone(d); }

    /** '확인 필요' 사유. null 이면 새 신호(경고) */
    String softReason(Dev d, long now) {
        if (isEarphone(d)) return null; // 이어폰은 이름·제조사·주소 바뀜 추정으로 낮추지 않고 늘 경고
        // 임의 주소인데 이름이 영상 공유기(NEXI)면 경고 대신 확인 필요(이름 흉내 가능성을 남겨 둠)
        if (isDisplaySharer(d)) return "무선 영상 공유기(NEXI)로 보임";
        if (d.wifi && d.direct && !d.phoneLike) return "와이파이 다이렉트 · 프린터·TV·화면 공유기일 가능성";
        if (d.wifi && d.laptop) return "노트북 핫스팟(윈도우 기본 이름) · 교사 노트북일 가능성";
        if (d.wifi && isRandomMac(d) && baseline.contains(d.key)) return "기준 때 있던 핫스팟(개인 기기일 수 있음)";
        String nk = nameKey(d);
        if (nk != null && baseline.contains(nk)) return "이름만 기준과 같음 · 주소는 처음 봄";
        String vk = vendorKey(d);
        // 블루투스 이어폰·휴대폰은 '제조사·종류가 같다'만으로 낮추지 않는다: 기준 때 가방 속 에어팟 하나 때문에
        // 학생 에어팟 전부가 '확인 필요'로 내려가 버린다(2026-12-06 사용자). 시험날 교사 블루투스는 끈다.
        if (vk != null && baseline.contains(vk) && (d.wifi || d.rank < 2)) return d.wifi ? "학교 공유기와 같은 제조사 · 주소는 처음 봄" : "기준 때 있던 기기와 같은 종류 · 주소는 처음 봄";
        if (rotCand.contains(d.key)) return "주소가 바뀐 기준 기기일 수 있음(추정)";
        // 노트북·PC(블루투스)는 가까이 오래 있어도 경고하지 않는다: 시험 중 학생 노트북은 없고, 교실·교무실 PC 가 경고를 채웠다(2026-12-10 사용자)
        if (isPc(d)) return "노트북·PC로 보임 · 시험 중 경고하지 않음";
        if (!d.wifi && d.rank == 0 && !closeAndStaying(d, now)) return d.typeShort + "로 보임 · 시험과 거리 먼 기기일 가능성";
        if (noise(d) && !closeAndStaying(d, now)) return "이름·제조사 없음(TV·비콘·기기 조각 등)";
        return null;
    }

    boolean isAlert(Dev d, long now) {
        if (!rawAlert(d, now)) return false;
        if (softReason(d, now) == null) return true;
        // 이름·제조사만 기준과 같아도, 휴대폰·이어폰·워치로 보이는 강한 신호(-70 이상)는 경고에서 빼지 않는다
        boolean personal = d.wifi ? (d.phoneLike && !d.direct) : d.rank >= 2;
        return personal && !isDisplaySharer(d) && Math.max(recentMed(d, now), d.wifi ? -999 : d.ema) >= -70;
    }
    boolean isCheck(Dev d, long now) { return rawAlert(d, now) && !isAlert(d, now); }

    /** 같은 이름(또는 같은 제조사의 이름 없는 기기)은 한 줄로 묶는다 */
    // 화면·확인함·무시·기록은 기기(주소)마다 따로 (2026-12-07 사용자: "같은 종류 N대"로 겹치면 개별로 잡을 수 없다)
    static String groupKey(Dev d) { return d.key; }

    /** 같은 종류 열쇠: '찾기'에서 주소를 바꾼 같은 기기를 따라갈 때만 쓴다 */
    static String kindKey(Dev d) {
        if (d.wifi) return d.key;
        // 이어폰은 주소마다 따로(2026-12-06 13:21 실측: 에어팟 케이스와 이어폰이 '같은 기기 2개'로 묶여 거리가 뒤섞였다)
        if (isEarphone(d)) return "E:" + d.key;
        if (d.named) return "N:" + d.name;
        return "M:" + d.manu + ":" + d.typeShort; // 같은 애플이라도 휴대폰과 이어폰은 따로 보인다
    }

    /** 꺼진 기기: 와이파이는 최근 검색에 안 나오면, 블루투스는 8초 동안 소식이 없으면(평소 1초에 여러 번 옴) */
    static boolean isGone(Dev d, long now) {
        if (d.wifi) return d.gone || now - d.lastSeen > GONE_MS;
        // 귀에 꽂은 이어폰·주머니 속 폰은 광고를 띄엄띄엄 내서(집 실측 2026-12-06 에어팟) 8초로는 켜졌다 꺼졌다 한다
        // 기기마다 평소 간격의 4배까지 기다린다(최대 1분). 그 자리에 있는데 흐려졌다 돌아왔다 하지 않게(2026-12-14 사용자)
        long base = d.rank >= 2 ? 20_000 : 8000;
        long wait = Math.min(60_000, Math.max(base, (long) (d.gapEma * 4)));
        return now - d.lastSeen > wait;
    }

    boolean rawAlert(Dev d, long now) {
        if (mode != MODE_WATCH || exempt(d)) return false;
        if (isGone(d, now)) return false;
        if (d.wifi) return d.ema >= wifiLimit();
        // 블루투스는 3번 이상, 3초 이상 보이고 가까울 때만 (스쳐 가는 신호 거르기)
        // 최근 5초 중 서로 다른 3초 이상 잡히고(스치는 신호 거르기) 세기가 범위 안일 때
        // 이어폰·휴대폰(개인 기기)은 광고를 2~4초에 한 번만 내기도 해서(귀에 꽂은 에어팟) 12초 중 3번이면 인정
        boolean steady = d.rank >= 2 ? secsIn(d, now, 12) >= 3 : secsIn(d, now, 5) >= 3;
        // 무선 이어폰은 송신이 약해 옆 방에서는 -85 아래로 잡힌다(2026-12-06 집 실측: 다른 방 버즈·에어팟 못 잡음) → 잡히기만 하면 경고
        int lim = isEarphone(d) ? -100 : bleLimit();
        if (isEarphone(d)) steady = secsIn(d, now, 15) >= 2;
        if (steady && recentMed(d, now) >= lim) { alertHold.put(d.key, now + 60_000); return true; }
        // 한 번 경고된 개인 기기(이어폰·휴대폰 등)는 신호가 띄엄띄엄해도 1분 동안 경고를 유지한다(깜빡이며 빠지지 않게)
        Long h = alertHold.get(d.key);
        return h != null && now < h && d.rank >= 2 && d.ema >= (isEarphone(d) ? -100 : bleLimit());
    }
    final HashMap<String, Long> alertHold = new HashMap<>();

    /** 신호 세기로 대략 거리(m). 실내에서는 2~3배 오차가 흔하다. */
    static double meters(Dev d) {
        // 1m 에서의 대략 세기. 블루투스가 송신 세기를 알려 주면 그걸로 맞춘다(1m ≈ 송신 세기 - 41)
        double ref = d.wifi ? -40 : bleRef(d);
        double n = d.wifi ? 2.7 : 2.2;     // 실내 감쇠
        double m = Math.pow(10, (ref - d.ema) / (10 * n));
        return Math.max(0.1, Math.min(30, m));
    }

    /** 찾기 화면용 점수: -100dBm=0 ~ -30dBm=100. 숫자가 클수록 가깝다. 거리보다 세밀하게 움직인다. */
    static int score(double ema) { return (int) Math.max(0, Math.min(100, Math.round((ema + 100) * 100 / 70))); }

    /** 짧은 구간(1.5초) 변화: 찾을 때는 빨리 반응해야 한다 */
    static double quickTrend(Dev d) {
        if (d.hist.size() < 2) return 0;
        double[] last = d.hist.get(d.hist.size() - 1);
        for (int i = d.hist.size() - 2; i >= 0; i--) {
            double[] p = d.hist.get(i);
            if (last[0] - p[0] >= 1500) return last[1] - p[1];
        }
        return last[1] - d.hist.get(0)[1];
    }

    static String distText(double m) {
        if (m < 1) return "1m 안";
        if (m < 10) return String.format(Locale.KOREA, "약 %.0fm", m);
        return "약 " + (Math.round(m / 5.0) * 5) + "m";
    }

    static String zone(double m) {
        if (m < 1) return "바로 옆";
        if (m < 3) return "가까움";
        if (m < 8) return "같은 교실";
        return "멀리 (복도·옆 반일 수 있음)";
    }

    /** 최근 3초 사이 세기 변화: +면 가까워짐 */
    static double trend(Dev d) {
        if (d.hist.size() < 2) return 0;
        double[] last = d.hist.get(d.hist.size() - 1);
        for (int i = d.hist.size() - 2; i >= 0; i--) {
            double[] p = d.hist.get(i);
            if (last[0] - p[0] >= 3000) return last[1] - p[1];
        }
        return last[1] - d.hist.get(0)[1];
    }

    // ───────────────────────── 1초마다 ─────────────────────────

    int tickN = 0;
    long lastBatch = 0;
    long lastKick = 0;
    final Runnable tick = new Runnable() {
        @Override public void run() {
            tickN++;
            if (tickN % 15 == 0 && mode == MODE_WATCH) saveLog();
            if (tickN % 60 == 0 && roomsDirty) saveRooms();
            if (surveying && System.currentTimeMillis() >= surveyEnd) finishSurvey();
            long now = System.currentTimeMillis();
            // 안드로이드 9(또는 검색 제한이 켜진 기기)는 2분에 4번만 검색된다.
            // 4초마다 쏘면 앞 16초에 다 쓰고 1분 40초를 기다리게 되니 30초 간격으로 고르게 나눈다.
            // 기준 잡는 1분 동안은 15초 간격(4번)으로 나눠야 제한이 있어도 4번 모두 검색된다
            // 검색 요청은 kickWifiScan 한 곳에서 간격을 지킨다(제한 걸린 기기는 언제나 30초)
            if (now - lastKick >= wifiGap()) kickWifiScan();
            // 안드로이드는 30분 넘게 돈 블루투스 검색을 느리게 만든다 → 20분마다 다시 시작
            if (ble != null && now - bleStartedAt > 20 * 60_000L) { stopBle(); startBle(); }
            // 실패했으면 30초에 한 번만 다시 켠다: 5초마다 켜면 '30초에 5번' 제한에 걸려 조용히 막힌다(0.85)
            if (ble == null && hasPerms() && tickN % (bleFail != 0 ? 30 : 5) == 0) startBle();
            // 감시 중 검색이 15초 넘게 확실히 멈춰 있으면 1분마다 진동·알림(화면을 안 보고 있어도 알게, 0.85)
            String broken = mode == MODE_WATCH ? scanBroken() : null;
            if (broken == null) scanBadSince = 0;
            else {
                if (scanBadSince == 0) scanBadSince = now;
                if (now - scanBadSince >= 15_000 && now - scanBadBuzz >= 60_000) {
                    scanBadBuzz = now;
                    buzz(new long[]{0, 700, 300, 700, 300, 700});
                    toast("⚠ " + broken + "이(가) 꺼져 감시가 멈췄습니다. 켜 주세요.");
                }
            }
            // 블루투스 결과가 20초 넘게 끊기면 검색이 멈춘 것으로 보고 다시 시작한다(30초에 한 번까지)
            if (ble != null && lastBleResult > 0 && now - lastBleResult > 20_000 && now - bleStartedAt > 30_000) { stopBle(); startBle(); }
            if (mode == MODE_BASELINE && now >= baselineEnd) finishBaseline();
            if (measuring && (now >= measureEnd || (now - measureStart >= MEASURE_MIN_MS && enoughSamples(now)))) finishMeasure();
            // 오래 안 보인 항목 정리
            devs.values().removeIf(d -> now - d.lastSeen > 10 * 60_000L);
            detect(now);
            render(now);
            h.postDelayed(this, 1000);
        }
    };

    // ───────────────────────── 동작 ─────────────────────────

    void startBaseline() {
        if (!hasPerms()) { askPermissions(); return; }
        new AlertDialog.Builder(this)
                .setTitle(patrol ? "기준 잡기 · 복도 순회" : "기준 잡기 · 교실 한 곳")
                .setMessage(patrol
                        ? "학생이 들어오기 전에 해 주세요.\n\n감시할 복도를 처음부터 끝까지 천천히 한 번 걸어 주세요(최소 1분). 걷는 동안 보이는 신호를 모두 '원래 있던 것'으로 저장합니다.\n\n다 걸었으면 '기준 잡기 끝'을 누르세요. 층이 여러 개면 그 층들을 모두 걸은 뒤 누르세요.\n\n한 자리에 서서 잡으면 복도 끝 쪽 학교 공유기가 나중에 새 기기로 뜹니다."
                        : "학생이 들어오기 전, 감시할 그 교실 가운데에서 해 주세요.\n\n1분 동안 이 교실에서 보이는 신호를 '원래 있던 것'으로 저장합니다. 다른 교실로 옮기면 거기서 다시 잡아야 합니다.\n\n감독관 본인 휴대폰은 이때 켜 두면 경고에서 빠집니다.")
                .setPositiveButton("시작", (d, w) -> {
                    snapshotBase(patrol ? "기준 잡기(복도) 전" : "기준 잡기(교실 1분) 전");
                    baseline.clear(); acked.clear(); devs.clear();
                    mode = MODE_BASELINE;
                    baselineStart = System.currentTimeMillis();
                    // 순회는 사람이 '끝'을 누를 때까지, 교실 한 곳은 1분
                    baselineEnd = patrol ? Long.MAX_VALUE : baselineStart + BASELINE_SECONDS * 1000L;
                    stopBle(); startBle(); kickWifiScan();
                    render(System.currentTimeMillis());
                })
                .setNegativeButton("취소", null).show();
    }

    void finishBaseline() {
        long now = System.currentTimeMillis();
        for (Dev d : devs.values()) if (now - d.lastSeen < GONE_MS && baseWorthy(d)) addBase(d);
        saveBaseline();
        rebuildBaseline(); // 방금 잡은 것 + 그동안 쌓은 기준(상시 기기 등)을 함께 쓴다(앱을 다시 켰을 때와 같게)
        mode = MODE_WATCH; rotCand.clear();
        log.clear();
        watchStart = now;
        saveLog();
        buzz(new long[]{0, 120, 80, 120});
    }

    /**
     * 주소와 함께 '이름'도 기준에 넣는다. 블루투스 주소는 15분쯤마다 바뀌지만
     * 이름(예: "Galaxy Buds")은 그대로라, 이름 있는 기기는 주소가 바뀌어도 다시 경고하지 않는다.
     */
    static String nameKey(Dev d) {
        if (d.name == null) return null;
        if (d.wifi) {
            if (d.name.equals("(이름 숨김)")) return null;
            // 임의 주소(휴대폰 핫스팟)는 이름 열쇠를 따로 둔다.
            // 학생이 핫스팟 이름을 학교 와이파이와 똑같이 지어도, 학교 공유기(고유 주소) 이름과는 맞지 않아 경고가 뜬다.
            return (isRandomMac(d) ? "SR:" : "S:") + d.name;
        }
        return d.named ? "N:" + d.name : null;
    }

    /**
     * 학교 공유기는 제조사 고유 주소(앞 3바이트 = 제조사 번호)를 쓰고, 한 대가 2.4/5GHz·여러 이름으로 주소를 여러 개 낸다.
     * 반면 휴대폰 핫스팟은 '임의 주소'(첫 바이트 두 번째 비트가 켜짐)를 쓴다.
     * 그래서 기준에 있던 공유기와 제조사 번호가 같은 고유 주소는 같은 학교 장비로 본다.
     */
    static String vendorKey(Dev d) {
        if (!d.wifi || d.key.length() < 10) return null;
        String mac = d.key.substring(2).toLowerCase(Locale.ROOT);
        try {
            int b0 = Integer.parseInt(mac.substring(0, 2), 16);
            if ((b0 & 0x02) != 0) return null; // 임의 주소(휴대폰 핫스팟 등)는 제외
        } catch (Exception e) { return null; }
        return "O:" + mac.substring(0, 8);
    }

    static boolean isRandomMac(Dev d) {
        try { return (Integer.parseInt(d.key.substring(2, 4), 16) & 0x02) != 0; } catch (Exception e) { return false; }
    }

    void addBase(Dev d) {
        baseline.add(d.key);
        String nk = nameKey(d);
        if (nk != null) baseline.add(nk);
        String vk = vendorKey(d);
        if (vk != null) baseline.add(vk);
    }

    /** 기준 목록의 기기 수(이름 항목은 빼고 센다) */
    int baseCount() { int n = 0; for (String k : baseline) if (k.startsWith("W:") || k.startsWith("B:")) n++; return n; }

    boolean inBase(Dev d) {
        if (baseline.contains(d.key)) return true;
        String nk = nameKey(d);
        if (nk != null && baseline.contains(nk)) return true;
        String vk = vendorKey(d);
        return vk != null && baseline.contains(vk);
    }

    void baseSeen(String key, long now) {
        Long t = baseSeen.get(key);
        if (t == null || now - t > 3600_000L) { baseSeen.put(key, now); roomsDirty = true; }
    }

    void toggleWatch() {
        if (mode == MODE_BASELINE || surveying) return;
        if (mode == MODE_WATCH) {
            mode = MODE_IDLE; stopFlash(); saveLog();
            prefs.edit().putLong("watchStoppedAt", System.currentTimeMillis()).apply();
            return;
        }
        if (baseline.isEmpty()) { toast("먼저 '기준' 탭에서 기준을 재 주세요."); setPage(1); return; }
        if (!hasPerms()) { askPermissions(); return; }
        long now = System.currentTimeMillis();
        long stopped = prefs.getLong("watchStoppedAt", 0);
        // 멈춘 지 30분 안이면 같은 시험으로 보고 그대로 이어 간다(묻지 않음)
        if (!log.isEmpty() && stopped > 0 && now - stopped < 30 * 60_000L && prefs.getLong("baseChangedAt", 0) < stopped) {
            // 묻지 않고 이어 가면 지난 목록이 남아 헷갈린다(2026-12-14 사용자) → 새로 시작/이어서 고르게
            LinearLayout rx = new LinearLayout(this);
            rx.setOrientation(LinearLayout.VERTICAL);
            rx.setPadding(dp(20), dp(20), dp(20), dp(16));
            rx.setBackgroundColor(NAVY);
            rx.addView(label("감시를 어떻게 시작할까요?", 22, WHITE, true));
            TextView rxs = label("멈춘 지 " + Math.max(1, (now - stopped) / 60_000) + "분 됐습니다. 같은 시험이면 '이어서', 새 시험이면 '새로 시작'.", 15, DIM, false);
            rxs.setPadding(0, dp(8), 0, dp(16));
            rx.addView(rxs);
            LinearLayout rrow = hrow(0);
            Button rNew = btn("▶  새로 시작", LIME, NAVY);
            rNew.setTextSize(20);
            Button rCont = btn("이어서", NAVY2, WHITE);
            rCont.setTextSize(18);
            rrow.addView(rNew, weighted(dp(72), 0));
            rrow.addView(rCont, weighted(dp(72), dp(12)));
            rx.addView(rrow);
            final AlertDialog rd = new AlertDialog.Builder(this).setView(rx).create();
            rNew.setOnClickListener(v -> { rd.dismiss(); beginWatch(false); });
            rCont.setOnClickListener(v -> { rd.dismiss(); mode = MODE_WATCH; rotCand.clear(); toast("지난 감시에 이어서 기록합니다."); render(System.currentTimeMillis()); });
            rd.show();
            return;
        }
        // 시작 = 이번 시험의 출발점. 주변 정리 없이 바로 시작한다(지난 감시 목록은 비우지만 기기 기록장에는 남아 있다)
        LinearLayout bx = new LinearLayout(this);
        bx.setOrientation(LinearLayout.VERTICAL);
        bx.setPadding(dp(20), dp(20), dp(20), dp(16));
        bx.setBackgroundColor(NAVY);
        bx.addView(label("감시를 시작할까요?", 22, WHITE, true));
        TextView bxs = label("지금부터 새로 잡히는 기기를 모두 찾습니다.", 15, DIM, false);
        bxs.setPadding(0, dp(8), 0, dp(16));
        bx.addView(bxs);
        LinearLayout brow = hrow(0);
        Button bStart = btn("▶  시작", LIME, NAVY);
        bStart.setTextSize(22);
        Button bCancel = btn("취소", NAVY2, WHITE);
        bCancel.setTextSize(20);
        brow.addView(bStart, weighted(dp(72), 0));
        brow.addView(bCancel, weighted(dp(72), dp(12)));
        bx.addView(brow);
        final AlertDialog sd = new AlertDialog.Builder(this).setView(bx).create();
        bStart.setOnClickListener(v -> { sd.dismiss(); beginWatch(false); });
        bCancel.setOnClickListener(v -> sd.dismiss());
        sd.show();
    }

    void beginWatch(boolean settle) {
        long now = System.currentTimeMillis();
        log.clear(); rotCand.clear(); sessionIgnored.clear(); unackedG.clear(); impSeen.clear(); notified.clear(); impFirst.clear(); alertHold.clear(); impHold.clear();
        // 새 감시에서는 반 판정 이력도 처음부터
        for (Dev o : devs.values()) { o.roomMed.clear(); o.roomCnt.clear(); o.roomShort.clear(); o.roomPeak.clear(); }
        int n = 0;
        if (settle) for (Dev o : devs.values()) if (now - o.lastSeen < 20_000) { sessionIgnored.add(o.key); n++; }
        // 새로 시작이면 지난 감시의 화면 목록(잡혔던 기기·떠 있던 카드·확인 누른 것)도 비운다 — 지금 있는 기기는 몇 초 안에 다시 잡힌다
        // (2026-12-14 사용자: 감시 중단 뒤 새로 시작해도 기존 목록이 또 나옴). 기준 잡기 시작과 같은 방식.
        acked.clear(); devs.clear(); cardHold.clear();
        watchStart = now;
        saveLog();
        mode = MODE_WATCH;
        if (settle) toast("지금 보이는 신호 " + n + "개를 이번 감시에서 뺐습니다.");
        render(now);
    }

    // ───────────────────────── 기록·통계·내보내기 ─────────────────────────

    static class Rec {
        String name, kind; boolean wifi, phone, ignored;
        long first, last, goneAt; double peak = -999; int room = -1;
        int goneKind;        // 1 갑자기 끊김(끈 듯) · 2 약해지다 끊김(멀어진 듯) · 0 불분명
        int flick;           // 끊겼다 다시 잡힌 횟수
        double goneLast;     // 끊기기 직전 세기
        transient Dev cur;
    }
    final java.util.LinkedHashMap<String, Rec> log = new java.util.LinkedHashMap<>();
    long watchStart = 0;
    static final int REQ_SAVE = 9, REQ_IMPORT = 10, REQ_STORAGE = 12, REQ_CAM = 13;

    // ───────────────────────── 다른 태블릿으로 자료 옮기기 ─────────────────────────

    /** 기준(반별)·마지막 본 날·감시 기록·설정을 파일 하나로 */
    String exportJson() throws Exception {
        saveRooms(); saveLog();
        org.json.JSONObject o = new org.json.JSONObject();
        o.put("app", "exam-radar");
        o.put("v", 1);
        o.put("at", System.currentTimeMillis());
        o.put("rooms", new org.json.JSONObject(prefs.getString("rooms", "{}")));
        o.put("baseSeen", new org.json.JSONObject(prefs.getString("baseSeen", "{}")));
        o.put("baseDays", new org.json.JSONObject(prefs.getString("baseDays", "{}")));
        o.put("log", new org.json.JSONArray(prefs.getString("log", "[]")));
        o.put("watchStart", watchStart);
        o.put("places", new org.json.JSONArray(places));
        o.put("labels", new org.json.JSONObject(labels));
        org.json.JSONObject s = new org.json.JSONObject();
        s.put("patrol", patrol); s.put("wide", wide); s.put("sound", sound); s.put("grade", grade); s.put("room", room);
        o.put("settings", s);
        return o.toString();
    }

    void sendToOther() {
        try {
            java.io.File dir = new java.io.File(getCacheDir(), "share");
            dir.mkdirs();
            String name = "시험감독레이더_자료_" + new java.text.SimpleDateFormat("MMdd_HHmm", Locale.KOREA).format(new java.util.Date()) + ".json";
            java.io.File f = new java.io.File(dir, name);
            try (OutputStream o = new java.io.FileOutputStream(f)) { o.write(exportJson().getBytes("UTF-8")); }
            android.net.Uri u = android.net.Uri.parse("content://" + FileShare.AUTH + "/" + android.net.Uri.encode(name));
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("application/json");
            i.putExtra(Intent.EXTRA_STREAM, u);
            i.setClipData(android.content.ClipData.newRawUri(name, u));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "다른 태블릿으로 보내기 (Quick Share 추천)"));
            toast("받는 태블릿에서 '받은 자료 가져오기' → 파일 고르기 → '합치기'를 눌러야 들어갑니다.");
        } catch (Exception e) { toast("자료 파일을 만들지 못했습니다."); }
    }

    // ── 번호로 옮기기(2026-12-14): 자료를 중계 서버에 10분 맡기고 6자리 번호로 받는다. 한 번 받으면 서버에서 지워진다 ──
    static final String RELAY = "https://exam-radar-relay.distributionjn.workers.dev/";

    void sendByCode() {
        toast("번호를 만드는 중입니다…");
        new Thread(() -> {
            String code = null;
            try {
                byte[] body = exportJson().getBytes("UTF-8");
                HttpURLConnection c = open(RELAY);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (OutputStream o = c.getOutputStream()) { o.write(body); }
                if (c.getResponseCode() == 200) code = new org.json.JSONObject(readAll(c.getInputStream())).getString("code");
            } catch (Exception ignored) { }
            final String fc = code;
            runOnUiThread(() -> {
                if (fc == null) { toast("번호를 만들지 못했습니다. 인터넷 연결을 확인하세요."); return; }
                TextView big = label(fc.substring(0, 3) + " " + fc.substring(3), 48, LIME, true);
                big.setGravity(Gravity.CENTER);
                big.setPadding(0, dp(16), 0, dp(16));
                new AlertDialog.Builder(this)
                        .setTitle("받는 태블릿에 이 번호를 넣으세요")
                        .setView(big)
                        .setMessage("'기준' 탭 → '번호로 받기'에 넣으면 됩니다. 10분 안에, 한 번만 받을 수 있습니다.")
                        .setPositiveButton("닫기", null).show();
            });
        }).start();
    }

    void getByCode() {
        android.widget.EditText et = new android.widget.EditText(this);
        et.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        et.setHint("6자리 번호");
        et.setTextSize(28);
        et.setGravity(Gravity.CENTER);
        new AlertDialog.Builder(this)
                .setTitle("번호로 받기")
                .setMessage("보내는 태블릿 화면에 뜬 6자리 번호를 넣으세요.")
                .setView(et)
                .setPositiveButton("받기", (d, w) -> {
                    final String code = et.getText().toString().replaceAll("\\D", "");
                    if (code.length() != 6) { toast("번호 6자리를 넣으세요."); return; }
                    new Thread(() -> {
                        org.json.JSONObject o = null; int st = 0;
                        try {
                            HttpURLConnection c = open(RELAY + code);
                            st = c.getResponseCode();
                            if (st == 200) o = new org.json.JSONObject(readAll(c.getInputStream()));
                            if (o != null && !"exam-radar".equals(o.optString("app"))) o = null;
                        } catch (Exception ignored) { }
                        final org.json.JSONObject fo = o; final int fst = st;
                        runOnUiThread(() -> {
                            if (fo != null) askImport(fo);
                            else if (fst == 404) toast("없는 번호입니다. 10분이 지났거나 이미 받았으면 보내는 쪽에서 번호를 다시 만드세요.");
                            else toast("받지 못했습니다. 인터넷 연결을 확인하세요.");
                        });
                    }).start();
                })
                .setNegativeButton("취소", null).show();
    }

    static String readAll(InputStream in) throws Exception {
        try (InputStream i = in) {
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[8192]; int r;
            while ((r = i.read(b)) > 0) bo.write(b, 0, r);
            return bo.toString("UTF-8");
        }
    }

    void pickImport() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try { startActivityForResult(i, REQ_IMPORT); } catch (Exception e) { toast("파일 고르는 화면을 열 수 없습니다."); }
    }

    /** 받은 파일을 열면(또는 고르면) 합칠지 묻는다 */
    void confirmImport(android.net.Uri u) {
        final org.json.JSONObject o;
        try (InputStream in = getContentResolver().openInputStream(u)) {
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] b = new byte[8192]; int r;
            while ((r = in.read(b)) > 0) bo.write(b, 0, r);
            o = new org.json.JSONObject(bo.toString("UTF-8"));
            if (!"exam-radar".equals(o.optString("app"))) throw new Exception();
        } catch (Exception e) { toast("시험감독 레이더 자료 파일이 아닙니다."); return; }
        askImport(o);
    }

    void askImport(org.json.JSONObject o) {
        int n = o.optJSONObject("rooms") == null ? 0 : o.optJSONObject("rooms").length();
        new AlertDialog.Builder(this)
                .setTitle("자료 가져오기")
                .setMessage("반별 기준 " + n + "곳과 감시 기록, 설정을 가져옵니다.\n\n'합치기'는 이 태블릿에 이미 있는 기준을 지우지 않고 더합니다.")
                .setPositiveButton("합치기", (d, w) -> applyImport(o, false))
                .setNeutralButton("덮어쓰기", (d, w) -> applyImport(o, true))
                .setNegativeButton("취소", null).show();
    }

    void applyImport(org.json.JSONObject o, boolean replace) {
        try {
            snapshotBase("다른 태블릿 자료 가져오기 전");
            if (replace) { rooms.clear(); baseSeen.clear(); baseDays.clear(); log.clear(); }
            org.json.JSONObject rs = o.optJSONObject("rooms");
            if (rs != null) {
                java.util.Iterator<String> it = rs.keys();
                while (it.hasNext()) {
                    String code = it.next();
                    org.json.JSONObject r = rs.getJSONObject(code);
                    int c = Integer.parseInt(code);
                    // 장소(교무실 등)는 순번이 태블릿마다 다를 수 있어 이름으로 다시 맞춘다
                    org.json.JSONArray pl = o.optJSONArray("places");
                    if (c >= 901 && pl != null && c - 901 < pl.length()) c = placeCode(pl.getString(c - 901));
                    RoomBase rb = roomOf(c);
                    rb.t = Math.max(rb.t, r.optLong("t"));
                    org.json.JSONArray ka = r.optJSONArray("k");
                    if (ka != null) for (int i = 0; i < ka.length(); i++) rb.keys.add(ka.getString(i));
                    org.json.JSONObject fp = r.optJSONObject("fp");
                    if (fp != null) { java.util.Iterator<String> fi = fp.keys(); while (fi.hasNext()) { String f = fi.next(); rb.fp.put(f, fp.getDouble(f)); } }
                    org.json.JSONArray sca = r.optJSONArray("sc");
                    if (sca != null) for (int si = 0; si < sca.length(); si++) {
                        org.json.JSONObject vj = sca.getJSONObject(si); HashMap<String, Double> v = new HashMap<>();
                        java.util.Iterator<String> vi = vj.keys(); while (vi.hasNext()) { String f = vi.next(); v.put(f, vj.getDouble(f)); }
                        if (!rb.scans.contains(v)) rb.scans.add(v); // 같은 회차(지문)는 한 번만
                    }
                    while (rb.scans.size() > 10) rb.scans.remove(0);
                }
            }
            org.json.JSONObject lbs = o.optJSONObject("labels");
            if (lbs != null) { java.util.Iterator<String> li = lbs.keys(); while (li.hasNext()) { String k = li.next(); labels.put(k, lbs.getString(k)); } saveLabels(); }
            org.json.JSONObject bdj = o.optJSONObject("baseDays");
            if (bdj != null) {
                java.util.Iterator<String> di = bdj.keys();
                while (di.hasNext()) {
                    String k = di.next(); int[] in = parseDays(bdj.getString(k)); int[] mine = baseDays.get(k);
                    baseDays.put(k, mine == null || replace ? in : mergeDays(mine, in));
                }
            }
            org.json.JSONObject bs = o.optJSONObject("baseSeen");
            if (bs != null) { java.util.Iterator<String> it = bs.keys(); while (it.hasNext()) { String k = it.next(); Long t = baseSeen.get(k); long v = bs.getLong(k); if (t == null || v > t) baseSeen.put(k, v); } }
            org.json.JSONObject s = o.optJSONObject("settings");
            if (s != null && replace) { // 합치기는 받는 태블릿의 순회/고정·학년·반을 그대로 둔다
                patrol = s.optBoolean("patrol", patrol); wide = s.optBoolean("wide", wide); 
                grade = s.optInt("grade", grade); room = s.optInt("room", room);
                prefs.edit().putBoolean("patrol", patrol).putBoolean("wide", wide).putBoolean("sound", sound)
                        .putInt("grade", grade).putInt("room", room).apply();
            }
            // 감시 기록: 덮어쓰기는 통째로, 합치기는 같은 기기(열쇠)끼리 시각·세기를 합친다(0.84 — 전엔 내 기록이 있으면 버렸다)
            org.json.JSONArray la = o.optJSONArray("log");
            if (la != null) for (int i = 0; i < la.length(); i++) {
                org.json.JSONObject lj = la.getJSONObject(i);
                Rec in = recFrom(lj); String g = lj.optString("g", (in.wifi ? "W" : "B") + "i" + i);
                Rec r = log.get(g);
                if (r == null) { log.put(g, in); continue; }
                if (in.first > 0 && (r.first == 0 || in.first < r.first)) r.first = in.first;
                if (in.last > r.last) { r.last = in.last; r.goneAt = in.goneAt; r.goneKind = in.goneKind; r.goneLast = in.goneLast; }
                r.peak = Math.max(r.peak, in.peak); r.flick = Math.max(r.flick, in.flick);
                r.ignored |= in.ignored;
                if (r.room <= 0) r.room = in.room;
                if (r.name == null || r.name.isEmpty()) r.name = in.name;
            }
            long ws = o.optLong("watchStart", 0);
            if (replace) watchStart = ws; else if (ws > 0 && (watchStart == 0 || ws < watchStart)) watchStart = ws;
            saveLog();
            rebuildBaseline();
            saveRooms();
            prefs.edit().putBoolean("askedImport", true).apply();
            toast("가져왔습니다. 기준 " + splitCount(baseline) + ", " + rooms.size() + "곳.");
            setPage(1);
        } catch (Exception e) { toast("가져오지 못했습니다."); }
    }

    /** 받은 파일을 눌러 이 앱으로 열었을 때 */
    void handleIncoming(Intent it) {
        if (it == null) return;
        android.net.Uri u = null;
        if (Intent.ACTION_VIEW.equals(it.getAction())) u = it.getData();
        else if (Intent.ACTION_SEND.equals(it.getAction())) {
            @SuppressWarnings("deprecation") android.net.Uri s = it.getParcelableExtra(Intent.EXTRA_STREAM);
            u = s;
        }
        if (u != null) confirmImport(u);
    }

    @Override
    protected void onNewIntent(Intent it) {
        super.onNewIntent(it);
        handleIncoming(it);
    }

    /** 기록 칸 열쇠: 이어폰은 주소마다 따로(같은 '애플 이어폰' 묶음 하나를 괜찮음 하면 다른 에어팟까지 목록에서 사라졌다, 2026-12-06) */
    static String logKey(Dev d) { return d.key; }

    void logAlert(Dev d, long now) {
        String k = logKey(d);
        Rec r = log.get(k);
        if (r == null) { r = new Rec(); r.first = d.lastSeen > 0 ? Math.min(now, d.lastSeen) : now; log.put(k, r); } // 처음 본 시각이 마지막보다 늦게 찍히지 않게
        r.name = d.name; r.kind = d.kind; r.wifi = d.wifi; r.phone = d.phoneLike;
        r.last = Math.max(r.last, d.lastSeen);
        if (d.ema > r.peak) r.peak = d.ema;
        int br = bestRoom(d);
        if (br > 0) r.room = br;
    }

    void saveLog() {
        try {
            org.json.JSONArray a = new org.json.JSONArray();
            for (Map.Entry<String, Rec> en : log.entrySet()) {
                Rec r = en.getValue();
                org.json.JSONObject o = new org.json.JSONObject();
                o.put("g", en.getKey());
                o.put("n", r.name); o.put("k", r.kind); o.put("w", r.wifi); o.put("p", r.phone); o.put("i", r.ignored);
                o.put("f", r.first); o.put("l", r.last); o.put("pk", r.peak); o.put("r", r.room); o.put("x", r.goneAt);
                o.put("gk", r.goneKind); o.put("fl", r.flick); o.put("gl", r.goneLast);
                a.put(o);
            }
            prefs.edit().putString("log", a.toString()).putLong("watchStart", watchStart).apply();
        } catch (Exception ignored) { }
    }

    static Rec recFrom(org.json.JSONObject o) {
        Rec r = new Rec();
        r.name = o.optString("n"); r.kind = o.optString("k"); r.wifi = o.optBoolean("w"); r.phone = o.optBoolean("p");
        r.ignored = o.optBoolean("i"); r.first = o.optLong("f"); r.last = o.optLong("l");
        r.peak = o.optDouble("pk", -999); r.room = o.optInt("r", -1); r.goneAt = o.optLong("x", 0);
        r.goneKind = o.optInt("gk", 0); r.flick = o.optInt("fl", 0); r.goneLast = o.optDouble("gl", -999);
        return r;
    }

    void loadLog() {
        try {
            watchStart = prefs.getLong("watchStart", 0);
            org.json.JSONArray a = new org.json.JSONArray(prefs.getString("log", "[]"));
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.getJSONObject(i);
                Rec r = recFrom(o);
                // 0.15 이전 기록의 반 정보는 실제로 재지 않고 '선택된 반'이 들어간 것이라 한 번 비운다
                if (!prefs.getBoolean("logRoomFix1", false)) r.room = -1;
                log.put(o.optString("g", (r.wifi ? "W" : "B") + i), r);
            }
            if (!prefs.getBoolean("logRoomFix1", false)) { prefs.edit().putBoolean("logRoomFix1", true).apply(); saveLog(); }
        } catch (Exception ignored) { }
    }

    static String hm(long t) { return new java.text.SimpleDateFormat("HH:mm", Locale.KOREA).format(new java.util.Date(t)); }

    String summary() {
        if (watchStart == 0) return "아직 감시 기록이 없습니다. 기준을 잡고 감시를 시작하면 기록됩니다." + ledgerSummary();
        return summaryBody() + ledgerSummary();
    }

    String summaryBody() {
        long end = System.currentTimeMillis();
        int w = 0, b = 0, ph = 0, ig = 0;
        Map<Integer, Integer> byRoom = new java.util.TreeMap<>();
        for (Rec r : log.values()) {
            if (r.wifi) w++; else b++;
            if (r.phone) ph++;
            if (r.ignored) ig++;
            if (r.room > 0) byRoom.merge(r.room, 1, Integer::sum);
        }
        StringBuilder s = new StringBuilder();
        s.append("감시 시간: ").append(hm(watchStart)).append(" ~ ").append(hm(end))
                .append(" (").append((end - watchStart) / 60000).append("분)\n");
        s.append("기준 기기: ").append(baseCount()).append("개\n\n");
        s.append("새로 나타난 기기: ").append(log.size()).append("개\n");
        s.append(" · 와이파이 ").append(w).append("개\n");
        s.append(" · 블루투스 ").append(b).append("개\n");
        s.append(" · 휴대폰 의심 ").append(ph).append("개\n");
        s.append(" · '무시' 처리 ").append(ig).append("개\n");
        if (!byRoom.isEmpty()) {
            s.append("\n교실별(순회):\n");
            for (Map.Entry<Integer, Integer> e : byRoom.entrySet())
                s.append(" · ").append(roomName(e.getKey())).append(" 앞 ").append(e.getValue()).append("개\n");
        }
        if (!log.isEmpty()) {
            s.append("\n처음 본 순서:\n");
            int n = 0;
            for (Rec r : log.values()) {
                if (++n > 15) { s.append(" … 나머지는 파일에 있습니다\n"); break; }
                s.append(" ").append(hm(r.first)).append(" ").append(r.wifi ? "[와이파이] " : "[블루투스] ").append(r.name)
                        .append(r.room > 0 ? " · " + roomName(r.room) + " 앞" : "").append(r.ignored ? " (무시)" : "").append("\n");
            }
        }
        return s.toString();
    }

    // ───────────────────────── 기기 기록장 ─────────────────────────
    // 감시 중 잡힌 모든 주소(스쿨넷 제외)를 주소마다 남긴다: 기기 정보·처음/마지막 시각·위치별 횟수·본 날.
    // 블루투스는 주소를 자주 바꾸므로 '반별 켜진 기기 수'는 1분 안에 함께 잡힌 주소 수의 최대로 대략 센다.
    // 30일 지난 것은 지운다. 태블릿 안에만 두고, 내보내기는 사람이 누를 때만.

    static class Sight {
        String addr, name, info, fp, cls; boolean wifi;
        long first, last; int appear; double peak = -999;
        final java.util.TreeSet<String> days = new java.util.TreeSet<>();
        final HashMap<Integer, double[]> at = new HashMap<>(); // 위치 → [처음, 마지막, 잡힌 횟수, 가장 센 세기]
    }
    final HashMap<String, Sight> ledger = new HashMap<>();
    final HashMap<String, Integer> roomMax = new HashMap<>();          // "날짜|위치" → 1분 안 함께 잡힌 블루투스 주소 수 최대
    final HashMap<String, HashSet<String>> minuteSet = new HashMap<>(); // "위치|분" → 그 1분에 잡힌 블루투스 주소
    boolean ledgerDirty = false;
    long ledgerSavedAt = 0;
    static final long DAY_MS = 86_400_000L;

    static String dayOf(long t) { return new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.KOREA).format(new java.util.Date(t)); }

    String sightInfo(Dev d) {
        if (d.wifi) return d.kind == null ? "와이파이" : d.kind;
        StringBuilder b = new StringBuilder(d.typeLong != null ? d.typeLong : d.typeShort != null ? d.typeShort : "블루투스");
        String mk = maker(d.manu);
        if (d.manu >= 0) b.append(" · 제조사 ").append(mk != null ? mk : "번호 " + d.manu);
        if (!d.svc.isEmpty()) b.append(" · 서비스 ").append(d.svc);
        if (d.txPower >= -30 && d.txPower <= 20) b.append(" · 송신 ").append(d.txPower).append("dBm");
        return b.toString();
    }

    /** 같은 기기를 다시 알아볼 단서. 와이파이는 이름(핫스팟 이름은 주소가 바뀌어도 그대로), 블루투스는 이름 또는 제조사·종류·서비스·송신 세기 */
    static String fingerprint(Dev d) {
        if (d.wifi) return "와이파이 '" + d.name + "'";
        if (d.named) return "블루투스 '" + d.name + "'";
        return "블루투스 이름 없음 · 제조사" + d.manu + " · " + (d.typeShort == null ? "종류 모름" : d.typeShort)
                + " · " + (d.svc.isEmpty() ? "서비스 없음" : d.svc) + (d.txPower >= -30 && d.txPower <= 20 ? " · 송신" + d.txPower : "");
    }

    String sightClass(Dev d) {
        if (sessionIgnored.contains(d.key)) return "이번만 무시";
        if (exempt(d)) return "기준·학교 장비";
        return "새 기기";
    }

    void ledgerFeed(Dev d, int rssi, long at) {
        if (mode != MODE_WATCH || (d.wifi && d.school)) return;
        long gap = d.wifi ? Math.max(30_000, wifiGap() * 5 / 2) : 30_000; // 이만큼 끊겼다 다시 잡히면 '한 번 더 잡힘'
        Sight sg = ledger.get(d.key);
        if (sg == null) { sg = new Sight(); sg.addr = d.key.substring(2); sg.wifi = d.wifi; sg.first = at; ledger.put(d.key, sg); }
        if (sg.last == 0 || at - sg.last > gap) sg.appear++;
        sg.name = d.name; sg.info = sightInfo(d); sg.fp = fingerprint(d); sg.cls = sightClass(d);
        sg.last = Math.max(sg.last, at);
        if (rssi > sg.peak) sg.peak = rssi;
        String day = dayOf(at);
        sg.days.add(day);
        int l = loc();
        double[] p = sg.at.get(l);
        if (p == null) { p = new double[]{at, at, 1, rssi}; sg.at.put(l, p); }
        else {
            if (at - p[1] > gap) p[2]++;
            p[1] = Math.max(p[1], at);
            if (rssi > p[3]) p[3] = rssi;
        }
        // 반별 대략 대수는 개인 기기로 보이는 신호만 센다. 구글 서비스·애플 '나의 찾기'·윈도우 PC·비콘·TV 는
        // 한 기기가 주소를 여러 개 뿌려 숫자를 크게 부풀렸다(2026-11-30 교무실 15분 기록: 123대로 나옴).
        if (!d.wifi && !"기준·학교 장비".equals(sg.cls) && countsAsPersonal(d)) {
            long mn = at / 60_000;
            String mk = l + "|" + mn;
            HashSet<String> ms = minuteSet.get(mk);
            if (ms == null) {
                ms = new HashSet<>(); minuteSet.put(mk, ms);
                // 지난 분 묶음 정리
                for (java.util.Iterator<String> it = minuteSet.keySet().iterator(); it.hasNext(); ) {
                    String k = it.next();
                    if (Long.parseLong(k.substring(k.indexOf('|') + 1)) < mn - 2) it.remove();
                }
            }
            ms.add(d.key);
            roomMax.merge(day + "|" + l, ms.size(), Math::max);
        }
        ledgerDirty = true;
    }

    static boolean countsAsPersonal(Dev d) {
        String t = d.typeShort;
        if (t == null) return false;
        return t.equals("휴대폰") || t.equals("애플 기기") || t.equals("삼성 기기") || t.equals("이어폰") || t.equals("시계·밴드") || t.equals("태블릿");
    }

    java.io.File ledgerFile() { return new java.io.File(getFilesDir(), "ledger.json"); }

    void saveLedger() {
        try {
            long cut = System.currentTimeMillis() - 30 * DAY_MS;
            String cutDay = dayOf(cut);
            org.json.JSONObject o = new org.json.JSONObject();
            org.json.JSONArray a = new org.json.JSONArray();
            for (java.util.Iterator<Map.Entry<String, Sight>> it = ledger.entrySet().iterator(); it.hasNext(); ) {
                Map.Entry<String, Sight> en = it.next();
                Sight g = en.getValue();
                if (g.last < cut) { it.remove(); continue; }
                org.json.JSONObject x = new org.json.JSONObject();
                x.put("k", en.getKey()); x.put("n", g.name); x.put("i", g.info); x.put("fp", g.fp); x.put("c", g.cls);
                x.put("f", g.first); x.put("l", g.last); x.put("a", g.appear); x.put("pk", g.peak);
                x.put("d", new org.json.JSONArray(g.days));
                org.json.JSONObject at = new org.json.JSONObject();
                for (Map.Entry<Integer, double[]> e : g.at.entrySet()) {
                    double[] p = e.getValue();
                    org.json.JSONArray pa = new org.json.JSONArray();
                    pa.put((long) p[0]); pa.put((long) p[1]); pa.put((int) p[2]); pa.put(p[3]);
                    at.put(String.valueOf(e.getKey()), pa);
                }
                x.put("at", at);
                a.put(x);
            }
            o.put("s", a);
            org.json.JSONObject rm = new org.json.JSONObject();
            for (java.util.Iterator<Map.Entry<String, Integer>> it = roomMax.entrySet().iterator(); it.hasNext(); ) {
                Map.Entry<String, Integer> e = it.next();
                if (e.getKey().substring(0, 10).compareTo(cutDay) < 0) { it.remove(); continue; }
                rm.put(e.getKey(), e.getValue());
            }
            o.put("rm", rm);
            try (OutputStream out = new java.io.FileOutputStream(ledgerFile())) { out.write(o.toString().getBytes("UTF-8")); }
            ledgerDirty = false;
            ledgerSavedAt = System.currentTimeMillis();
        } catch (Exception ignored) { }
    }

    void loadLedger() {
        try {
            java.io.File f = ledgerFile();
            if (!f.exists()) return;
            byte[] b = new byte[(int) f.length()];
            try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
                int off = 0;
                while (off < b.length) { int r = in.read(b, off, b.length - off); if (r < 0) break; off += r; }
            }
            org.json.JSONObject o = new org.json.JSONObject(new String(b, "UTF-8"));
            org.json.JSONArray a = o.optJSONArray("s");
            for (int i = 0; a != null && i < a.length(); i++) {
                org.json.JSONObject x = a.getJSONObject(i);
                Sight g = new Sight();
                String k = x.getString("k");
                g.addr = k.substring(2); g.wifi = k.startsWith("W:");
                g.name = x.optString("n"); g.info = x.optString("i"); g.fp = x.optString("fp"); g.cls = x.optString("c");
                g.first = x.optLong("f"); g.last = x.optLong("l"); g.appear = x.optInt("a"); g.peak = x.optDouble("pk", -999);
                org.json.JSONArray ds = x.optJSONArray("d");
                for (int j = 0; ds != null && j < ds.length(); j++) g.days.add(ds.getString(j));
                org.json.JSONObject at = x.optJSONObject("at");
                if (at != null) for (java.util.Iterator<String> it = at.keys(); it.hasNext(); ) {
                    String lk = it.next();
                    org.json.JSONArray p = at.getJSONArray(lk);
                    g.at.put(Integer.parseInt(lk), new double[]{p.getDouble(0), p.getDouble(1), p.getDouble(2), p.getDouble(3)});
                }
                ledger.put(k, g);
            }
            org.json.JSONObject rm = o.optJSONObject("rm");
            if (rm != null) for (java.util.Iterator<String> it = rm.keys(); it.hasNext(); ) { String k = it.next(); roomMax.put(k, rm.getInt(k)); }
        } catch (Exception ignored) { }
    }

    /** 날짜·위치별: [블루투스 대략 대수(1분 안 함께 잡힌 주소 최대), 와이파이 주소 수(새 기기만)] */
    java.util.TreeMap<String, int[]> roomCounts() {
        java.util.TreeMap<String, int[]> out = new java.util.TreeMap<>();
        for (Map.Entry<String, Integer> e : roomMax.entrySet()) {
            int[] c = out.get(e.getKey()); if (c == null) { c = new int[2]; out.put(e.getKey(), c); }
            c[0] = e.getValue();
        }
        for (Sight g : ledger.values()) {
            if (!g.wifi || !"새 기기".equals(g.cls)) continue;
            for (Map.Entry<Integer, double[]> e : g.at.entrySet()) {
                java.util.TreeSet<String> ds = new java.util.TreeSet<>();
                ds.add(dayOf((long) e.getValue()[0])); ds.add(dayOf((long) e.getValue()[1]));
                for (String day : ds) {
                    String k = day + "|" + e.getKey();
                    int[] c = out.get(k); if (c == null) { c = new int[2]; out.put(k, c); }
                    c[1]++;
                }
            }
        }
        return out;
    }

    String ledgerSummary() {
        if (ledger.isEmpty()) return "";
        int w = 0, b = 0;
        for (Sight g : ledger.values()) if (g.wifi) w++; else b++;
        StringBuilder s = new StringBuilder("\n\n기기 기록장(30일): 주소 ").append(ledger.size()).append("개 · 블루투스 ").append(b).append(" · 와이파이 ").append(w).append("\n");
        String today = dayOf(System.currentTimeMillis());
        boolean any = false;
        for (Map.Entry<String, int[]> e : roomCounts().entrySet()) {
            if (!e.getKey().startsWith(today)) continue;
            if (!any) { s.append("오늘 위치별 켜진 기기(대략):\n"); any = true; }
            int lc = Integer.parseInt(e.getKey().substring(11));
            s.append(" · ").append(roomName(lc)).append(": 블루투스 약 ").append(e.getValue()[0]).append("대 · 와이파이 ").append(e.getValue()[1]).append("개\n");
        }
        s.append("'엑셀 파일 보내기'를 누르고 '드라이브에 저장'을 고르면 주소·기기 정보·시간·위치·잡힌 횟수가 모두 엑셀 파일로 드라이브에 들어갑니다.\n");
        return s.toString();
    }

    /** 엑셀용 기록장: ① 위치별 대략 대수 ② 주소×위치별 상세(위치·시각 순) ③ 여러 번·여러 날 잡힌 기기(단서별) */
    String ledgerCsv() {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.KOREA);
        StringBuilder s = new StringBuilder();
        s.append("① 날짜·위치별 켜진 기기 (대략)\n");
        s.append("날짜,위치,블루투스 개인 기기 대략 대수(휴대폰·이어폰·워치·태블릿으로 보이는 주소가 1분 안에 함께 잡힌 최대),와이파이 주소 수(새 기기)\n");
        for (Map.Entry<String, int[]> e : roomCounts().entrySet()) {
            int lc = Integer.parseInt(e.getKey().substring(11));
            s.append(e.getKey(), 0, 10).append(',').append(q(roomName(lc))).append(',').append(e.getValue()[0]).append(',').append(e.getValue()[1]).append('\n');
        }
        s.append("※ 위치는 그때 앱에서 고른 반(곳)입니다. 블루투스는 주소가 자주 바뀌어 대수는 대략입니다. 와이파이(핫스팟)는 주소 그대로라 정확합니다.\n\n");

        s.append("② 기기별 기록 (위치 → 처음 본 시각 순)\n");
        s.append("위치,그 위치 처음,그 위치 마지막,그 위치 잡힌 횟수,전체 잡힌 횟수,본 날 수,종류,주소(MAC),이름,기기 정보,그 위치 가장 센 세기(dBm),구분,같은 기기 단서,같은 단서 본 날 수\n");
        HashMap<String, java.util.TreeSet<String>> fpDays = new HashMap<>();
        HashMap<String, Integer> fpAddr = new HashMap<>(), fpAppear = new HashMap<>();
        HashMap<String, java.util.TreeSet<Integer>> fpLoc = new HashMap<>();
        HashMap<String, Sight> fpAny = new HashMap<>();
        for (Sight g : ledger.values()) {
            java.util.TreeSet<String> ds = fpDays.get(g.fp); if (ds == null) { ds = new java.util.TreeSet<>(); fpDays.put(g.fp, ds); }
            ds.addAll(g.days);
            fpAddr.merge(g.fp, 1, Integer::sum);
            fpAppear.merge(g.fp, g.appear, Integer::sum);
            java.util.TreeSet<Integer> ls = fpLoc.get(g.fp); if (ls == null) { ls = new java.util.TreeSet<>(); fpLoc.put(g.fp, ls); }
            ls.addAll(g.at.keySet());
            fpAny.put(g.fp, g);
        }
        ArrayList<Object[]> rows = new ArrayList<>();
        for (Sight g : ledger.values()) for (Map.Entry<Integer, double[]> e : g.at.entrySet()) rows.add(new Object[]{e.getKey(), e.getValue(), g});
        rows.sort((x, y) -> {
            int c = Integer.compare((Integer) x[0], (Integer) y[0]);
            return c != 0 ? c : Double.compare(((double[]) x[1])[0], ((double[]) y[1])[0]);
        });
        for (Object[] r : rows) {
            int lc = (Integer) r[0]; double[] p = (double[]) r[1]; Sight g = (Sight) r[2];
            s.append(q(roomName(lc))).append(',').append(f.format(new java.util.Date((long) p[0]))).append(',').append(f.format(new java.util.Date((long) p[1]))).append(',')
                    .append((int) p[2]).append(',').append(g.appear).append(',').append(g.days.size()).append(',')
                    .append(g.wifi ? "와이파이" : "블루투스").append(',').append(q(g.addr)).append(',').append(q(g.name)).append(',').append(q(g.info)).append(',')
                    .append(Math.round(p[3])).append(',').append(q(g.cls)).append(',').append(q(g.fp)).append(',').append(fpDays.get(g.fp).size()).append('\n');
        }
        s.append("\n③ 여러 번·여러 날 잡힌 기기 (같은 단서별, 본 날 많은 순)\n");
        s.append("같은 기기 단서,종류,이름,주소 수,본 날 수,본 날,전체 잡힌 횟수,잡힌 위치\n");
        ArrayList<String> fps = new ArrayList<>(fpDays.keySet());
        fps.sort((x, y) -> {
            int c = Integer.compare(fpDays.get(y).size(), fpDays.get(x).size());
            return c != 0 ? c : Integer.compare(fpAppear.get(y), fpAppear.get(x));
        });
        for (String fp : fps) {
            if (fpDays.get(fp).size() < 2 && fpAppear.get(fp) < 2) continue;
            Sight g = fpAny.get(fp);
            StringBuilder ls = new StringBuilder();
            for (int lc : fpLoc.get(fp)) ls.append(ls.length() == 0 ? "" : " / ").append(roomName(lc));
            s.append(q(fp)).append(',').append(g.wifi ? "와이파이" : "블루투스").append(',').append(q(g.name)).append(',').append(fpAddr.get(fp)).append(',')
                    .append(fpDays.get(fp).size()).append(',').append(q(String.join(" ", fpDays.get(fp)))).append(',').append(fpAppear.get(fp)).append(',').append(q(ls.toString())).append('\n');
        }
        s.append("※ 이름 있는 기기·핫스팟 이름은 같은 기기일 가능성이 높습니다. 이름 없는 블루투스 단서는 같은 기종 여러 대가 섞일 수 있습니다.\n\n");
        return s.toString();
    }

    String csv() {
        StringBuilder s = new StringBuilder("﻿");
        s.append(ledgerCsv());
        s.append("④ 이번 감시 경고 기록\n");
        s.append("번호,처음 본 시각,마지막 본 시각,머문 시간(분),종류,이름,설명,가장 센 세기(dBm),가장 셌던 곳,처리,끊긴 시각,끊긴 모양\n");
        int n = 0;
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.KOREA);
        for (Rec r : log.values()) {
            s.append(++n).append(',').append(f.format(new java.util.Date(r.first))).append(',')
                    .append(f.format(new java.util.Date(r.last))).append(',')
                    .append(Math.max(0, (r.last - r.first) / 60000)).append(',')
                    .append(r.wifi ? "와이파이" : "블루투스").append(',')
                    .append(q(r.name)).append(',').append(q(r.kind)).append(',')
                    .append(Math.round(r.peak)).append(',')
                    .append(r.room > 0 ? roomName(r.room) + " 앞" : "").append(',')
                    .append(r.ignored ? "무시" : "").append(',')
                    .append(r.goneAt > 0 ? f.format(new java.util.Date(r.goneAt)) : "").append(',')
                    .append(r.goneAt > 0 || r.flick > 0 ? q(goneWord(r)) : "").append('\n');
        }
        return s.toString();
    }

    static String q(String v) { return "\"" + (v == null ? "" : v.replace("\"", "\"\"")) + "\""; }

    void showStats() {
        saveLog();
        new AlertDialog.Builder(this)
                .setTitle("감시 기록")
                .setMessage(summary())
                .setPositiveButton("엑셀 파일 보내기", (d, w) -> saveCsv())
                .setNeutralButton("공유", (d, w) -> {
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("text/plain");
                    i.putExtra(Intent.EXTRA_SUBJECT, "시험감독 레이더 기록");
                    i.putExtra(Intent.EXTRA_TEXT, summary());
                    startActivity(Intent.createChooser(i, "기록 보내기"));
                })
                .setNegativeButton("닫기", null).show();
    }

    @Override
    protected void onActivityResult(int code, int res, Intent data) {
        super.onActivityResult(code, res, data);
        if (code == REQ_IMPORT && res == RESULT_OK && data != null && data.getData() != null) { confirmImport(data.getData()); return; }
        if (code != REQ_SAVE || res != RESULT_OK || data == null || data.getData() == null) return;
        try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
            o.write(csv().getBytes("UTF-8"));
            toast("저장했습니다. 엑셀에서 바로 열립니다.");
        } catch (Exception e) { toast("저장하지 못했습니다."); }
    }

    // ───────────────────────── 증거 남기기 ─────────────────────────
    Button btnEvid;
    long evidShotAt = 0;
    android.net.Uri videoUri;

    void evidence() {
        long now = System.currentTimeMillis();
        if (recording) { stopRec(true); return; }
        if (now - evidShotAt < 60_000) { openVideo(); return; }
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
            return;
        }
        saveShot(now);
    }

    android.net.Uri newMedia(boolean video, String name) {
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, video ? "video/mp4" : "image/jpeg");
        if (Build.VERSION.SDK_INT >= 29) cv.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, (video ? "Movies" : "Pictures") + "/시험감독레이더");
        return getContentResolver().insert(video ? android.provider.MediaStore.Video.Media.EXTERNAL_CONTENT_URI : android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
    }

    String stamp(long t) { return new java.text.SimpleDateFormat("MMdd_HHmmss", Locale.KOREA).format(new java.util.Date(t)); }

    /** 감시 화면 전체(스크롤 아래 기기 목록까지)를 사진으로 */
    void saveShot(long now) {
        try {
            int w = main.getWidth(), hh = Math.min(main.getHeight(), 12_000);
            if (w <= 0 || hh <= 0) { toast("화면을 아직 그리지 못했습니다. 잠시 뒤 다시 눌러 주세요."); return; }
            Bitmap b = Bitmap.createBitmap(w, hh, Bitmap.Config.RGB_565);
            Canvas c = new Canvas(b);
            c.drawColor(NAVY);
            main.draw(c);
            android.net.Uri u = newMedia(false, "레이더_" + stamp(now) + ".jpg");
            if (u == null) throw new Exception("insert");
            try (OutputStream o = getContentResolver().openOutputStream(u)) { b.compress(Bitmap.CompressFormat.JPEG, 90, o); }
            b.recycle();
            evidShotAt = now;
            buzz(new long[]{0, 80});
            btnEvid.setText("🎥\n동영상 찍기");
            styleBtn(btnEvid, ORANGE, WHITE);
            h.postDelayed(() -> { if (!recording && System.currentTimeMillis() - evidShotAt >= 60_000) { btnEvid.setText("📷\n화면 저장"); styleBtn(btnEvid, SKY, NAVY); } }, 60_500);
            toast("지금 화면을 사진으로 저장했습니다(갤러리 › 시험감독레이더). 1분 안에 한 번 더 누르면 앱 안에서 동영상을 찍습니다.");
        } catch (Throwable e) { toast("화면을 저장하지 못했습니다."); }
    }

    // ── 앱 안 녹화(Camera2 + MediaRecorder). 찍는 동안 앱은 화면에 그대로 있어 신호 감시가 멈추지 않는다 ──
    android.widget.FrameLayout camBox;
    android.view.TextureView camView;
    android.hardware.camera2.CameraDevice camDev;
    android.hardware.camera2.CameraCaptureSession camSess;
    android.media.MediaRecorder rec;
    android.os.ParcelFileDescriptor recFd;
    TextView recLabel;
    long recStart = 0;
    boolean recording = false;

    void openVideo() {
        java.util.ArrayList<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (!need.isEmpty()) { requestPermissions(need.toArray(new String[0]), REQ_CAM); return; }
        startRec();
    }

    void startRec() {
        if (recording) return;
        evidShotAt = 0;
        try {
            android.hardware.camera2.CameraManager cm = (android.hardware.camera2.CameraManager) getSystemService(Context.CAMERA_SERVICE);
            String id = null;
            for (String c : cm.getCameraIdList()) {
                Integer f = cm.getCameraCharacteristics(c).get(android.hardware.camera2.CameraCharacteristics.LENS_FACING);
                if (f != null && f == android.hardware.camera2.CameraCharacteristics.LENS_FACING_BACK) { id = c; break; }
                if (id == null) id = c;
            }
            if (id == null) { toast("카메라가 없습니다."); return; }
            android.hardware.camera2.CameraCharacteristics ch = cm.getCameraCharacteristics(id);
            android.hardware.camera2.params.StreamConfigurationMap map = ch.get(android.hardware.camera2.CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            android.util.Size vs = new android.util.Size(640, 480);
            if (map != null) {
                long best = 0;
                for (android.util.Size z : map.getOutputSizes(android.media.MediaRecorder.class)) {
                    long px = (long) z.getWidth() * z.getHeight();
                    if (z.getWidth() <= 1920 && z.getHeight() <= 1080 && px > best) { best = px; vs = z; }
                }
            }
            Integer so = ch.get(android.hardware.camera2.CameraCharacteristics.SENSOR_ORIENTATION);
            int rot = new int[]{0, 90, 180, 270}[getWindowManager().getDefaultDisplay().getRotation()];
            int hint = ((so == null ? 90 : so) - rot + 360) % 360;
            boolean audio = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;

            videoUri = newMedia(true, "레이더_" + stamp(System.currentTimeMillis()) + ".mp4");
            if (videoUri == null) throw new Exception("insert");
            recFd = getContentResolver().openFileDescriptor(videoUri, "w");
            rec = new android.media.MediaRecorder();
            if (audio) rec.setAudioSource(android.media.MediaRecorder.AudioSource.CAMCORDER);
            rec.setVideoSource(android.media.MediaRecorder.VideoSource.SURFACE);
            rec.setOutputFormat(android.media.MediaRecorder.OutputFormat.MPEG_4);
            rec.setOutputFile(recFd.getFileDescriptor());
            rec.setVideoEncodingBitRate(vs.getWidth() * vs.getHeight() * 4);
            rec.setVideoFrameRate(30);
            rec.setVideoSize(vs.getWidth(), vs.getHeight());
            rec.setVideoEncoder(android.media.MediaRecorder.VideoEncoder.H264);
            if (audio) rec.setAudioEncoder(android.media.MediaRecorder.AudioEncoder.AAC);
            rec.setOrientationHint(hint);
            rec.prepare();

            final android.util.Size fvs = vs;
            final String fid = id;
            final int fhint = hint;
            camBox.removeAllViews();
            camView = new android.view.TextureView(this);
            recLabel = label("● 녹화 0:00", 16, WHITE, true);
            recLabel.setBackgroundColor(0xAAE11D48);
            recLabel.setPadding(dp(10), dp(4), dp(10), dp(4));
            camBox.addView(camView, new android.widget.FrameLayout.LayoutParams(-1, -1));
            android.widget.FrameLayout.LayoutParams rl = new android.widget.FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START);
            rl.setMargins(dp(8), dp(8), 0, 0);
            camBox.addView(recLabel, rl);
            camBox.setVisibility(View.VISIBLE);
            recording = true;
            btnEvid.setText("■\n녹화 멈춤");
            styleBtn(btnEvid, 0xFFE11D48, WHITE);
            camView.setSurfaceTextureListener(new android.view.TextureView.SurfaceTextureListener() {
                public void onSurfaceTextureAvailable(android.graphics.SurfaceTexture st, int w, int hh) { openCam(cm, fid, st, fvs, fhint); }
                public void onSurfaceTextureSizeChanged(android.graphics.SurfaceTexture st, int w, int hh) { }
                public boolean onSurfaceTextureDestroyed(android.graphics.SurfaceTexture st) { return true; }
                public void onSurfaceTextureUpdated(android.graphics.SurfaceTexture st) { }
            });
        } catch (Throwable e) {
            stopRec(false);
            toast("녹화를 시작하지 못했습니다.");
        }
    }

    @SuppressWarnings("MissingPermission")
    void openCam(android.hardware.camera2.CameraManager cm, String id, android.graphics.SurfaceTexture st, android.util.Size vs, int hint) {
        try {
            st.setDefaultBufferSize(vs.getWidth(), vs.getHeight());
            // 미리보기 방향: 녹화 방향(hint)만큼 돌려 보여 준다(가로 태블릿·세로 폰 모두)
            int w = camView.getWidth(), hh = camView.getHeight();
            android.graphics.Matrix m = new android.graphics.Matrix();
            float cx = w / 2f, cy = hh / 2f;
            int disp = new int[]{0, 90, 180, 270}[getWindowManager().getDefaultDisplay().getRotation()];
            if (disp == 90 || disp == 270) {
                android.graphics.RectF view = new android.graphics.RectF(0, 0, w, hh);
                android.graphics.RectF buf = new android.graphics.RectF(0, 0, vs.getHeight(), vs.getWidth());
                buf.offset(cx - buf.centerX(), cy - buf.centerY());
                m.setRectToRect(view, buf, android.graphics.Matrix.ScaleToFit.FILL);
                float sc = Math.min((float) hh / vs.getHeight(), (float) w / vs.getWidth());
                m.postScale(sc, sc, cx, cy);
                m.postRotate(90 * (disp / 90 - 2), cx, cy);
            } else {
                // 세로 화면: 영상은 세로(vs.h × vs.w)인데 칸은 가로로 넓다 → 비율 그대로 칸 안에 맞춘다(2026-12-14 늘어남 수정)
                float s = Math.min((float) w / vs.getHeight(), (float) hh / vs.getWidth());
                m.setScale(vs.getHeight() * s / w, vs.getWidth() * s / hh, cx, cy);
                if (disp == 180) m.postRotate(180, cx, cy);
            }
            camView.setTransform(m);
            final android.view.Surface pv = new android.view.Surface(st);
            final android.view.Surface rs = rec.getSurface();
            cm.openCamera(id, new android.hardware.camera2.CameraDevice.StateCallback() {
                public void onOpened(android.hardware.camera2.CameraDevice d) {
                    camDev = d;
                    try {
                        d.createCaptureSession(java.util.Arrays.asList(pv, rs), new android.hardware.camera2.CameraCaptureSession.StateCallback() {
                            public void onConfigured(android.hardware.camera2.CameraCaptureSession s) {
                                camSess = s;
                                try {
                                    android.hardware.camera2.CaptureRequest.Builder b = d.createCaptureRequest(android.hardware.camera2.CameraDevice.TEMPLATE_RECORD);
                                    b.addTarget(pv); b.addTarget(rs);
                                    s.setRepeatingRequest(b.build(), null, h);
                                    rec.start();
                                    recStart = System.currentTimeMillis();
                                    h.post(recTimer);
                                    toast("녹화를 시작했습니다. 감시는 그대로 계속됩니다. 다시 누르면 멈추고 저장합니다.");
                                } catch (Throwable e) { stopRec(false); toast("녹화를 시작하지 못했습니다."); }
                            }
                            public void onConfigureFailed(android.hardware.camera2.CameraCaptureSession s) { stopRec(false); toast("카메라 설정에 실패했습니다."); }
                        }, h);
                    } catch (Throwable e) { stopRec(false); toast("녹화를 시작하지 못했습니다."); }
                }
                public void onDisconnected(android.hardware.camera2.CameraDevice d) { stopRec(true); }
                public void onError(android.hardware.camera2.CameraDevice d, int err) { stopRec(false); toast("카메라를 열지 못했습니다(" + err + ")."); }
            }, h);
        } catch (Throwable e) { stopRec(false); toast("카메라를 열지 못했습니다."); }
    }

    final Runnable recTimer = new Runnable() {
        public void run() {
            if (!recording || recLabel == null) return;
            long s = (System.currentTimeMillis() - recStart) / 1000;
            recLabel.setText("● 녹화 " + s / 60 + ":" + String.format(Locale.ROOT, "%02d", s % 60));
            h.postDelayed(this, 1000);
        }
    };

    /** 녹화를 멈춘다. keep=true 면 찍힌 것을 저장, false 면 반쪽 파일을 지운다 */
    void stopRec(boolean keep) {
        boolean started = recStart > 0;
        h.removeCallbacks(recTimer);
        try { if (camSess != null) camSess.close(); } catch (Throwable ignored) { }
        camSess = null;
        boolean ok = false;
        try { if (rec != null && started) { rec.stop(); ok = true; } } catch (Throwable ignored) { }
        try { if (rec != null) rec.release(); } catch (Throwable ignored) { }
        rec = null;
        try { if (camDev != null) camDev.close(); } catch (Throwable ignored) { }
        camDev = null;
        try { if (recFd != null) recFd.close(); } catch (Throwable ignored) { }
        recFd = null;
        if (videoUri != null && !(keep && ok)) { try { getContentResolver().delete(videoUri, null, null); } catch (Throwable ignored) { } }
        if (keep && ok) toast("동영상을 저장했습니다(갤러리 › 시험감독레이더, " + (System.currentTimeMillis() - recStart) / 1000 + "초).");
        videoUri = null;
        recording = false; recStart = 0;
        if (camBox != null) { camBox.removeAllViews(); camBox.setVisibility(View.GONE); }
        camView = null; recLabel = null;
        if (btnEvid != null) { btnEvid.setText("📷\n화면 저장"); styleBtn(btnEvid, SKY, NAVY); }
    }

    void togglePatrol() {
        patrol = !patrol;
        prefs.edit().putBoolean("patrol", patrol).apply();
        new AlertDialog.Builder(this)
                .setTitle(patrol ? "복도 순회 모드" : "교실 고정 모드")
                .setMessage(patrol
                        ? "학생 입실 전에 복도를 끝까지 한 번 걸으며 기준을 다시 잡아 주세요.\n\n시험 중에는 반 앞마다 멈춰 '여기서 재기'를 누르세요. 새 기기마다 가장 센 반을 알려 드립니다."
                        : "교실 가운데에 태블릿을 두는 방식입니다. 그 교실에서 기준을 다시 잡아 주세요.")
                .setPositiveButton("기준 탭으로", (d, w) -> setPage(1))
                .setNegativeButton("나중에", null).show();
    }

    void setRoom(int r) {
        room = Math.max(1, Math.min(grade == 9 ? Math.max(1, places.size()) : 30, r));
        prefs.edit().putInt("room", room).apply();
        render(System.currentTimeMillis());
    }

    void ignore(Dev d) {
        // 한 줄로 묶인 기기(예: "삼성 기기 ×3")는 묶음 전체를 무시한다
        String g = groupKey(d);
        RoomBase igRoom = roomOf(ROOM_IGNORED);
        igRoom.t = System.currentTimeMillis();
        for (Dev o : devs.values()) if (groupKey(o).equals(g)) { addBase(o); igRoom.keys.add(o.key); }
        igRoom.keys.add(d.key);
        addBase(d);
        saveBaseline();
        Rec r = log.get(logKey(d));
        if (r != null) { r.ignored = true; saveLog(); }
        if (d.key.equals(findKey)) closeFinder();
    }

    void ackAll() {
        long now = System.currentTimeMillis();
        for (Dev d : devs.values()) if (isAlert(d, now)) acked.add(d.key);
        stopFlash();
    }

    /** 무시 등으로 기준에 새로 들어간 열쇠는 '직접 무시한 기기' 칸에 넣어 저장한다 */
    void saveBaseline() {
        HashSet<String> known = new HashSet<>();
        for (RoomBase rb : rooms.values()) known.addAll(rb.keys);
        long now = System.currentTimeMillis();
        for (String k : baseline) if (!known.contains(k)) { RoomBase ig = roomOf(ROOM_IGNORED); ig.keys.add(k); ig.t = now; baseSeen.put(k, now); }
        saveRooms();
    }

    void buzz(long[] pattern) {
        if (vib == null || !vib.hasVibrator()) return;
        vib.vibrate(VibrationEffect.createWaveform(pattern, -1));
    }

    void startFlash() {
        if (flash != null && flash.isRunning()) return;
        flash = ValueAnimator.ofObject(new ArgbEvaluator(), ORANGE, NAVY2);
        flash.setDuration(450);
        flash.setRepeatMode(ValueAnimator.REVERSE);
        flash.setRepeatCount(ValueAnimator.INFINITE);
        flash.addUpdateListener(a -> statusCard.setBackground(round((int) a.getAnimatedValue(), 18)));
        flash.start();
    }

    void stopFlash() {
        if (flash != null) flash.cancel();
        flash = null;
        if (statusCard != null) statusCard.setBackground(round(NAVY2, 18));
    }

    // ───────────────────────── 화면 그리기 ─────────────────────────

    LinearLayout statusCard;

    /**
     * 탐지·기록은 화면과 상관없이 매초 돈다(찾기 화면에 있어도 다른 신호의 기록·사라짐 판정이 멈추지 않게).
     * 찾기 화면에 있는 동안 새 '확인할 신호'가 생기면 진동 1번과 알림으로 알린다.
     */
    final HashSet<String> impSeen = new HashSet<>();

    void detect(long now) {
        collectStep(now);
        estimateLoc(now);
        for (Dev d : devs.values()) {
            if (mode == MODE_WATCH) {
                Rec rr = log.get(logKey(d));
                if (rr != null) {
                    if (isGone(d, now)) {
                        if (rr.goneAt == 0) { rr.goneAt = d.lastSeen; rr.goneKind = goneKind(d); rr.goneLast = d.ema; }
                    } else if (rr.goneAt > 0) { rr.goneAt = 0; rr.flick++; } // 끊겼다가 다시 잡힘
                    rr.cur = d;
                }
            }
            if (isAlert(d, now)) {
                logAlert(d, now);
                if (important(d, now) && findKey != null && !d.key.equals(findKey) && !zoneQuiet(now) && impSeen.add(d.key)) {
                    buzz(new long[]{0, 120});
                    toast("다른 확인할 신호가 생겼습니다: " + plainTitle(d));
                }
            } else if (baseline.contains(d.key) && now - d.lastSeen < 5000) {
                // 기준 기기가 다시 보이면 '마지막으로 본 날'을 갱신해 30일 정리에서 살린다
                baseSeen(d.key, now);
            }
        }
    }

    void render(long now) {
        if (ledgerDirty && now - ledgerSavedAt > 60_000) saveLedger();
        if (findKey != null) { renderFinder(now); return; }
        if (page == 1) renderBasePane(now);
        if (page == 2) logText.setText(summary());
        List<Dev> alerts = new ArrayList<>();
        int baseSeen = 0;
        for (Dev d : devs.values()) {
            if (isAlert(d, now)) alerts.add(d);
            else if (baseline.contains(d.key) && now - d.lastSeen < GONE_MS) baseSeen++;
        }
        // '가까이 오래 있음' → 휴대폰 → 이어폰·시계 → 나머지 순, 같은 칸 안에서는 센 순
        alerts.sort((a, b) -> priorityCmp(a, b, now));
        Map<String, Integer> gCount = new HashMap<>();
        List<Dev> shown = new ArrayList<>();
        // 묶음은 화면 정리에만 쓴다. 확인함·알림은 기기(주소)마다 따로 센다(같은 종류의 두 번째 학생 폰을 놓치지 않게).
        Map<String, Integer> repAt = new HashMap<>();
        for (Dev d : alerts) {
            String g = groupKey(d);
            Integer c = gCount.get(g);
            if (c == null) { gCount.put(g, 1); repAt.put(g, shown.size()); shown.add(d); }
            else {
                gCount.put(g, c + 1);
                // 이 기기가 확인할 신호인데 대표가 확인할 신호가 아니거나, 대표는 확인했고 이 기기는 아직이면 이 기기를 카드에 보인다
                int at = repAt.get(g);
                Dev rp = shown.get(at);
                if (important(d, now) && (!important(rp, now) || (acked.contains(rp.key) && !acked.contains(d.key)))) shown.set(at, d);
            }
        }
        groupN.clear(); groupN.putAll(gCount);
        // 화면이 정신없지 않게: '확인할 신호'(개인 기기로 보이고 20초 넘게 머묾, 또는 가까이 오래 있음)만 위에 보이고 깜빡인다.
        // 나머지 새 신호(멀거나 잠깐 스친 것)는 '그 밖의 새 신호'로 접는다.
        List<Dev> imp = new ArrayList<>(), rest = new ArrayList<>();
        for (Dev d : shown) (important(d, now) ? imp : rest).add(d);
        // 카드는 한 번 뜨면 1분 동안 자리를 지킨다(신호가 문턱을 넘나들 때마다 카드가 사라졌다 생기며 화면이 밀려
        // 다른 버튼을 누르게 되던 문제, 2026-11-30 사용자). 그동안 안 잡히면 '잠시 안 잡힘'으로 흐리게 보인다.
        // 괜찮음·이번만 무시로 뺀 것(면제)은 바로 내린다.
        HashSet<String> impGk = new HashSet<>();
        for (Dev d : imp) { impGk.add(groupKey(d)); cardHold.put(groupKey(d), now); }
        if (mode == MODE_WATCH) {
            java.util.Iterator<Map.Entry<String, Long>> hi = cardHold.entrySet().iterator();
            while (hi.hasNext()) {
                Map.Entry<String, Long> e = hi.next();
                if (impGk.contains(e.getKey())) continue;
                CardH ch = cards.get(e.getKey());
                Dev hd = ch == null ? null : ch.cur;
                if (now - e.getValue() > CARD_HOLD_MS || hd == null || devs.get(hd.key) != hd || exempt(hd)) { hi.remove(); continue; }
                imp.add(hd);
                impGk.add(e.getKey());
            }
        } else cardHold.clear();
        // 카드로 떠 있는 묶음은 아래 '그 밖의 새 신호'에 또 보이지 않게
        for (java.util.Iterator<Dev> ri = rest.iterator(); ri.hasNext(); ) if (impGk.contains(groupKey(ri.next()))) ri.remove();
        // 확인 안 한 '확인할 신호' 기기(묶음 대표가 아니어도 센다)
        List<Dev> impAll = new ArrayList<>();
        unackedG.clear();
        for (Dev d : alerts) if (important(d, now) && !acked.contains(d.key)) { impAll.add(d); unackedG.add(groupKey(d)); }
        int unacked = impAll.size();

        // 검색 상태: 블루투스는 평소 1초에도 여러 번 들어온다. 와이파이는 제한 때문에 느리다.
        BluetoothAdapter adH = btAdapter();
        boolean btOn = adH != null && adH.isEnabled();
        // 검색 실패·꺼짐만 '멈춤'으로 본다. 수신이 잠시 없는 건 조용한 곳일 수 있어 '최근 수신 없음'으로 따로 표시.
        boolean bleRunning = btOn && bleFail == 0 && ble != null;
        boolean bleQuiet = bleRunning && now - lastBleResult >= 20_000;
        boolean bleOk = bleRunning;
        long wifiLimitMs = (Build.VERSION.SDK_INT == 28 || wifiThrottled) ? 90_000 : 30_000;
        boolean wifiOk = wifi != null && wifi.isWifiEnabled() && lastWifiFresh > 0 && now - lastWifiFresh < wifiLimitMs;
        healthy = bleOk && wifiOk;

        if (mode == MODE_BASELINE) {
            if (patrol) {
                long el = (now - baselineStart) / 1000;
                status.setText("기준 잡는 중 · " + el + "초째");
                statusSub.setText("복도를 끝까지 천천히 걸어 주세요. 지금까지 신호 " + baseCount() + "개를 기억했습니다."
                        + (el < 60 ? " (최소 1분)" : " 다 걸었으면 '기준 잡기 끝'을 누르세요."));
            } else {
                long left = Math.max(0, (baselineEnd - now + 999) / 1000);
                status.setText("기준 잡는 중 · " + left + "초");
                statusSub.setText("이 교실에서 보이는 신호 " + baseCount() + "개를 기억하고 있습니다. 태블릿을 교실 가운데쯤 두세요.");
            }
            status.setTextColor(LIME);
            stopFlash();
        } else if (mode == MODE_WATCH) {
            if (imp.isEmpty()) {
                // 아무것도 안 잡힌 것과 '기기가 없다'는 다르다: 검색이 멈췄으면 그렇다고 말한다
                status.setText(healthy ? "확인할 신호 없음" : "검색 멈춤 · 확인 필요");
                status.setTextColor(healthy ? LIME : ORANGE);
                statusSub.setText(!healthy ? "검색이 제대로 안 되고 있어 결과를 믿으면 안 됩니다. 아래 상태줄을 보세요."
                        : rest.isEmpty() ? "지금은 새 신호가 안 보입니다. 전원이나 무선을 끈 기기는 잡히지 않습니다."
                        : "멀거나 잠깐 잡힌 새 신호 " + rest.size() + "개는 아래에 접어 두었습니다. 신경 쓰지 않으셔도 됩니다.");
                stopFlash();
            } else {
                int phones = 0;
                for (Dev d : imp) if (d.phoneLike) phones++;
                status.setText("확인할 신호 " + imp.size() + "개" + (phones > 0 ? " · 휴대폰 의심 " + phones : ""));
                status.setTextColor(WHITE);
                statusSub.setText(patrol ? "반 앞에 멈춰 '여기서 재기'를 누르면, 잰 곳 중 어디가 강한지 알려 드립니다."
                        : unacked > 0 ? "목록에서 눌러 거리를 보며 찾으세요." : "확인함. 새로 생기면 다시 깜빡입니다.");
                if (unacked > 0) {
                    startFlash();
                    notifyNew(impAll, now);
                } else stopFlash();
            }
        } else {
            status.setText(baseline.isEmpty() ? "준비" : "멈춤");
            status.setTextColor(WHITE);
            statusSub.setText(baseline.isEmpty() ? "① 빈 교실에서 '기준 잡기'를 누르세요." : "'감시 시작'을 누르면 새 기기를 찾기 시작합니다.");
            stopFlash();
        }
        btnAck.setVisibility(mode == MODE_WATCH && unacked > 0 ? View.VISIBLE : View.GONE);
        btnClearAll.setVisibility(mode == MODE_WATCH && shown.size() >= 2 ? View.VISIBLE : View.GONE);
        if (mode == MODE_BASELINE && patrol) {
            boolean ok = now - baselineStart >= 60_000;
            btnBase.setText(ok ? "기준 잡기 끝" : "걷는 중… (1분 뒤 끝내기)");
            btnBase.setEnabled(ok);
            styleBtn(btnBase, ok ? ORANGE : NAVY2, WHITE);
        } else {
            btnBase.setText(patrol ? "① 기준 잡기 (복도 한 바퀴)" : "① 기준 잡기 (이 교실, 1분)");
            btnBase.setEnabled(mode != MODE_BASELINE);
            styleBtn(btnBase, NAVY2, WHITE);
        }
        // 감시 중이면 시작 칸은 '감시 중'으로 흐리게, 멈춤 칸은 진하게. 멈춰 있으면 반대.
        boolean watching = mode == MODE_WATCH;
        btnWatch.setText(watching ? "●\n감시 중" : "▶\n감시 시작");
        styleBtn(btnWatch, watching ? NAVY2 : LIME, watching ? LIME : NAVY);
        if (watching) btnWatch.setBackground(round(NAVY2, 14, LIME));
        styleBtn(btnStopW, watching ? ORANGE : NAVY2, watching ? WHITE : DIM);
        if (!watching) btnStopW.setBackground(round(NAVY2, 14, ORANGE));
        btnStopW.setEnabled(watching);
        btnWatch.setEnabled(!watching);
        btnRange.setText(wide ? "경고 범위: 넓게" : "경고 범위: 교실 안");
        btnPatrol.setText(patrol ? "복도 순회 모드 켜짐 (누르면 교실 고정으로)" : "복도 순회 모드로 바꾸기");
        styleBtn(btnPatrol, patrol ? SKY : NAVY2, patrol ? NAVY : WHITE);
        btnRange.setVisibility(patrol ? View.GONE : View.VISIBLE);
        patrolBox.setVisibility(patrol ? View.VISIBLE : View.GONE);
        if (patrol) {
            // 자동으로 넘긴 반은 '다음 잴 곳'일 뿐, 실제 위치는 재기를 눌러야 확정된다
            // 아직 한 번도 안 쟀으면 '고른 곳', 재고 나서 자동으로 다음 반으로 넘어갔을 때만 '다음 잴 곳'(2026-12-06 사용자: 헷갈림)
            String here = roomName(loc()) + (grade == 9 ? "" : " 앞");
            roomText.setText(confirmedLoc == 0 ? "고른 곳: " + here : loc() != confirmedLoc ? "다음 잴 곳: " + here : "지금 여기: " + here);
            styleGradeButtons(gradeBtns);
            styleClassButtons(classBtns, classRow);
            if (measuring) {
                btnMeasure.setText("재는 중 " + (now - measureStart) / 1000 + "초 · 가만히 서 계세요 (5~15초)");
                btnMeasure.setEnabled(false);
                styleBtn(btnMeasure, LIME, NAVY);
            } else {
                boolean w8 = mode == MODE_WATCH;
                btnMeasure.setText(w8 ? "이 반 앞에서 재기 (어느 반인지 찾기)" : "감시를 시작하면 쓸 수 있습니다");
                btnMeasure.setEnabled(true);
                styleBtn(btnMeasure, w8 ? SKY : NAVY2, w8 ? NAVY : DIM);
            }
            // 순회 칸에는 '언제 누르는지'만 짧게(신호 내용은 아래 카드에)
            // 위치 추정 줄은 뺌: 시험날엔 학교 공유기가 꺼져 늘 '불확실'이라 헷갈리기만 함(2026-12-06 사용자)
            topText.setText((imp.isEmpty() ? "확인할 신호가 없으면 누르지 않아도 됩니다."
                    : "확인할 신호가 있을 때 반 앞마다 눌러 어느 반인지 찾습니다."));
            topText.setTextColor(DIM);
        }

        baseInfo.setText("● 블루투스 " + (!btOn ? "꺼짐" : bleFail != 0 ? "검색 실패(재시작 중)" : !bleRunning ? "멈춤" : bleQuiet ? "검색 중·최근 수신 없음" : "정상")
                + "   ● 와이파이 " + (wifiOk ? "정상 (" + (now - lastWifiFresh) / 1000 + "초 전 갱신)" : wifi != null && !wifi.isWifiEnabled() ? "꺼짐" : "늦음")
                + "   · 기준 " + splitCount(baseline));
        baseInfo.setTextColor(healthy ? LIME : ORANGE);
        String t = "";
        if (Build.VERSION.SDK_INT >= 29 && wifiThrottled && now - lastWifiScanOk > 40_000)
            t = "와이파이 검색이 느립니다. 설정 → 개발자 옵션 → 'Wi-Fi 스캔 쓰로틀링'(Wi-Fi 검색 제한)을 끄면 4초마다 갱신됩니다.";
        else if (lastWifiResult > 0 && now - lastWifiResult > 60_000)
            t = "1분 넘게 와이파이 결과가 없습니다. 와이파이 스위치와 위치가 켜져 있는지 보세요.";
        tip.setText(t);
        tip.setVisibility(t.isEmpty() ? View.GONE : View.VISIBLE);

        list.removeAllViews();
        int[] tc = new int[6];
        for (Dev d : imp) tc[kindTab(d)]++;
        String[] tn = {"전체", "와이파이", "핫스팟", "휴대폰", "이어폰", "블루투스 기타"};
        int[] tcol = {WHITE, SKY, SKY, LIME, LIME, LIME};
        for (int ti = 0; ti < 6; ti++) {
            tabBtns[ti].setText(ti == 0 ? tn[0] + " " + imp.size() : tn[ti] + " " + tc[ti]);
            styleBtn(tabBtns[ti], tab == ti ? tcol[ti] : NAVY2, tab == ti ? NAVY : tcol[ti]);
        }
        if (imp.isEmpty()) list.addView(label("  확인할 신호가 없습니다.", 15, LIME, true));
        syncCards(imp, now);
        // 그 밖의 새 신호: 멀거나 잠깐 잡힌 것(접어 둠)
        List<Dev> restT = new ArrayList<>();
        for (Dev d : rest) if (inTab(d)) restT.add(d);
        // 펼친 목록의 줄이 늘거나 줄면 화면이 밀리니, 그 순간의 누름도 잠깐 막는다
        StringBuilder sig = new StringBuilder();
        if (showRest) for (Dev d : restT) sig.append(d.key).append(',');
        if (!sig.toString().equals(restSig)) { restSig = sig.toString(); cardsMovedAt = now; }
        if (!restT.isEmpty()) {
            list.addView(foldHeader("그 밖의 새 신호 " + restT.size() + "개", "멀거나 잠깐 잡힌 것 · 가까이 오래 머물면 위로 올라옵니다", showRest, WHITE,
                    v -> { showRest = !showRest; render(System.currentTimeMillis()); }));
            if (showRest) {
                ArrayList<View> ts = new ArrayList<>();
                List<Dev> ord = new ArrayList<>(restT);
                for (Dev d : ord) ts.add(restTile(d, now, gCount.get(groupKey(d))));
                LinearLayout gb = new LinearLayout(this); gb.setOrientation(LinearLayout.VERTICAL);
                layKinds(gb, ord, ts); // 종류별 묶음(종류 안 순서는 그대로)
                list.addView(gb);
            }
        }
        // ── 확인 필요(경고 아님): 접어 두고 한 줄로 ──
        List<Dev> checks = new ArrayList<>();
        for (Dev d : devs.values()) if (isCheck(d, now) && inTab(d)) checks.add(d);
        checks.sort((a, b) -> priorityCmp(a, b, now));
        if (!checks.isEmpty()) {
            int stars = 0;
            for (Dev d : checks) if (nearStay(d, now)) stars++;
            list.addView(foldHeader("확인 필요 " + checks.size() + "개" + (stars > 0 ? " · ★ 먼저 볼 것 " + stars + "개" : ""),
                    "경고 아님 · ★ 붙은 것(가까이 오래 있음)만 먼저 보세요", showUnknown, SKY,
                    v -> { showUnknown = !showUnknown; render(System.currentTimeMillis()); }));
            // 접혀 있어도 ★ 붙은 것은 보여 준다(놓치지 않게)
            ArrayList<View> cts = new ArrayList<>();
            List<Dev> cord = new ArrayList<>();
            for (Dev d : checks) if (showUnknown || nearStay(d, now)) cord.add(d);
            for (Dev d : cord) cts.add(restTile(d, now, 1));
            if (!cts.isEmpty()) { LinearLayout cb = new LinearLayout(this); cb.setOrientation(LinearLayout.VERTICAL); layKinds(cb, cord, cts); list.addView(cb); }
        }
        // ── 사라진 신호: 감시 중 잡혔다가 끊긴 새 신호(감독관이 다가가자 끈 경우 등) ──
        List<Rec> goneList = new ArrayList<>();
        final Map<Rec, String> goneKey = new HashMap<>();
        for (Map.Entry<String, Rec> en : log.entrySet()) {
            Rec r = en.getValue();
            if (r.goneAt > 0 && now - r.goneAt < 30 * 60_000L && !r.ignored) {
                // 고정 주소 와이파이(공유기)가 약해서 들락날락한 것은 학생 기기가 아니니 목록에 올리지 않는다(2026-12-06 사용자)
                if (r.wifi && !randomKey(en.getKey())) continue;
                if (tab != 0 && recTab(r, en.getKey()) != tab) continue;
                goneList.add(r); goneKey.put(r, en.getKey());
            }
        }
        goneList.sort((a, b) -> Long.compare(b.goneAt, a.goneAt));
        if (!goneList.isEmpty()) {
            int off = 0;
            for (Rec r : goneList) if (r.goneKind == 1 && r.flick < 2) off++;
            list.addView(foldHeader("사라진 신호 " + goneList.size() + "개" + (off > 0 ? " · 끈 것 같음 " + off + "개" : ""),
                    "잡혔다가 끊김 · 끊긴 모양으로 '끈 듯/멀어진 듯'을 구분", showGone || off > 0, ORANGE,
                    v -> { showGone = !showGone; render(System.currentTimeMillis()); }));
            // '끈 것 같음'이 있으면 펼쳐서 보여 준다(놓치지 않게)
            if (showGone || off > 0) {
                ArrayList<View> gts = new ArrayList<>();
                List<Rec> gord = new ArrayList<>();
                for (Rec r : goneList) if (showGone || (r.goneKind == 1 && r.flick < 2)) gord.add(r);
                gord.sort((x, y) -> Boolean.compare(!x.wifi, !y.wifi)); // 와이파이 먼저
                for (Rec r : gord) {
                    boolean likelyOff = r.goneKind == 1 && r.flick < 2;
                    LinearLayout g = new LinearLayout(this);
                    g.setOrientation(LinearLayout.VERTICAL);
                    g.setPadding(dp(10), dp(8), dp(10), dp(8));
                    g.setBackground(round(r.wifi ? WIFI_BG : BLE_BG, 14, likelyOff ? ORANGE : r.wifi ? SKY : LIME));
                    g.setAlpha(likelyOff ? 1f : 0.75f);
                    g.addView(tileLine((r.wifi ? "와이파이" : "블루투스") + " · 사라짐", 12, r.wifi ? SKY : LIME, true, 1));
                    g.addView(tileLine(likelyOff ? "끈 것 같음" : r.goneKind == 2 ? "멀어진 것 같음" : "끊김", 15, likelyOff ? ORANGE : WHITE, true, 1));
                    g.addView(tileLine(r.name, 13, WHITE, true, 2), new LinearLayout.LayoutParams(-1, 0, 1));
                    g.addView(tileLine(hm(r.goneAt) + "에 끊김" + (r.room > 0 ? " · " + roomName(r.room) : ""), 12, DIM, false, 1));
                    g.addView(tileLine("누르면 괜찮음·빼기", 11, DIM, false, 1));
                    final Rec rr = r;
                    final String rk = goneKey.get(r);
                    g.setOnClickListener(v -> { if (!justMoved()) handleGone(rr, rk); });
                    gts.add(g);
                }
                LinearLayout gb = new LinearLayout(this); gb.setOrientation(LinearLayout.VERTICAL);
                layGrid(gb, gts);
                list.addView(gb);
            }
        }
    }

    /** 큰 숫자 + 작은 '신호 세기' 글자(숫자가 거리로 오해되지 않게, 2026-11-30 사용자) */
    static CharSequence sigText(int sc) {
        android.text.SpannableString t = new android.text.SpannableString(sc + " 신호 세기");
        int n = String.valueOf(sc).length();
        t.setSpan(new android.text.style.RelativeSizeSpan(0.42f), n, t.length(), 0);
        return t;
    }

    /** 칸 안의 한 줄(넘치면 … 으로 줄임) */
    TextView tileLine(String t, int sp, int color, boolean bold, int lines) {
        TextView v = label(t, sp, color, bold);
        v.setMaxLines(lines);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        return v;
    }

    /** 칸 제목: 이름 있는 기기는 이름(예: Galaxy Buds2 Pro), 없으면 사람 말 종류 */
    static String tileTitle(Dev d) {
        if (d.wifi) return d.name;
        return d.named ? d.name : plainTitle(d);
    }

    boolean showGone = false, showRest = false;

    /** 교실 무선 영상 공유기 이름(사용자 학교: NEXI). 와이파이·블루투스 모두 이름으로 본다. */
    static boolean isDisplaySharer(Dev d) {
        return d.name != null && d.name.trim().toUpperCase(Locale.ROOT).startsWith("NEXI");
    }

    /** 사라진 신호의 '괜찮음': 아직 기기 정보가 남아 있으면 일반 처리와 같고, 없으면 등록/빼기만 */
    void handleGone(Rec r, String logKey) {
        Dev d = r.cur;
        if (d == null && logKey != null) d = devs.get(logKey);
        if (d != null) { handle(d); r.ignored = true; saveLog(); render(System.currentTimeMillis()); return; }
        final boolean wifiKey = logKey != null && logKey.startsWith("W:");
        List<String> items = new ArrayList<>();
        if (wifiKey) items.add("학교 장비로 등록 (우리 학교·아래층 학교 공유기 등, 다음부터 경고 안 함)");
        items.add("목록에서만 빼기");
        items.add("취소");
        new AlertDialog.Builder(this).setTitle(r.name)
                .setItems(items.toArray(new String[0]), (dl, w0) -> {
                    int w = wifiKey ? w0 : w0 + 1;
                    if (w == 0) {
                        RoomBase sc = roomOf(ROOM_SCHOOL);
                        sc.t = System.currentTimeMillis();
                        sc.keys.add(logKey);
                        labels.put(logKey, r.name);
                        rebuildBaseline(); saveRooms(); saveLabels();
                        toast("'" + r.name + "' 학교 장비로 등록했습니다.");
                    }
                    if (w <= 1) { r.ignored = true; saveLog(); render(System.currentTimeMillis()); }
                }).show();
    }

    /** '확인할 신호': 가까이 오래 있음(★), 또는 휴대폰·이어폰·워치로 보이며 20초 넘게 머물고 어느 정도 센 것 */
    final HashMap<String, Long> impHold = new HashMap<>();
    /** 띄엄띄엄 신호를 내는 기기(귀에 꽂은 이어폰·주머니 속 폰)가 반투명↔진하게 깜빡이지 않게, 한 번 중요하면 1분 유지(20초 안 보이면 풂) */
    boolean important(Dev d, long now) {
        boolean r = importantRaw(d, now);
        if (r) { impHold.put(d.key, now + 60_000); return true; }
        Long h = impHold.get(d.key);
        return h != null && now < h && now - d.lastSeen < 20_000;
    }

    boolean importantRaw(Dev d, long now) {
        if (isPc(d)) return false; // 노트북·PC 는 '먼저 볼 것'에도 올리지 않는다(2026-12-10)
        if (nearStay(d, now) || (!d.wifi && noise(d) && closeAndStaying(d, now))) return true;
        if (!present(d, now)) return false;
        double med = recentMed(d, now);
        // 매우 강한 새 신호(약 1~2m)는 바로: 최근 5초 중 2초 이상 -65dBm 이상
        if (!d.wifi && med >= -65 && secsIn(d, now, 5) >= 2) return true;
        boolean personal = d.wifi ? d.phoneLike : d.rank >= 2;
        // 휴대폰·이어폰·워치(로 보이는 것)는 -82부터, 종류 모르는 것은 -70부터(TV·비콘·PC 류는 제외)
        if (isEarphone(d)) return true; // 이어폰은 멀어도 확인할 신호로
        if (personal) return med >= (patrol ? -82 : -75);
        return !d.wifi && d.rank == 1 && med >= -70;
    }

    /** 먼저 볼 것: 약 3m 안(블루투스 -65·와이파이 -60dBm 이상)으로 1분 넘게 계속 잡힘 */
    static boolean nearStay(Dev d, long now) {
        // '처음 본 뒤 흐른 시간'이 아니라 '최근 60초 중 실제로 잡힌 초'로 판단한다(사라졌다 돌아온 것과 구별)
        return recentMed(d, now) >= (d.wifi ? -60 : -65) && stayLong(d, now) && now - d.lastSeen < 10_000;
    }

    /** 최근 win초 동안 실제로 잡힌 서로 다른 초의 수 */
    static int secsIn(Dev d, long now, int win) {
        long from = now / 1000 - win + 1;
        int n = 0;
        for (long s : d.seenSecs) if (s >= from) n++;
        return n;
    }

    /** 지금 있다: 블루투스는 최근 5초 중 3초 이상 잡힘, 와이파이는 최근 검색에 나옴 */
    boolean present(Dev d, long now) {
        if (d.wifi) return !isGone(d, now);
        return secsIn(d, now, 5) >= 3;
    }

    /** 오래 머묾: 블루투스는 최근 60초 중 30초 이상, 와이파이는 최근 60초 안 새 검색 3번 이상 */
    static boolean stayLong(Dev d, long now) {
        if (!d.wifi) return secsIn(d, now, 60) >= 30;
        int n = 0;
        for (double[] p : d.hist) if (now - p[0] <= 60_000) n++;
        return n >= 3;
    }

    /** 최근 5초 원본 값의 중앙값(블루투스). 와이파이는 다듬은 값 */
    static double recentMed(Dev d, long now) {
        if (d.wifi) return d.ema;
        ArrayList<Integer> v = new ArrayList<>();
        for (long[] s : d.raw) if (now - s[0] <= 5000) v.add((int) s[1]);
        if (v.isEmpty()) return d.ema;
        Collections.sort(v);
        return v.get(v.size() / 2);
    }

    static int prio(Dev d, long now) {
        int r = d.wifi ? (d.phoneLike ? 3 : 2) : d.rank;
        return (nearStay(d, now) ? 10 : 0) + r;
    }

    static int priorityCmp(Dev a, Dev b, long now) {
        int pa = prio(a, now), pb = prio(b, now);
        return pa != pb ? Integer.compare(pb, pa) : Double.compare(b.ema, a.ema);
    }

    /**
     * 끊긴 모양 판정.
     * 끈 듯: 끊기기 직전 세기가 잡히는 한계보다 12dB 넘게 강했고, 그 전 6초 동안 크게 약해지지 않았다.
     * 멀어진 듯: 직전 세기가 한계 근처(8dB 안)이거나, 6초 동안 6dB 넘게 약해지고 있었다.
     */
    int goneKind(Dev d) {
        // 순회 중 마지막으로 잡힌 뒤 감독관이 다른 반으로 옮겼으면 거리 때문일 가능성이 크다
        if (patrol && d.lastLoc != 0 && confirmedLoc != 0 && d.lastLoc != confirmedLoc) return 3;
        double lim = d.wifi ? wifiLimit() : bleLimit();
        double last = d.ema;
        double prevMax = last;
        for (double[] p : d.hist) if (d.lastSeen - p[0] <= 6000) prevMax = Math.max(prevMax, p[1]);
        double drop = prevMax - last;
        if (last - lim < 8 || drop > 6) return 2;
        // 와이파이는 갱신이 느려 걷기만 해도 '갑자기'처럼 보일 수 있어 더 엄격하게(한계보다 18dB 이상 강했을 때만)
        if (last - lim >= (d.wifi ? 18 : 12) && drop <= 4) return 1;
        return 0;
    }

    static String goneWord(Rec r) {
        if (r.flick >= 2) return "끊겼다 잡혔다 " + r.flick + "번 · 경계 거리(멀어서 그럴 가능성)";
        if (r.goneKind == 1) return "세게 잡히다 갑자기 끊김 · 끈 것 같음";
        if (r.goneKind == 2) return "약해지다 끊김 · 멀어진 것 같음";
        if (r.goneKind == 3) return "감독관이 다른 반으로 옮긴 뒤 끊김 · 거리 때문일 가능성";
        return "끊김 · 이유 불분명";
    }

    /** 접는 칸 머리: "확인 필요 3개  ▼ 펼치기" + 한 줄 설명 */
    View foldHeader(String title, String sub, boolean open, int color, View.OnClickListener click) {
        LinearLayout h = new LinearLayout(this);
        h.setOrientation(LinearLayout.VERTICAL);
        h.setPadding(dp(14), dp(12), dp(14), dp(12));
        h.setBackground(round(NAVY, 12, color));
        h.addView(label(title + (open ? "   ▲ 접기" : "   ▼ 펼치기"), 16, color, true));
        h.addView(label(sub, 13, DIM, false));
        h.setOnClickListener(click);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(14);
        lp.bottomMargin = dp(8);
        h.setLayoutParams(lp);
        return h;
    }

    View section(String title, int color) {
        TextView t = label(title, 16, color, true);
        t.setPadding(dp(4), dp(14), 0, dp(8));
        return t;
    }

    /** 사람 말로 된 기기 이름: "휴대폰 의심 · 안드로이드", "이어폰 (에어팟 등)", "휴대폰 핫스팟 'Galaxy A34'" */
    static String plainTitle(Dev d) {
        if (d.wifi) return d.kind != null && d.kind.startsWith("스쿨넷") ? "스쿨넷 '" + d.name + "'"
                : d.phoneLike ? "휴대폰 핫스팟 '" + d.name + "'" : "와이파이 '" + d.name + "'";
        String base;
        if (d.rank == 3) base = "휴대폰 의심";
        else if ("이어폰".equals(d.typeShort)) base = "무선 이어폰 의심";
        else if ("시계·밴드".equals(d.typeShort)) base = "스마트워치·밴드 의심";
        else if (d.typeShort != null) base = d.typeShort;
        else base = "종류 모를 블루투스 기기";
        String extra = d.named ? " '" + d.name + "'" : d.typeShort != null && !base.contains(d.typeShort) ? "" : "";
        String maker = maker(d.manu);
        if (!d.named && maker != null && !base.contains(maker)) extra = " · " + maker;
        if (!d.named && "애플 기기".equals(d.typeShort)) { base = "애플 기기 (아이폰 가능성)"; extra = ""; }
        if (!d.named && "구글 신호".equals(d.typeShort)) { base = "구글 서비스 신호 (안드로이드 기기 가능성)"; extra = ""; }
        if (!d.named && "찾기 신호".equals(d.typeShort)) { base = "분실물 찾기 신호 (폰·이어폰·태그 중)"; extra = ""; }
        if (!d.named && "삼성 기기".equals(d.typeShort)) { base = "삼성 휴대폰·이어폰·워치 중 하나"; extra = ""; }
        return base + extra;
    }

    /** 거리에 맞춘 '할 일' 한 줄 */
    String todo(Dev d, double m) {
        if (m < 2) return "할 일: 아주 가깝습니다. 주변 자리·가방을 보세요. 감독관 본인 기기면 '⋯'에서 이번만 무시.";
        if (m < 8) return "할 일: '찾기'를 누르고, 같은 자세로 한 걸음씩 옮기며 멈춰서 숫자를 비교하세요.";
        return patrol ? "할 일: 멀리 있습니다. 반 앞마다 '여기서 재기'를 눌러 어느 반인지 먼저 찾으세요."
                : "할 일: 멀리 있습니다(복도·옆 반일 수 있음). 가까워지면 다시 알려 드립니다.";
    }

    LinearLayout cardBox;
    final HashSet<String> unackedG = new HashSet<>();         // 확인 안 한 확인할 신호가 남아 있는 묶음(카드 색)
    final HashMap<String, Integer> groupN = new HashMap<>();  // 묶음마다 지금 잡힌 기기 수
    final java.util.LinkedHashMap<String, CardH> cards = new java.util.LinkedHashMap<>();

    static class CardH {
        LinearLayout root; TextView badge, title, big, small, verdict, todo; Dev cur;
    }

    /** 카드 목록 맞추기: 없어진 것만 빼고, 새것은 아래에 붙이고, 나머지는 숫자만 바꾼다 */
    static final long CARD_HOLD_MS = 60_000;
    final HashMap<String, Long> cardHold = new HashMap<>(); // 묶음 → 마지막으로 '확인할 신호'였던 때
    long cardsMovedAt = 0;
    String restSig = "";                                  // 카드가 생기거나 빠져 화면이 움직인 때

    /** 화면이 막 움직였으면(0.7초 안) 누름을 무시한다 — 밀린 자리의 다른 버튼이 눌리지 않게 */
    boolean justMoved() { return System.currentTimeMillis() - cardsMovedAt < 700; }

    // ── 기기 칸(네모): 한 줄에 4~5개, 와이파이(파랑)가 항상 왼쪽 먼저, 블루투스(초록)는 그 뒤 (2026-11-30 사용자) ──
    static final int WIFI_BG = 0xFF13294B, BLE_BG = 0xFF1C3312; // 칸 바탕(와이파이 짙은 파랑, 블루투스 짙은 초록)
    /** 블루투스는 종류마다 색을 달리한다(2026-12-10 사용자: 애플·구글·이어폰이 구분이 안 간다). {바탕, 글자·테두리} */
    static int[] kindCol(Dev d) {
        if (d.wifi) return new int[]{WIFI_BG, SKY};
        String t = d.typeShort == null ? "" : d.typeShort;
        switch (t) {
            case "이어폰": return new int[]{0xFF3B1240, 0xFFF472B6};      // 분홍
            case "휴대폰": case "태블릿": return new int[]{0xFF3F1111, 0xFFF87171}; // 빨강
            case "애플 기기": return new int[]{0xFF2A2350, 0xFFC4B5FD};   // 연보라
            case "구글 신호": case "찾기 신호": return new int[]{0xFF3A2E0A, 0xFFFACC15}; // 노랑
            case "삼성 기기": return new int[]{0xFF0B3340, 0xFF22D3EE};   // 청록
            default: return new int[]{BLE_BG, LIME};                     // 그 밖(워치·PC·TV 등) 초록
        }
    }
    final HashMap<String, Integer> cardSeq = new HashMap<>();   // 칸이 처음 생긴 순서(같은 종류 안에서 자리 고정)
    int cardSeqNext = 0;
    String gridSig = "";

    /** 화면 너비에 맞춘 한 줄 칸 수: 태블릿 4~5개, 휴대폰 2~3개 */
    int gridCols() {
        int w = getResources().getConfiguration().screenWidthDp;
        return Math.max(2, Math.min(5, w / 180));
    }

    /** 정사각형에 가깝게: (화면 너비 - 여백) / 칸 수 */
    int tileSidePx() {
        int w = getResources().getDisplayMetrics().widthPixels - dp(32);
        int c = gridCols();
        return (w - dp(8) * (c - 1)) / c;
    }

    /** 칸들을 줄(가로 LinearLayout)로 나눠 넣는다. 빈자리는 빈 칸으로 채워 크기를 맞춘다. */
    // ── 종류별 묶음(2026-12-10 사용자): 와이파이 쭉 → 선 → 블루투스 종류별로 ──
    static final String[] KIND_NAMES = {"와이파이", "휴대폰·태블릿", "무선 이어폰", "애플 기기", "구글 신호", "삼성 기기", "그 밖 블루투스"};
    static int kindIdx(Dev d) {
        if (d.wifi) return 0;
        String t = d.typeShort == null ? "" : d.typeShort;
        switch (t) {
            case "휴대폰": case "태블릿": return 1;
            case "이어폰": return 2;
            case "애플 기기": return 3;
            case "구글 신호": case "찾기 신호": return 4;
            case "삼성 기기": return 5;
            default: return 6;
        }
    }

    /** ds 와 tiles 는 같은 순서. 종류 순으로 묶어(종류 안 순서는 그대로) 묶음마다 선·제목을 단다 */
    void layKinds(LinearLayout box, List<Dev> ds, List<View> tiles) {
        box.removeAllViews();
        List<Integer> ix = new ArrayList<>();
        for (int i = 0; i < ds.size(); i++) ix.add(i);
        ix.sort((a, b) -> Integer.compare(kindIdx(ds.get(a)), kindIdx(ds.get(b))));
        int i = 0;
        while (i < ix.size()) {
            int k = kindIdx(ds.get(ix.get(i)));
            List<View> grp = new ArrayList<>();
            int col = kindCol(ds.get(ix.get(i)))[1];
            while (i < ix.size() && kindIdx(ds.get(ix.get(i))) == k) grp.add(tiles.get(ix.get(i++)));
            if (box.getChildCount() > 0) {
                View line = new View(this);
                line.setBackgroundColor(col);
                LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(-1, dp(2));
                llp.topMargin = dp(4); llp.bottomMargin = dp(2);
                box.addView(line, llp);
            }
            TextView hd = label(KIND_NAMES[k] + " " + grp.size(), 13, col, true);
            hd.setPadding(dp(2), dp(2), 0, dp(4));
            box.addView(hd);
            addRows(box, grp);
        }
    }

    void layGrid(LinearLayout box, List<View> tiles) {
        box.removeAllViews();
        addRows(box, tiles);
    }

    void addRows(LinearLayout box, List<View> tiles) {
        int cols = gridCols(), side = tileSidePx();
        for (int i = 0; i < tiles.size(); i += cols) {
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(-1, side);
            rlp.bottomMargin = dp(8);
            for (int j = 0; j < cols; j++) {
                View t = i + j < tiles.size() ? tiles.get(i + j) : new View(this);
                if (t.getParent() != null) ((ViewGroup) t.getParent()).removeView(t);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -1, 1);
                if (j > 0) lp.leftMargin = dp(8);
                row.addView(t, lp);
            }
            box.addView(row, rlp);
        }
    }

    void syncCards(List<Dev> imp, long now) {
        HashMap<String, Dev> want = new java.util.LinkedHashMap<>();
        for (Dev d : imp) want.put(groupKey(d), d);
        java.util.Iterator<Map.Entry<String, CardH>> it = cards.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, CardH> e = it.next();
            if (!want.containsKey(e.getKey())) { it.remove(); cardSeq.remove(e.getKey()); cardsMovedAt = now; }
        }
        for (Map.Entry<String, Dev> e : want.entrySet()) {
            CardH h = cards.get(e.getKey());
            if (h == null) { h = makeCard(e.getKey()); cards.put(e.getKey(), h); cardSeq.put(e.getKey(), cardSeqNext++); cardsMovedAt = now; }
            h.cur = e.getValue();
            updateCard(h, e.getKey(), now);
        }
        // 순서: 와이파이 먼저, 같은 종류 안에서는 처음 생긴 순서(자리가 바뀌지 않게)
        ArrayList<String> order = new ArrayList<>();
        for (String g : cards.keySet()) {
            CardH h = cards.get(g);
            if (inTab(h.cur)) order.add(g);
        }
        order.sort((a, b) -> {
            int ka = kindIdx(cards.get(a).cur), kb = kindIdx(cards.get(b).cur);
            if (ka != kb) return Integer.compare(ka, kb);
            return Integer.compare(cardSeq.get(a), cardSeq.get(b));
        });
        StringBuilder sb = new StringBuilder().append(gridCols()).append(':');
        for (String g : order) sb.append(kindIdx(cards.get(g).cur)).append(g).append(',');
        String sig = sb.toString();
        if (!sig.equals(gridSig)) {
            gridSig = sig;
            ArrayList<View> tiles = new ArrayList<>();
            ArrayList<Dev> tds = new ArrayList<>();
            for (String g : order) { tiles.add(cards.get(g).root); tds.add(cards.get(g).cur); }
            layKinds(cardBox, tds, tiles);
            cardsMovedAt = now;
        }
    }

    CardH makeCard(String gk) {
        CardH h = new CardH();
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(10), dp(8), dp(10), dp(8));
        h.badge = tileLine("", 12, WHITE, true, 1);
        c.addView(h.badge);
        h.title = tileLine("", 14, WHITE, true, 2);
        c.addView(h.title);
        h.big = label("", 28, WHITE, true);
        h.big.setGravity(Gravity.CENTER_VERTICAL);
        h.big.setIncludeFontPadding(false);
        c.addView(h.big, new LinearLayout.LayoutParams(-1, 0, 1));
        h.small = label("", 12, DIM, false);
        h.small.setMaxLines(1);
        h.small.setEllipsize(android.text.TextUtils.TruncateAt.END);
        c.addView(h.small);
        h.verdict = label("", 12, SKY, true);
        h.verdict.setMaxLines(1);
        h.verdict.setEllipsize(android.text.TextUtils.TruncateAt.END);
        c.addView(h.verdict);
        LinearLayout bs = new LinearLayout(this);
        Button ack = btn("확인", NAVY, WHITE);
        ack.setTextSize(13);
        ack.setPadding(0, 0, 0, 0);
        ack.setOnClickListener(v -> {
            if (justMoved()) return;
            // 깜빡임만 끄고 계속 지켜본다(목록에서 빼지 않음). 지금 이 묶음에 잡혀 있는 기기만 확인 처리.
            long tn = System.currentTimeMillis();
            for (Dev o : devs.values()) if (groupKey(o).equals(gk) && isAlert(o, tn)) acked.add(o.key);
            stopFlash();
            render(System.currentTimeMillis());
        });
        Button more = btn("⋯", NAVY, SKY);
        more.setTextSize(16);
        more.setPadding(0, 0, 0, 0);
        more.setOnClickListener(v -> { if (h.cur != null && !justMoved()) handle(h.cur); });
        bs.addView(ack, weighted(dp(34), 0));
        bs.addView(more, weighted(dp(34), dp(6)));
        c.addView(bs);
        // 칸 아무 데나 누르면 찾기, 길게 누르면 처리(괜찮음·무시)
        c.setOnClickListener(v -> { if (h.cur != null && !justMoved()) openFinder(h.cur.key); });
        c.setOnLongClickListener(v -> { if (h.cur != null && !justMoved()) handle(h.cur); return true; });
        h.root = c;
        return h;
    }

    void updateCard(CardH h, String gk, long now) {
        Dev d = h.cur;
        double rssi = recentMed(d, now);
        double m = metersOf(d, rssi);
        int sc = score(rssi);
        boolean unacked = unackedG.contains(gk);
        int[] kc = kindCol(d);
        h.root.setBackground(round(kc[0], 14, unacked ? ORANGE : kc[1]));
        Integer gn = groupN.get(gk);
        boolean held = !important(d, now);
        h.root.setAlpha(held ? 0.5f : 1f);
        h.badge.setText((unacked ? "● " : "") + (d.wifi ? "와이파이" : "블루투스") + (d.wifi ? (d.phoneLike ? " · 핫스팟" : "") : d.typeShort != null ? " · " + d.typeShort : ""));
        h.badge.setTextColor(kc[1]);
        h.title.setText(tileTitle(d));
        h.title.setTextColor(d.phoneLike ? ORANGE : WHITE);
        h.big.setText(sigText(sc));
        h.big.setTextColor(sc >= 70 ? ORANGE : sc >= 50 ? kc[1] : WHITE);
        long ago = Math.max(0, (now - d.lastSeen) / 1000);
        h.small.setText(held ? (ago < 5 ? "신호 약해짐 · 1분 지켜봄" : "안 잡힘 · " + ago + "초 전")
                : fineDist(m) + (gn != null && gn > 1 ? " · 같은 종류 " + gn + "대" : "") + (nearStay(d, now) ? " · ★오래 머묾" : ""));
        String vd = patrol ? verdict(d) : null;
        h.verdict.setVisibility(vd == null ? View.GONE : View.VISIBLE);
        if (vd != null) { h.verdict.setText(vd); h.verdict.setTextColor(vd.contains("뚜렷") ? ORANGE : SKY); }
    }

    /** '그 밖의 새 신호' 칸(작은 네모, 누르면 찾기·길게 누르면 처리) */
    View restTile(Dev d, long now, Integer cnt) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(10), dp(8), dp(10), dp(8));
        int[] kc = kindCol(d);
        c.setBackground(round(kc[0], 14, kc[1]));
        c.setAlpha(0.85f);
        c.addView(tileLine((d.wifi ? "와이파이" : "블루투스") + (d.typeShort != null && !d.wifi ? " · " + d.typeShort : ""), 12, kc[1], true, 1));
        c.addView(tileLine(tileTitle(d), 13, WHITE, true, 2));
        double rssi = recentMed(d, now);
        TextView bn = label("", 26, WHITE, true);
        bn.setText(sigText(score(rssi)));
        bn.setGravity(Gravity.CENTER_VERTICAL);
        bn.setIncludeFontPadding(false);
        c.addView(bn, new LinearLayout.LayoutParams(-1, 0, 1));
        c.addView(tileLine(fineDist(metersOf(d, rssi)) + (cnt != null && cnt > 1 ? " · " + cnt + "대" : ""), 12, DIM, false, 1));
        c.setOnClickListener(v -> { if (!justMoved()) openFinder(d.key); });
        c.setOnLongClickListener(v -> { if (!justMoved()) handle(d); return true; });
        return c;
    }

    /** '확인할 신호' 카드: 무엇 / 얼마나 가까이 / 할 일 / [찾기] [괜찮음] */
    View card(Dev d, long now) {
        double rssi = d.wifi ? d.ema : stableRssi(d, now);
        double m = metersOf(d, rssi);
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(16), dp(14), dp(16), dp(14));
        c.setBackground(round(NAVY2, 16, acked.contains(d.key) ? SKY : ORANGE));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.bottomMargin = dp(12);
        c.setLayoutParams(lp);

        c.addView(label(plainTitle(d), 20, d.phoneLike ? ORANGE : WHITE, true));
        LinearLayout dl = new LinearLayout(this);
        dl.setGravity(Gravity.BOTTOM);
        dl.addView(label(fineDist(m), 30, m < 2 ? ORANGE : m < 8 ? LIME : WHITE, true));
        TextView z = label("  " + zone(m) + (nearStay(d, now) ? " · ★ " + Math.max(1, (now - d.firstSeen) / 60000) + "분째 머묾" : ""), 15, DIM, false);
        z.setPadding(0, 0, 0, dp(4));
        dl.addView(z);
        c.addView(dl);
        String vd = patrol ? verdict(d) : null;
        if (vd != null) c.addView(label(vd, 15, vd.contains("뚜렷") ? ORANGE : SKY, true));
        TextView td = label(todo(d, m), 15, WHITE, false);
        td.setPadding(0, dp(6), 0, dp(10));
        c.addView(td);

        LinearLayout bs = new LinearLayout(this);
        Button find = btn("찾기", LIME, NAVY);
        find.setTextSize(17);
        find.setOnClickListener(v -> openFinder(d.key));
        Button ok = btn("괜찮음", NAVY, WHITE);
        ok.setTextSize(15);
        ok.setOnClickListener(v -> handle(d));
        bs.addView(find, weighted(dp(52), 0));
        bs.addView(ok, weighted(dp(52), dp(10)));
        c.addView(bs);
        return c;
    }

    View row(Dev d, long now, int count) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER_VERTICAL);
        int pad = dp(14);
        r.setPadding(pad, pad, pad, pad);
        boolean isNew = !acked.contains(d.key);
        r.setBackground(round(NAVY2, 14, isNew ? ORANGE : kindCol(d)[1]));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.bottomMargin = dp(10);
        r.setLayoutParams(lp);

        // 한눈에 보이게: 블루투스는 종류(휴대폰·이어폰 등)를 이름표로
        String bt = d.wifi ? (d.phoneLike ? "핫스팟" : "와이파이") : (d.typeShort != null ? d.typeShort : "블루투스");
        TextView badge = label(bt, 13, NAVY, true);
        badge.setBackground(round(d.phoneLike ? ORANGE : kindCol(d)[1], 8));
        badge.setPadding(dp(8), dp(4), dp(8), dp(4));
        r.addView(badge);

        LinearLayout mid = new LinearLayout(this);
        mid.setOrientation(LinearLayout.VERTICAL);
        mid.setPadding(dp(12), 0, dp(8), 0);
        mid.addView(label(plainTitle(d), 17, WHITE, true));
        long ago = (now - d.lastSeen) / 1000;
        mid.addView(label(d.kind + (ago > 5 ? " · " + ago + "초 전" : ""), 13, DIM, false));
        if (nearStay(d, now)) mid.addView(label("★ 가까이 오래 있음 · 먼저 확인", 15, ORANGE, true));
        String why = softReason(d, now);
        if (why != null) mid.addView(label(why, 14, SKY, false));
        String vd = patrol ? verdict(d) : null;
        if (vd != null) mid.addView(label(vd, 15, vd.contains("뚜렷") ? ORANGE : SKY, true));
        r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));

        double m = meters(d);
        LinearLayout right = new LinearLayout(this);
        right.setOrientation(LinearLayout.VERTICAL);
        right.setGravity(Gravity.END);
        right.addView(label(distText(m), 20, m < 3 ? ORANGE : WHITE, true));
        right.addView(label(zone(m), 12, DIM, false));
        r.addView(right);

        Button ig = btn("처리", NAVY, SKY);
        ig.setTextSize(14);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(-2, dp(44));
        ilp.leftMargin = dp(10);
        ig.setLayoutParams(ilp);
        ig.setOnClickListener(v -> { if (!justMoved()) handle(d); });
        r.addView(ig);

        r.setOnClickListener(v -> { if (!justMoved()) openFinder(d.key); });
        return r;
    }

    // ───────────────────────── 가까이 찾기: 최고점 기억·방향 찾기 ─────────────────────────

    double findPeak = -999;
    android.hardware.SensorManager sm;
    float azimuth = 0;
    boolean dirScanning = false;
    long dirEnd = 0;
    final ArrayList<ArrayList<Integer>> binVals = new ArrayList<>();
    { for (int i = 0; i < 8; i++) binVals.add(new ArrayList<>()); }

    static double medianOf(List<Integer> v) {
        ArrayList<Integer> c = new ArrayList<>(v);
        Collections.sort(c);
        int n = c.size();
        return n % 2 == 1 ? c.get(n / 2) : (c.get(n / 2 - 1) + c.get(n / 2)) / 2.0;
    }
    double bestAz = Double.NaN;
    TextView arrow, dirText;
    Button btnDir;
    final float[] rotM = new float[9], ori = new float[3];

    final android.hardware.SensorEventListener rotL = new android.hardware.SensorEventListener() {
        @Override public void onSensorChanged(android.hardware.SensorEvent e) {
            android.hardware.SensorManager.getRotationMatrixFromVector(rotM, e.values);
            android.hardware.SensorManager.getOrientation(rotM, ori);
            azimuth = (float) ((Math.toDegrees(ori[0]) + 360) % 360);
            if (arrow != null && !Double.isNaN(bestAz)) arrow.setRotation((float) (bestAz - azimuth));
        }
        @Override public void onAccuracyChanged(android.hardware.Sensor s, int a) { }
    };

    android.hardware.Sensor rotSensor() {
        if (sm == null) sm = (android.hardware.SensorManager) getSystemService(Context.SENSOR_SERVICE);
        return sm == null ? null : sm.getDefaultSensor(android.hardware.Sensor.TYPE_ROTATION_VECTOR);
    }

    /** 몸이 등 뒤 신호를 가리는 것을 이용: 태블릿을 가슴 앞에 들고 한 바퀴 돌면 가장 센 쪽이 기기 방향 */
    // ── 자리 비교 ──
    Button btnSpot;
    TextView spotText;
    boolean spotting = false;
    long spotStart = 0, spotEnd = 0;
    final ArrayList<Double> spots = new ArrayList<>();
    final ArrayList<Integer> spotBuf = new ArrayList<>(); // 이번 자리에서 받은 찾는 주소의 원본 값
    boolean spotExtended = false;

    void startSpot() {
        if (spotting) return;
        Dev t = devs.get(findKey);
        if (t != null && t.wifi && wifiGap() >= 30_000) { toast("이 기기는 와이파이 갱신이 30초라 자리 비교가 어렵습니다."); return; }
        spotting = true;
        spotExtended = false;
        spotBuf.clear();
        spotStart = System.currentTimeMillis();
        spotEnd = spotStart + (t != null && t.wifi ? 9000 : 3000);
    }

    /** 자리 재기를 끝낸다. 값이 모자라면 한 번 더 기다리고 false 를 돌려준다. */
    boolean finishSpot(Dev d, long now) {
        // 재기 시작한 뒤 받은 찾는 주소의 원본 값만 쓴다(와이파이는 새 검색 결과 2개, 블루투스는 5개 이상)
        int need = d.wifi ? 2 : 5;
        if (spotBuf.size() < need && !spotExtended) {
            spotExtended = true;
            spotEnd = now + (d.wifi ? 9000 : 3000);
            return false;
        }
        spotting = false;
        if (spotBuf.size() < need) {
            spotText.setText("이 자리에서 받은 값이 적습니다(" + spotBuf.size() + "개). 판정하지 않았습니다. 가만히 들고 다시 재 주세요.");
            spotText.setTextColor(WHITE);
            return true;
        }
        double med = medianOf(spotBuf);
        spots.add(med);
        int n = spots.size(), bi = 0;
        for (int i = 1; i < n; i++) if (spots.get(i) > spots.get(bi)) bi = i;
        String bestLine = n >= 2 ? "\n지금까지 가장 센 자리: " + (bi + 1) + "번 (신호 " + score(spots.get(bi)) + ")" : "";
        if (n == 1) { spotText.setText("1번 자리: 신호 " + score(med) + "\n1~2m(두세 걸음) 옮겨서 다시 재세요. 3~4자리를 ㄱ자로 재면 좋습니다."); spotText.setTextColor(WHITE); return true; }
        double prev = spots.get(n - 2), diff = med - prev;
        String verdict = diff >= 6 ? "▲ 이쪽이 뚜렷하게 셉니다" : diff >= 3 ? "▲ 이쪽이 조금 셉니다" : diff <= -3 ? "▼ 앞 자리가 더 셌습니다" : "● 비슷합니다(차이 3 미만). 더 크게 옮겨 보세요";
        spotText.setText(n + "번 자리: 신호 " + score(med) + " (앞 자리 " + score(prev) + ", " + (diff >= 0 ? "+" : "") + Math.round(diff) + "dB)\n" + verdict + bestLine
                + (n >= 3 ? "\n가장 센 자리로 돌아가 한 번 더 재서 확인하세요(반사로 옆자리가 셀 수 있음)." : ""));
        spotText.setTextColor(diff >= 3 ? LIME : diff <= -3 ? ORANGE : WHITE);
        buzz(new long[]{0, 60});
        return true;
    }

    double prevAz = Double.NaN; // 첫 바퀴 결과(두 번 같아야 화살표를 보여 준다)

    void startDir() {
        if (rotSensor() == null) { toast("이 기기는 나침반 센서가 없어 방향 찾기를 할 수 없습니다."); return; }
        Dev fd = devs.get(findKey);
        if (fd != null && fd.wifi) { toast("와이파이는 갱신이 느려 방향 찾기가 안 됩니다. 신호 점수가 커지는 쪽으로 걸어 보세요."); return; }
        for (ArrayList<Integer> b : binVals) b.clear();
        bestAz = Double.NaN;
        arrow.setVisibility(View.INVISIBLE);
        dirScanning = true;
        dirEnd = System.currentTimeMillis() + 20_000;
        kickWifiScan();
    }

    void finishDir() {
        dirScanning = false;
        // 폰은 1초에 1번 안팎만 신호를 내서, 20초 한 바퀴에 8칸(45도) 중 6칸 이상·칸마다 2번이면 통과
        // 칸마다 중앙값(순간 튄 값·표본 수에 덜 흔들림). 1등 칸이 나머지 칸들의 중앙값보다 3dB 넘게 세야 방향으로 본다.
        int covered = 0, best = -1; double bv = -999;
        ArrayList<Integer> meds = new ArrayList<>();
        double[] med = new double[8];
        for (int i = 0; i < 8; i++) {
            if (binVals.get(i).size() < 2) continue;
            covered++;
            med[i] = medianOf(binVals.get(i));
            meds.add((int) Math.round(med[i]));
            if (med[i] > bv) { bv = med[i]; best = i; }
        }
        if (covered < 6 || best < 0) {
            dirText.setText("신호가 적었습니다(" + covered + "/8칸). 조금 더 천천히, 20초 동안 한 바퀴 돌아 주세요.");
            return;
        }
        meds.remove(Integer.valueOf((int) Math.round(bv)));
        double margin = bv - medianOf(meds);
        if (margin < 3) {
            prevAz = Double.NaN;
            arrow.setVisibility(View.INVISIBLE);
            dirText.setText("어느 쪽이든 신호가 비슷했습니다(차이 " + Math.round(margin) + "dB). 방향은 보류하고, 아래 '이 자리 재기'로 자리를 옮겨 비교하세요.");
            return;
        }
        double az = best * 45 + 22.5;
        if (Double.isNaN(prevAz)) {
            // 첫 바퀴: 참고용 화살표를 바로 보여 주고, 한 번 더 돌면 확인한다
            prevAz = az;
            bestAz = az;
            arrow.setVisibility(View.VISIBLE);
            arrow.setAlpha(0.45f);
            dirText.setText("참고용 방향입니다(1번 돎). 같은 자리에서 한 번 더 돌면 확인해 드립니다.");
            buzz(new long[]{0, 60});
            return;
        }
        double diff = Math.abs(((az - prevAz) % 360 + 540) % 360 - 180);
        if (diff > 60) {
            prevAz = az;
            bestAz = az;
            arrow.setAlpha(0.45f);
            dirText.setText("두 번의 방향이 달랐습니다(반사가 심한 곳). 화살표는 참고만 하고, 아래 '이 자리 재기'로 비교해 보세요.");
            return;
        }
        bestAz = Math.toDegrees(Math.atan2(Math.sin(Math.toRadians(az)) + Math.sin(Math.toRadians(prevAz)),
                Math.cos(Math.toRadians(az)) + Math.cos(Math.toRadians(prevAz))));
        prevAz = Double.NaN;
        arrow.setVisibility(View.VISIBLE);
        arrow.setAlpha(1f);
        dirText.setText("두 번 같은 방향이 나왔습니다(확인됨). 화살표 쪽으로 몇 걸음 간 뒤 '이 자리 재기'로 비교하세요.");
        buzz(new long[]{0, 80, 60, 80});
    }

    /** 가까이에서는 0.5m 단위로 보여 준다(그래도 신호 세기 기반이라 대략값) */
    static String fineDist(double m) {
        // 신호 세기로 잰 거리는 보정이 안 돼 cm 단위는 근거가 없다: 1m 안 / 0.5m 단위까지만
        if (m < 1) return "약 1m 안";
        if (m < 3) return String.format(Locale.KOREA, "약 %.1fm", Math.round(m * 2) / 2.0);
        return distText(m);
    }

    String peakLine(Dev d) {
        double cur = Double.isNaN(findShow) ? d.ema : findShow;
        if (cur > findPeak) findPeak = cur;
        double gap = findPeak - cur;
        return "최고 " + Math.round(findPeak) + " · 지금 " + Math.round(cur) + " dBm  →  "
                + (gap <= 2 ? "가장 셌던 지점 근처입니다" : "최고점보다 " + Math.round(gap) + "dB 약함, 왔던 쪽으로 돌아가 보세요") + "\n";
    }

    final Runnable fastFind = new Runnable() {
        @Override public void run() {
            if (findKey == null) return;
            long now = System.currentTimeMillis();
            if (dirScanning && now >= dirEnd) finishDir();
            renderFinder(now);
            h.postDelayed(this, 300);
        }
    };

    /** 찾는 대상이 바뀌면 앞 대상의 최고점·자리 비교·방향 기록을 모두 지운다(다른 기기 값과 비교하지 않게) */
    void resetFindMeasure() {
        findPeak = -999;
        findShow = Double.NaN;
        spots.clear(); spotBuf.clear(); spotting = false;
        if (spotText != null) { spotText.setText("멈춰서 3초 재고, 한두 걸음 옮겨서 또 재면 어느 쪽이 센지 알려 드립니다."); spotText.setTextColor(DIM); }
        if (btnSpot != null) { btnSpot.setEnabled(true); btnSpot.setText("이 자리에서 3초 재기 (앞 자리와 비교)"); }
        if (arrow != null) arrow.setAlpha(1f);
        findTrack.clear();
        findBucket = 0; findLastWifi = 0;
        bestAz = Double.NaN;
        prevAz = Double.NaN;
        dirScanning = false;
        for (ArrayList<Integer> b : binVals) b.clear();
        if (arrow != null) arrow.setVisibility(View.INVISIBLE);
        if (dirText != null) dirText.setText("의심 기기 쪽을 모르면: 태블릿을 화면이 위를 보게 가슴 앞에 평평하게 들고 '방향 찾기'를 누른 뒤 제자리에서 천천히 한 바퀴 도세요.");
    }

    void openFinder(String key) {
        findKey = key;
        Dev fd0 = devs.get(key);
        findGroup = fd0 == null ? null : kindKey(fd0);
        findNote = "";
        resetFindMeasure();
        android.hardware.Sensor rs = rotSensor();
        if (rs != null) sm.registerListener(rotL, rs, android.hardware.SensorManager.SENSOR_DELAY_UI);
        h.removeCallbacks(fastFind);
        h.post(fastFind);
        acked.add(key);
        shell.setVisibility(View.GONE);
        findView.setVisibility(View.VISIBLE);
        findScroll.setVisibility(View.VISIBLE);
        stopFlash();
        renderFinder(System.currentTimeMillis());
    }

    void closeFinder() {
        findKey = null;
        dirScanning = false;
        h.removeCallbacks(fastFind);
        if (sm != null) sm.unregisterListener(rotL);
        findView.setVisibility(View.GONE);
        findScroll.setVisibility(View.GONE);
        shell.setVisibility(View.VISIBLE);
    }

    // ───────────────────────── 탭 · 누적 기준 ─────────────────────────

    LinearLayout shell, basePane, logPane, roomList;
    ScrollView baseScroll, logScroll, mainScroll, findScroll;
    TextView baseHead, baseRoomText, logText;
    Button btnSurvey, btnCollect, btnCollectStop, btnModePatrol, btnModeFixed;
    TextView collectInfo;
    final Button[] pageBtns = new Button[3];
    final Button[] gradeBtns2 = new Button[4];
    int page = 0; // 0 감시, 1 기준, 2 기록

    void setPage(int p) {
        page = p;
        mainScroll.setVisibility(p == 0 ? View.VISIBLE : View.GONE);
        baseScroll.setVisibility(p == 1 ? View.VISIBLE : View.GONE);
        logScroll.setVisibility(p == 2 ? View.VISIBLE : View.GONE);
        for (int i = 0; i < 3; i++) styleBtn(pageBtns[i], i == p ? WHITE : NAVY2, i == p ? NAVY : WHITE);
        render(System.currentTimeMillis());
    }

    /** 반 하나의 기준: 잰 시각, 그때 본 신호 열쇠들, 와이파이 지문(다음 단계 자동 위치용) */
    // ───────────────────────── 알림 묶기 · 위치 추정 · 소리 늦춤 구역 ─────────────────────────

    final HashSet<String> notified = new HashSet<>();        // 이미 울린 기기(주소)
    final HashMap<String, Long> impFirst = new HashMap<>();  // 기기가 처음 '확인할 신호'가 된 때

    /**
     * 새 확인할 신호 알림(진동·소리)은 10초에 한 번으로 묶는다. 아주 강한 새 신호(-65 이상)는 바로.
     * 소리 늦춤 구역(교무실 등) 근처로 위치가 확실하면 5초 늦춘다. 카드·기록·깜빡임은 그대로.
     */
    void notifyNew(List<Dev> imp, long now) {
        long delay = zoneQuiet(now) ? 5000 : 0;
        boolean strong = false, waiting = false;
        List<String> pend = new ArrayList<>();
        for (Dev d : imp) {
            String g = d.key;
            if (acked.contains(g) || notified.contains(g)) continue;
            Long f = impFirst.get(g);
            if (f == null) { f = now; impFirst.put(g, now); }
            if (now - f < delay) { waiting = true; continue; }
            pend.add(g);
            if (!d.wifi && recentMed(d, now) >= -65) strong = true;
        }
        if (!pend.isEmpty() && (strong || now - lastVibe >= 10_000)) {
            buzz(new long[]{0, 300, 150, 300});
            if (sound && tone != null) tone.startTone(ToneGenerator.TONE_PROP_BEEP2, 300);
            lastVibe = now; lastBeep = now;
            notified.addAll(pend);
        } else if (pend.isEmpty() && !waiting && now - lastVibe >= 30_000) {
            // 늦춤 중인 새 카드가 있으면 되풀이 진동도 쉰다 — 전엔 이 줄이 늦춤 중에 진동을 먼저 냈다(0.84)
            // 확인 안 한 카드가 남아 있으면 30초마다 짧게 한 번
            buzz(new long[]{0, 120});
            lastVibe = now;
        }
    }

    // 위치 추정(와이파이 지문). 경고 판단에는 쓰지 않고 표시·소리 늦춤·자체 점검에만 쓴다.
    int estLoc = -1;            // -1 = 불확실
    long estAt = 0;             // 추정에 쓴 검색 결과 시각
    final HashSet<Integer> quietZones = new HashSet<>();

    void estimateLoc(long now) {
        if (lastBatch == 0) { estLoc = -1; return; }
        HashMap<String, Double> cur = new HashMap<>();
        for (Dev d : devs.values()) if (d.wifi && !isRandomMac(d) && d.lastSeen >= lastBatch - 1500) cur.put(d.key, (double) d.rssi);
        int best = -1; double bs = 1e9, second = 1e9, bestAvg = 99, bestMatch = 0; int bestCommon = 0;
        for (Map.Entry<Integer, RoomBase> e : rooms.entrySet()) {
            int code = e.getKey();
            if (code <= 0 || e.getValue().fp.isEmpty()) continue;
            HashMap<String, Double> fp = e.getValue().fp;
            int common = 0, strongAll = 0, strongBoth = 0; double sum = 0;
            HashSet<String> keys = new HashSet<>(fp.keySet()); keys.addAll(cur.keySet());
            for (String k : keys) {
                Double a = fp.get(k), b = cur.get(k);
                boolean strongK = (a != null && a >= -75) || (b != null && b >= -75);
                if (strongK) strongAll++;
                if (a != null && b != null) { common++; sum += Math.abs(a - b); if (strongK) strongBoth++; }
            }
            if (common < 3) continue;
            double avg = sum / common, match = strongAll == 0 ? 0 : (double) strongBoth / strongAll;
            double score = avg + (1 - match) * 12; // 강한 공유기가 안 맞으면 벌점
            if (score < bs) { second = bs; bs = score; best = code; bestAvg = avg; bestMatch = match; bestCommon = common; }
            else if (score < second) second = score;
        }
        estAt = lastBatch;
        boolean ok = best > 0 && bestCommon >= 3 && bestMatch >= 0.6 && bestAvg <= 6 && (second - bs >= 3);
        estLoc = ok ? best : -1;
    }

    boolean estFresh(long now, long ms) { return estLoc > 0 && now - estAt <= ms; }

    /** 소리 늦춤: 검색이 빠른 기기에서만, 위치가 확실하고 6초 안의 결과일 때 */
    boolean zoneQuiet(long now) { return false; } // 소리를 안 쓰니 늦출 것도 없다(진동은 늦추지 않음)

    String locLine(long now) {
        if (lastBatch == 0) return "위치 추정: 와이파이 검색 기다리는 중";
        long ago = Math.max(0, (now - estAt) / 1000);
        if (estLoc <= 0) return "위치 추정: 불확실 (" + ago + "초 전 검색)";
        return "위치 추정: " + roomName(estLoc) + (estLoc >= 900 ? "" : " 앞") + " (" + ago + "초 전)" + (quietZones.contains(estLoc) ? " · 소리 늦춤 구역" : "");
    }

    static class RoomBase {
        long t;
        final HashSet<String> keys = new HashSet<>();
        final HashMap<String, Double> fp = new HashMap<>();
        final ArrayList<HashMap<String, Double>> scans = new ArrayList<>(); // 잰 회차별 학교 공유기 세기(최대 10회)
    }
    static final int ROOM_LEGACY = 0, ROOM_IGNORED = -1, ROOM_SCHOOL = -2, ROOM_AUTO = -3;

    // ── 여러 날 쌓기: 주소마다 '본 날 수'를 센다. 서로 다른 2일 이상 같은 주소면 '상시 기기'(교사·학교 기기)로 본다 ──
    final HashMap<String, int[]> baseDays = new HashMap<>(); // 열쇠 → {본 날 수, 마지막 본 날}

    static int today() {
        java.util.Calendar c = java.util.Calendar.getInstance();
        return c.get(java.util.Calendar.YEAR) * 1000 + c.get(java.util.Calendar.DAY_OF_YEAR);
    }

    // 값 = {본 날 수, 마지막 본 날, 본 날 목록(최근 10개)…}. 목록이 있어야 두 태블릿 자료를 합칠 때 같은 날을 두 번 세지 않는다(0.84)
    void markDay(String k) {
        int t = today();
        int[] v = baseDays.get(k);
        if (v == null) baseDays.put(k, new int[]{1, t, t});
        else if (v[1] != t) {
            java.util.TreeSet<Integer> ds = daySet(v); ds.add(t);
            baseDays.put(k, packDays(v[0] + 1, t, ds));
        }
    }

    static java.util.TreeSet<Integer> daySet(int[] v) {
        java.util.TreeSet<Integer> ds = new java.util.TreeSet<>();
        for (int i = 2; i < v.length; i++) ds.add(v[i]);
        if (ds.isEmpty()) ds.add(v[1]);
        return ds;
    }

    static int[] packDays(int c, int last, java.util.TreeSet<Integer> ds) {
        while (ds.size() > 10) ds.pollFirst();
        int[] v = new int[2 + ds.size()]; v[0] = Math.max(c, ds.size()); v[1] = last;
        int i = 2; for (int d : ds) v[i++] = d;
        return v;
    }

    /** "본날수,마지막날" 또는 "본날수,마지막날,날1;날2…"(0.84부터). 옛 앱은 앞 두 칸만 읽으므로 서로 호환된다 */
    static int[] parseDays(String s) {
        String[] p = s.split(",");
        int c = Integer.parseInt(p[0]), last = Integer.parseInt(p[1]);
        java.util.TreeSet<Integer> ds = new java.util.TreeSet<>();
        if (p.length > 2) for (String d : p[2].split(";")) if (!d.isEmpty()) ds.add(Integer.parseInt(d));
        if (ds.isEmpty()) ds.add(last);
        return packDays(c, last, ds);
    }

    static String fmtDays(int[] v) {
        StringBuilder b = new StringBuilder().append(v[0]).append(',').append(v[1]).append(',');
        for (int i = 2; i < v.length; i++) { if (i > 2) b.append(';'); b.append(v[i]); }
        return b.toString();
    }

    /** 두 태블릿의 본 날을 합친다: 아는 날은 합집합, 목록 밖(옛 자료)의 날 수는 큰 쪽만 더한다 */
    static int[] mergeDays(int[] a, int[] b) {
        java.util.TreeSet<Integer> ds = daySet(a); ds.addAll(daySet(b));
        int extra = Math.max(a[0] - daySet(a).size(), b[0] - daySet(b).size());
        return packDays(ds.size() + Math.max(0, extra), Math.max(a[1], b[1]), ds);
    }

    int daysOf(String k) { int[] v = baseDays.get(k); return v == null ? 0 : v[0]; }

    // 방과 후 자동 쌓기: 켜 두고 돌아다니면 보이는 신호가 기준에 계속 쌓인다(2시간 뒤 자동으로 꺼짐)
    long collectUntil = 0;
    boolean collecting() { return System.currentTimeMillis() < collectUntil && mode != MODE_WATCH; }

    void collectStep(long now) {
        if (!collecting()) return;
        RoomBase rb = null;
        for (Dev d : devs.values()) {
            if (now - d.lastSeen > 3000) continue;
            if (!d.wifi && secsIn(d, now, 5) < 2) continue; // 스치는 신호는 빼고
            if (!baseWorthy(d)) continue; // 무선 이어폰은 쌓지 않는다
            if (rb == null) rb = roomOf(ROOM_AUTO);
            for (String k : new String[]{d.key, nameKey(d), vendorKey(d)}) {
                if (k == null) continue;
                if (rb.keys.add(k)) roomsDirty = true;
                baseSeen.put(k, now);
                int before = daysOf(k);
                markDay(k);
                if (daysOf(k) != before) roomsDirty = true;
            }
        }
        if (rb != null) { rb.t = now; rebuildBaseline(); }
    }

    void toggleCollect() {
        if (collecting()) { collectUntil = 0; prefs.edit().putLong("collectUntil", 0).apply(); saveRooms(); toast("자동 쌓기를 껐습니다."); render(System.currentTimeMillis()); return; }
        if (mode == MODE_WATCH) { toast("감시 중에는 켤 수 없습니다. 감시를 멈춘 뒤 켜 주세요."); return; }
        new AlertDialog.Builder(this)
                .setTitle("방과 후 자동 쌓기")
                .setMessage("학생이 없을 때만 켜 주세요.\n\n켜 둔 동안 보이는 와이파이·블루투스 신호가 기준에 계속 쌓입니다. 2시간 뒤 저절로 꺼집니다.\n\n여러 날 같은 주소로 보인 기기는 '상시 기기'(교사·학교 기기)로 보고 경고하지 않습니다. 교사 휴대폰의 블루투스는 주소가 계속 바뀌어 쌓아도 알아보지 못합니다.")
                .setPositiveButton("켜기 (2시간)", (d, w) -> { snapshotBase("자동 쌓기 켜기 전"); collectUntil = System.currentTimeMillis() + 2 * 3600_000L; prefs.edit().putLong("collectUntil", collectUntil).apply(); render(System.currentTimeMillis()); })
                .setNegativeButton("취소", null).show();
    }
    final HashMap<String, String> labels = new HashMap<>();   // 학교 장비에 붙인 이름 (주소 → 이름)
    final HashSet<String> sessionIgnored = new HashSet<>();   // 이번 시험에서만 무시

    void saveLabels() { prefs.edit().putString("labels", new org.json.JSONObject(labels).toString()).apply(); }

    /** 같은 공유기의 다른 주소(2.4/5GHz 등): 고유 주소이고 앞 5바이트가 같은 와이파이 */
    List<Dev> siblings(Dev d) {
        List<Dev> out = new ArrayList<>();
        if (!d.wifi || isRandomMac(d) || d.key.length() < 16) return out;
        String p = d.key.substring(0, 16).toLowerCase(Locale.ROOT);
        for (Dev o : devs.values())
            if (o != d && o.wifi && !isRandomMac(o) && o.key.toLowerCase(Locale.ROOT).startsWith(p)) out.add(o);
        return out;
    }

    /** 교실마다 번호만 다른 학교 와이파이 이름(G18_003, G18_004…)에서 공통 앞부분을 뽑는다. 뒤가 숫자가 아니면 null */
    static String prefixOf(String name) {
        String p = name.replaceAll("[0-9]+$", "");
        if (p.equals(name) || p.isEmpty()) return null; // 'G003' → 'G' 도 허용(뒤가 숫자뿐일 때만 맞추므로 Galaxy 등은 안 걸림)
        return p;
    }

    /** 'SD:앞부분' 규칙: 이름이 '앞부분 + 숫자만'일 때 맞음 (G → G001·G003, G18_ → G18_003) */
    static boolean matchesDigits(String name, String prefix) {
        if (!name.startsWith(prefix)) return false;
        String rest = name.substring(prefix.length());
        return !rest.isEmpty() && rest.matches("[0-9]+");
    }

    void addSchoolSsid(String kind, String text) {
        RoomBase sc = roomOf(ROOM_SCHOOL);
        sc.t = System.currentTimeMillis();
        sc.keys.add(kind + text);
        boolean pre = kind.equals("SP:") || kind.equals("SD:");
        labels.put(kind + text, pre ? "학교 와이파이 '" + text + "' + 번호 (" + text + "001, " + text + "003 …) 전부" : "학교 와이파이 '" + text + "' (모든 공유기)");
        rebuildBaseline(); saveRooms(); saveLabels();
        toast("공유기 '" + text + (pre ? "+번호'" : "'") + "를 모두 목록에서 뺐습니다(같은 공유기의 이름 숨김 주소도 함께).");
        render(System.currentTimeMillis());
    }

    /**
     * '이번만 무시'를 적용할 범위: 묶음 전체가 아니라 '이 기기'와 같은 자리·같은 세기(6dB 안)로 지금 함께 잡히는 주소만.
     * 같은 제조사의 다른 학생 기기까지 지우지 않으려고.
     */
    List<Dev> sameSpot(Dev d, List<Dev> grp) {
        long now = System.currentTimeMillis();
        double ref = recentMed(d, now);
        List<Dev> out = new ArrayList<>();
        out.add(d);
        for (Dev o : grp) if (o != d && now - o.lastSeen < 10_000 && Math.abs(recentMed(o, now) - ref) <= 6) out.add(o);
        return out;
    }

    /** '처리' 버튼: 학교 장비로 등록(계속 면제) / 이번만 무시 */
    void handle(Dev d) {
        String g = groupKey(d);
        List<Dev> grp = new ArrayList<>();
        for (Dev o : devs.values()) if (groupKey(o).equals(g)) grp.add(o);
        if (!grp.contains(d)) grp.add(d);
        // 이름 있는 와이파이(학교 공유기·옆 학교 공유기)는 '같은 이름 전부'를 한 번에 뺄 수 있게 맨 위에 둔다.
        // 학교 공유기도 '임의 주소' 표시를 쓰므로 주소 종류는 보지 않고, 휴대폰 이름(iPhone·Galaxy 등)만 막는다.
        final boolean ssidOpt = d.wifi && !d.name.equals("(이름 숨김)") && !nameHintsPhone(d.name);
        final String pf = ssidOpt ? prefixOf(d.name) : null;
        List<String> items = new ArrayList<>();
        if (ssidOpt) items.add(pf != null ? "'" + pf + "' + 번호인 공유기 전부 학교 장비로 (" + d.name + " 등, 우리·옆 학교)"
                : "'" + d.name + "' 이름의 학교 공유기 전부 학교 장비로 (모든 교실 한 번에)");
        items.add("학교 장비로 등록 (이 기기만 · 공유기·무선 영상 공유기 등)");
        items.add("이번 시험에서만 무시");
        items.add("취소");
        new AlertDialog.Builder(this)
                .setTitle(d.name)
                .setItems(items.toArray(new String[0]), (dl, w0) -> {
                    int w = ssidOpt ? w0 - 1 : w0;
                    if (w == -1) {
                        if (pf == null) { addSchoolSsid("SN:", d.name); return; }
                        // 앞부분을 확인·수정하고 등록(예: G18_003 → G18_)
                        android.widget.EditText et = new android.widget.EditText(this);
                        et.setSingleLine(true);
                        et.setText(pf);
                        new AlertDialog.Builder(this)
                                .setTitle("이 글자 + 번호인 공유기 전부")
                                .setMessage("'" + pf + "' 뒤에 숫자만 붙은 이름(" + d.name + " 등)이 모두 빠집니다. 우리 학교든 옆 학교든 같습니다.\n'" + pf + "'로 시작해도 뒤에 글자가 붙은 것(예: Galaxy…)과 휴대폰 핫스팟(임의 주소)은 계속 잡힙니다.")
                                .setView(et)
                                .setPositiveButton("등록", (a, b) -> {
                                    String p = et.getText().toString();
                                    if (p.trim().isEmpty()) { toast("앞부분을 넣어 주세요."); return; }
                                    addSchoolSsid("SD:", p);
                                })
                                .setNegativeButton("취소", null).show();
                        return;
                    }
                    if (w == 0) {
                        // 휴대폰·이어폰 등 개인 기기는 블루투스 주소가 바뀌어 등록해도 소용없고, 학생 기기를 놓칠 위험만 생긴다
                        boolean personal = d.wifi ? (d.phoneLike && !d.direct) : (d.rank >= 2 || (d.typeShort == null && d.manu >= 0));
                        if (personal) new AlertDialog.Builder(this)
                                .setTitle("개인 기기로 보입니다")
                                .setMessage("휴대폰·이어폰·워치는 블루투스 주소가 15분쯤마다 바뀌어 학교 장비로 등록해도 곧 다시 뜹니다.\n'이번 시험에서만 무시'를 추천합니다.")
                                .setPositiveButton("이번만 무시", (a, b) -> { for (Dev o : sameSpot(d, grp)) sessionIgnored.add(o.key); render(System.currentTimeMillis()); })
                                .setNeutralButton("그래도 등록", (a, b) -> askSchoolName(d, grp))
                                .setNegativeButton("취소", null).show();
                        else askSchoolName(d, grp);
                    }
                    else if (w == 1) {
                        for (Dev o : sameSpot(d, grp)) sessionIgnored.add(o.key);
                        Rec r = log.get(logKey(d));
                        if (r != null) { r.ignored = true; saveLog(); }
                        if (d.key.equals(findKey)) closeFinder();
                        render(System.currentTimeMillis());
                    }
                }).show();
    }

    void askSchoolName(Dev d, List<Dev> grp) {
        android.widget.EditText et = new android.widget.EditText(this);
        et.setHint("예: 3층 공유기, 2-3 무선 영상 공유기");
        et.setSingleLine(true);
        et.setText(d.name);
        List<Dev> sib = siblings(d);
        new AlertDialog.Builder(this)
                .setTitle("학교 장비 이름")
                .setMessage(sib.isEmpty() ? "알아보기 쉬운 이름을 붙여 두세요." : "같은 공유기의 다른 주소 " + sib.size() + "개도 함께 등록합니다.")
                .setView(et)
                .setPositiveButton("등록", (dl, w) -> {
                    String nm = et.getText().toString().trim();
                    if (nm.isEmpty()) nm = d.name;
                    RoomBase sc = roomOf(ROOM_SCHOOL);
                    sc.t = System.currentTimeMillis();
                    List<Dev> all = new ArrayList<>(grp);
                    all.addAll(sib);
                    for (Dev o : all) { sc.keys.add(o.key); labels.put(o.key, nm); baseSeen.put(o.key, sc.t); }
                    rebuildBaseline(); saveRooms(); saveLabels();
                    Rec r = log.get(logKey(d));
                    if (r != null) { r.ignored = true; saveLog(); }
                    toast("'" + nm + "' 학교 장비로 등록했습니다 (주소 " + all.size() + "개).");
                    if (d.key.equals(findKey)) closeFinder();
                    render(System.currentTimeMillis());
                })
                .setNegativeButton("취소", null).show();
    }

    /** 기준 탭: 학교 장비 목록 보기·빼기 */
    void showSchoolList() {
        RoomBase sc = rooms.get(ROOM_SCHOOL);
        if (sc == null || sc.keys.isEmpty()) { toast("등록된 학교 장비가 없습니다."); return; }
        // 이름별로 묶어 보여 준다
        java.util.TreeMap<String, List<String>> byName = new java.util.TreeMap<>();
        for (String k : sc.keys) {
            String nm = labels.containsKey(k) ? labels.get(k) : k;
            List<String> l = byName.get(nm);
            if (l == null) { l = new ArrayList<>(); byName.put(nm, l); }
            l.add(k);
        }
        final List<String> names = new ArrayList<>(byName.keySet());
        String[] items = new String[names.size()];
        for (int i = 0; i < names.size(); i++) items[i] = names.get(i) + "  (주소 " + byName.get(names.get(i)).size() + "개)";
        new AlertDialog.Builder(this).setTitle("학교 장비 (누르면 뺄 수 있음)")
                .setItems(items, (dl, w) -> new AlertDialog.Builder(this)
                        .setTitle(names.get(w))
                        .setMessage("학교 장비에서 뺄까요? 빼면 다시 경고 대상이 됩니다.")
                        .setPositiveButton("빼기", (d2, w2) -> {
                            for (String k : byName.get(names.get(w))) { sc.keys.remove(k); labels.remove(k); }
                            if (sc.keys.isEmpty()) rooms.remove(ROOM_SCHOOL);
                            rebuildBaseline(); saveRooms(); saveLabels();
                            render(System.currentTimeMillis());
                        })
                        .setNegativeButton("취소", null).show())
                .setNegativeButton("닫기", null).show();
    }
    static final long KEEP_MS = 30L * 24 * 3600 * 1000; // 30일 동안 안 잡히면 지움
    final java.util.TreeMap<Integer, RoomBase> rooms = new java.util.TreeMap<>();
    final HashMap<String, Long> baseSeen = new HashMap<>();
    boolean roomsDirty = false;

    void rebuildBaseline() {
        baseline.clear();
        for (RoomBase rb : rooms.values()) baseline.addAll(rb.keys);
        for (String k : baseline) if (k.startsWith("W:") && k.length() >= 19 && !randomKey(k)) routerOuis.add(routerOui(k.substring(2)));
    }

    RoomBase roomOf(int code) {
        RoomBase rb = rooms.get(code);
        if (rb == null) { rb = new RoomBase(); rooms.put(code, rb); }
        return rb;
    }

    void saveRooms() {
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            for (Map.Entry<Integer, RoomBase> e : rooms.entrySet()) {
                org.json.JSONObject r = new org.json.JSONObject();
                r.put("t", e.getValue().t);
                r.put("k", new org.json.JSONArray(e.getValue().keys));
                org.json.JSONObject fp = new org.json.JSONObject();
                for (Map.Entry<String, Double> f : e.getValue().fp.entrySet()) fp.put(f.getKey(), f.getValue());
                r.put("fp", fp);
                org.json.JSONArray sca = new org.json.JSONArray();
                for (HashMap<String, Double> v : e.getValue().scans) sca.put(new org.json.JSONObject(v));
                r.put("sc", sca);
                o.put(String.valueOf(e.getKey()), r);
            }
            org.json.JSONObject s = new org.json.JSONObject();
            for (Map.Entry<String, Long> e : baseSeen.entrySet()) s.put(e.getKey(), e.getValue());
            org.json.JSONObject dj = new org.json.JSONObject();
            for (Map.Entry<String, int[]> e : baseDays.entrySet()) dj.put(e.getKey(), fmtDays(e.getValue()));
            prefs.edit().putString("rooms", o.toString()).putString("baseSeen", s.toString()).putString("baseDays", dj.toString()).apply();
            roomsDirty = false;
        } catch (Exception ignored) { }
    }

    /** 기준 전체 지우기: '지우기'를 직접 써야 지워지고, 지우기 직전 자료는 되돌릴 수 있게 남긴다 */
    void confirmClearAll() {
        final android.widget.EditText in = new android.widget.EditText(this);
        in.setHint("여기에 지우기 라고 쓰세요");
        in.setSingleLine(true);
        android.widget.FrameLayout box = new android.widget.FrameLayout(this);
        box.setPadding(dp(20), dp(4), dp(20), 0);
        box.addView(in);
        AlertDialog dlg = new AlertDialog.Builder(this)
                .setTitle("기준 전체 지우기")
                .setMessage("모든 반의 기준, 학교 장비 등록, 무시 목록을 지웁니다.\n\n정말 지우려면 아래 칸에 '지우기'라고 쓰세요.")
                .setView(box)
                .setPositiveButton("지우기", (d, w) -> {
                    snapshotBase("기준 전체 지우기 전");
                    rooms.clear(); baseSeen.clear(); rebuildBaseline(); saveRooms(); render(System.currentTimeMillis());
                    new AlertDialog.Builder(this).setTitle("지웠습니다")
                            .setMessage("잘못 지웠으면 '되돌리기'를 누르세요. 나중에도 이 화면 아래 '예전 기준으로 되돌리기'로 살릴 수 있습니다.")
                            .setPositiveButton("확인", null)
                            .setNegativeButton("되돌리기", (d2, w2) -> restoreSnap(0)).show();
                })
                .setNegativeButton("취소", null).create();
        dlg.show();
        final Button ok = dlg.getButton(AlertDialog.BUTTON_POSITIVE);
        ok.setEnabled(false);
        in.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
            public void onTextChanged(CharSequence s, int a, int b, int c) { }
            public void afterTextChanged(android.text.Editable s) { ok.setEnabled("지우기".equals(s.toString().trim())); }
        });
    }

    // 기준 기록: 기준이 바뀌기 직전 상태를 날짜·시각과 함께 최근 10개까지 남겨, 잘못 쌓았을 때 그 전으로 돌린다
    static final int SNAP_MAX = 20;

    void snapshotBase(String why) {
        try {
            saveRooms();
            org.json.JSONObject snap = new org.json.JSONObject();
            snap.put("t", System.currentTimeMillis());
            snap.put("why", why);
            snap.put("rooms", prefs.getString("rooms", "{}"));
            snap.put("seen", prefs.getString("baseSeen", "{}"));
            snap.put("days", prefs.getString("baseDays", "{}"));
            org.json.JSONArray old = new org.json.JSONArray(prefs.getString("baseHist", "[]"));
            // 반마다 재기 기록이 쌓이면 순회 한 번(10반)에 '기준 전체 지우기 전' 같은 중요한 기록이 밀려났다(2026-12-10 점검).
            // 30분 안에 이어진 재기는 첫 기록(순회 시작 전 상태) 하나로 충분하다.
            boolean surveyWhy = why.endsWith(" 기준 더하기 전") || why.endsWith(" 기준 새로 재기 전");
            if (surveyWhy && old.length() > 0) {
                org.json.JSONObject top = old.getJSONObject(0);
                String tw = top.optString("why");
                if ((tw.endsWith(" 기준 더하기 전") || tw.endsWith(" 기준 새로 재기 전")) && System.currentTimeMillis() - top.optLong("t") < 30 * 60_000L) {
                    prefs.edit().putLong("baseChangedAt", System.currentTimeMillis()).apply();
                    return;
                }
            }
            org.json.JSONArray a = new org.json.JSONArray();
            a.put(snap);
            prefs.edit().putLong("baseChangedAt", System.currentTimeMillis()).apply(); // 기준을 바꿨으면 다음 감시는 이어 쓰지 않고 새로
            for (int i = 0; i < old.length() && a.length() < SNAP_MAX; i++) a.put(old.get(i));
            prefs.edit().putString("baseHist", a.toString()).apply();
        } catch (Exception ignored) { }
    }

    void showBaseHistory() {
        try {
            final org.json.JSONArray a = new org.json.JSONArray(prefs.getString("baseHist", "[]"));
            if (a.length() == 0) { toast("되돌릴 기록이 아직 없습니다. 기준을 쌓거나 잡을 때마다 그 직전 상태가 남습니다."); return; }
            java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("M월 d일 (E) HH:mm", java.util.Locale.KOREA);
            String[] items = new String[a.length()];
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.getJSONObject(i);
                items[i] = f.format(new java.util.Date(o.getLong("t"))) + "\n" + o.optString("why");
            }
            new AlertDialog.Builder(this).setTitle("어느 때로 되돌릴까요?")
                    .setItems(items, (d, which) -> new AlertDialog.Builder(this)
                            .setTitle(items[which].replace("\n", " · "))
                            .setItems(new String[]{"한 곳만 되돌리기 (교무실, 1학년 3반 등)", "모든 곳 되돌리기 (반·장소·복도·자동 쌓기 전부)"}, (d2, w2) -> {
                                if (w2 == 0) pickSnapPlace(which);
                                else new AlertDialog.Builder(this).setTitle("모든 곳 되돌리기")
                                        .setMessage("모든 반·장소의 기준이 이 때로 돌아갑니다. 지금 상태도 기록에 남으니 다시 돌아올 수 있습니다.")
                                        .setPositiveButton("되돌리기", (d3, w3) -> restoreSnap(which))
                                        .setNegativeButton("취소", null).show();
                            })
                            .setNegativeButton("취소", null).show())
                    .setNegativeButton("닫기", null).show();
        } catch (Exception e) { toast("기록을 읽지 못했습니다."); }
    }

    /** 기록 하나에서 한 곳(반·장소)만 골라 그때로 되돌린다. 나머지 곳은 그대로. */
    void pickSnapPlace(int idx) {
        try {
            org.json.JSONArray a = new org.json.JSONArray(prefs.getString("baseHist", "[]"));
            org.json.JSONObject snapRooms = new org.json.JSONObject(a.getJSONObject(idx).getString("rooms"));
            java.util.TreeSet<Integer> codes = new java.util.TreeSet<>(rooms.keySet());
            java.util.Iterator<String> it = snapRooms.keys();
            while (it.hasNext()) codes.add(Integer.parseInt(it.next()));
            codes.remove(ROOM_IGNORED);
            if (codes.isEmpty()) { toast("되돌릴 곳이 없습니다."); return; }
            final Integer[] cs = codes.toArray(new Integer[0]);
            String[] names = new String[cs.length];
            for (int i = 0; i < cs.length; i++) {
                org.json.JSONObject r = snapRooms.optJSONObject(String.valueOf(cs[i]));
                int then = r == null || r.optJSONArray("k") == null ? 0 : realCount(toList(r.optJSONArray("k")));
                RoomBase cur = rooms.get(cs[i]);
                int nowN = cur == null ? 0 : realCount(cur.keys);
                names[i] = roomLabel(cs[i]) + "  (그때 신호 " + then + "개 → 지금 " + nowN + "개)";
            }
            new AlertDialog.Builder(this).setTitle("어느 곳을 되돌릴까요?")
                    .setItems(names, (d, w) -> restoreSnapPlace(idx, cs[w], snapRooms))
                    .setNegativeButton("취소", null).show();
        } catch (Exception e) { toast("기록을 읽지 못했습니다."); }
    }

    static ArrayList<String> toList(org.json.JSONArray ja) {
        ArrayList<String> l = new ArrayList<>();
        for (int i = 0; i < ja.length(); i++) l.add(ja.optString(i));
        return l;
    }

    void restoreSnapPlace(int idx, int code, org.json.JSONObject snapRooms) {
        try {
            snapshotBase(roomLabel(code) + " 한 곳 되돌리기 전");
            org.json.JSONObject curRooms = new org.json.JSONObject(prefs.getString("rooms", "{}"));
            org.json.JSONObject r = snapRooms.optJSONObject(String.valueOf(code));
            if (r == null) curRooms.remove(String.valueOf(code)); else curRooms.put(String.valueOf(code), r);
            prefs.edit().putString("rooms", curRooms.toString()).apply();
            rooms.clear(); baseSeen.clear(); baseDays.clear();
            loadRooms(); rebuildBaseline(); saveRooms();
            toast(roomLabel(code) + " 기준만 그때로 되돌렸습니다.");
            render(System.currentTimeMillis());
        } catch (Exception e) { toast("되돌리지 못했습니다."); }
    }

    void restoreSnap(int idx) {
        try {
            org.json.JSONArray a = new org.json.JSONArray(prefs.getString("baseHist", "[]"));
            if (idx >= a.length()) { toast("되돌릴 기록이 없습니다."); return; }
            org.json.JSONObject o = a.getJSONObject(idx);
            if (collecting()) { collectUntil = 0; prefs.edit().putLong("collectUntil", 0).apply(); }
            snapshotBase("되돌리기 전 (" + o.optString("why") + " 로 되돌림)");
            // 되돌리는 건 '기준 목록'뿐이다. 마지막으로 본 시각·본 날은 지금 것이 더 새롭다 — 옛 값으로 덮으면
            // 요즘도 잡히는 기기가 '3일 안 보임·30일 안 보임'으로 판정돼 되돌리자마자 지워졌다(2026-12-10 점검)
            org.json.JSONObject seen = new org.json.JSONObject(o.getString("seen"));
            for (Map.Entry<String, Long> e : baseSeen.entrySet()) if (seen.optLong(e.getKey(), 0) < e.getValue()) seen.put(e.getKey(), (long) e.getValue());
            org.json.JSONObject days = new org.json.JSONObject(o.getString("days"));
            for (Map.Entry<String, int[]> e : baseDays.entrySet()) {
                String old = days.optString(e.getKey(), null);
                days.put(e.getKey(), fmtDays(old == null ? e.getValue() : mergeDays(parseDays(old), e.getValue())));
            }
            prefs.edit().putString("rooms", o.getString("rooms")).putString("baseSeen", seen.toString())
                    .putString("baseDays", days.toString()).apply();
            rooms.clear(); baseSeen.clear(); baseDays.clear();
            loadRooms(); rebuildBaseline(); saveRooms();
            toast("기준을 되돌렸습니다.");
            render(System.currentTimeMillis());
        } catch (Exception e) { toast("되돌리지 못했습니다."); }
    }

    boolean roomsBad = false;
    void loadRooms() {
        long now = System.currentTimeMillis();
        roomsBad = false;
        try {
            org.json.JSONObject s = new org.json.JSONObject(prefs.getString("baseSeen", "{}"));
            java.util.Iterator<String> it = s.keys();
            while (it.hasNext()) { String k = it.next(); baseSeen.put(k, s.getLong(k)); }
            String raw = prefs.getString("rooms", null);
            if (raw != null) {
                org.json.JSONObject o = new org.json.JSONObject(raw);
                java.util.Iterator<String> rk = o.keys();
                while (rk.hasNext()) {
                    String code = rk.next();
                    try { // 한 곳이 깨져도 나머지 곳은 읽는다(전엔 하나 실패에 뒤쪽 반 기준이 통째로 빠진 채 저장됐다, 2026-12-10)
                    org.json.JSONObject r = o.getJSONObject(code);
                    RoomBase rb = roomOf(Integer.parseInt(code));
                    rb.t = r.optLong("t");
                    org.json.JSONArray ka = r.optJSONArray("k");
                    if (ka != null) for (int i = 0; i < ka.length(); i++) rb.keys.add(ka.getString(i));
                    org.json.JSONObject fp = r.optJSONObject("fp");
                    if (fp != null) { java.util.Iterator<String> fi = fp.keys(); while (fi.hasNext()) { String f = fi.next(); rb.fp.put(f, fp.getDouble(f)); } }
                    org.json.JSONArray sca = r.optJSONArray("sc");
                    if (sca != null) for (int si = 0; si < sca.length(); si++) {
                        org.json.JSONObject vj = sca.getJSONObject(si); HashMap<String, Double> v = new HashMap<>();
                        java.util.Iterator<String> vi = vj.keys(); while (vi.hasNext()) { String f = vi.next(); v.put(f, vj.getDouble(f)); }
                        rb.scans.add(v);
                    }
                    } catch (Exception badRoom) { roomsBad = true; }
                }
            } else if (!baseline.isEmpty()) {
                // 예전 버전 기준은 '이전 기준'으로 옮긴다
                RoomBase rb = roomOf(ROOM_LEGACY);
                rb.t = now;
                rb.keys.addAll(baseline);
            }
        } catch (Exception e) { roomsBad = true; }
        // 읽다 깨진 게 있으면 원본을 따로 남긴다 — 아래 저장이 원본을 덮어도 되살릴 수 있게
        if (roomsBad) { prefs.edit().putString("roomsBadRaw", prefs.getString("rooms", "")).putLong("roomsBadAt", now).apply(); toast("반별 기준 일부를 읽지 못했습니다. 원본은 따로 보관했습니다."); }
        try {
            org.json.JSONObject dj = new org.json.JSONObject(prefs.getString("baseDays", "{}"));
            java.util.Iterator<String> di = dj.keys();
            while (di.hasNext()) { String k = di.next(); baseDays.put(k, parseDays(dj.getString(k))); }
        } catch (Exception ignored) { }
        // 30일 넘게 안 잡힌 항목 정리 (날짜가 없는 항목은 오늘부터 센다)
        for (Map.Entry<Integer, RoomBase> en : rooms.entrySet()) {
            if (en.getKey() == ROOM_SCHOOL) continue; // 사람이 확인한 학교 장비는 자동으로 지우지 않는다
            en.getValue().keys.removeIf(k -> {
                Long t = baseSeen.get(k);
                if (t == null) { baseSeen.put(k, now); return false; }
                // 블루투스 주소가 하루만 보이고 3일 동안 안 나오면 '주소가 바뀐 흔적'으로 보고 지운다(폰 한 대가 하루에 수십 개를 남김)
                if (k.startsWith("B:") && daysOf(k) <= 1 && now - t > 3L * 24 * 3600 * 1000) return true;
                return now - t > KEEP_MS;
            });
        }
        try {
            org.json.JSONObject lb = new org.json.JSONObject(prefs.getString("labels", "{}"));
            java.util.Iterator<String> li = lb.keys();
            while (li.hasNext()) { String k = li.next(); labels.put(k, lb.getString(k)); }
        } catch (Exception ignored) { }
        rooms.values().removeIf(rb -> rb.keys.isEmpty());
        rebuildBaseline();
        saveRooms();
    }

    // 기준 재기(누적): 순회는 반 앞 20초, 교실 고정은 교실 가운데 60초
    boolean surveying = false;
    TextView surveyHead; // 기준 화면 ② 제목: 모드에 따라 바뀐다(2026-12-07 사용자)
    long surveyEnd = 0, surveyStart = 0;
    int surveyCode = 0;

    /**
     * 기준 재는 시간: 와이파이 검색이 4초마다 되면(쓰로틀링 꺼짐) 순회 20초로 5번쯤 검색돼 충분하다.
     * 2분에 4번 제한(안드로이드 9, 쓰로틀링 켜짐)이면 20초에 1~2번뿐이라 60초로 늘린다. 교실 고정은 60초.
     */
    long surveyMs() {
        boolean slow = Build.VERSION.SDK_INT == 28 || wifiThrottled;
        return patrol && !slow ? 20_000 : 60_000;
    }

    void startSurvey(boolean replace) {
        if (!hasPerms()) { askPermissions(); return; }
        if (surveying || measuring) { toast(surveying ? "지금 " + roomName(surveyCode) + " 기준을 재는 중입니다." : "지금 '이 반 앞에서 재기' 중입니다."); return; }
        if (mode == MODE_WATCH) { toast("감시 중에는 기준을 잴 수 없습니다. 감시를 멈춘 뒤 재 주세요."); return; }
        if (mode == MODE_BASELINE) { toast("기준 잡기가 끝난 뒤에 재 주세요."); return; }
        surveyCode = loc();
        snapshotBase(roomName(surveyCode) + (replace ? " 기준 새로 재기 전" : " 기준 더하기 전"));
        if (replace) { rooms.remove(surveyCode); rebuildBaseline(); }
        mbuf.clear();
        surveying = true;
        surveyStart = System.currentTimeMillis();
        surveyEnd = surveyStart + surveyMs();
        stopBle(); startBle(); kickWifiScan();
        // 목록 아래에서 눌렀을 때도 시작된 걸 알게(진행 표시는 위 칸과 그 줄 버튼에)
        toast(roomName(surveyCode) + (replace ? " 기준 다시 재기" : " 기준 누적") + " 시작 · " + surveyMs() / 1000 + "초 동안 가만히 계세요");
        render(surveyStart);
    }

    void finishSurvey() {
        surveying = false;
        long now = System.currentTimeMillis();
        RoomBase rb = roomOf(surveyCode);
        rb.t = now;
        int n = 0;
        HashMap<String, Double> scanVec = new HashMap<>();
        for (Map.Entry<String, ArrayList<Integer>> e : mbuf.entrySet()) {
            Dev d = devs.get(e.getKey());
            if (d == null || e.getValue().isEmpty() || !baseWorthy(d)) continue;
            for (String k : new String[]{d.key, nameKey(d), vendorKey(d)}) {
                if (k == null) continue;
                rb.keys.add(k);
                baseSeen.put(k, now);
                markDay(k);
            }
            if (d.wifi && !isRandomMac(d)) { // 지문은 고정된 학교 공유기(고유 주소)만
                ArrayList<Integer> l = e.getValue();
                Collections.sort(l);
                scanVec.put(d.key, (double) l.get(l.size() / 2));
            }
            n++;
        }
        if (!scanVec.isEmpty()) {
            rb.scans.add(scanVec);
            while (rb.scans.size() > 10) rb.scans.remove(0);
            // 대표 지문 = 회차별 값의 중앙값(이번에 안 보인 옛 공유기 값이 남아 있지 않게 회차 기준으로 다시 계산)
            rb.fp.clear();
            HashMap<String, ArrayList<Double>> all = new HashMap<>();
            for (HashMap<String, Double> v : rb.scans) for (Map.Entry<String, Double> f : v.entrySet()) {
                ArrayList<Double> l2 = all.get(f.getKey()); if (l2 == null) { l2 = new ArrayList<>(); all.put(f.getKey(), l2); } l2.add(f.getValue());
            }
            for (Map.Entry<String, ArrayList<Double>> f : all.entrySet()) {
                // 절반 넘는 회차에서 보인 공유기만
                if (f.getValue().size() * 2 < rb.scans.size()) continue;
                Collections.sort(f.getValue());
                rb.fp.put(f.getKey(), f.getValue().get(f.getValue().size() / 2));
            }
        }
        mbuf.clear();
        if (rb.keys.isEmpty()) rooms.remove(surveyCode);
        rebuildBaseline();
        saveRooms();
        buzz(new long[]{0, 80});
        toast(roomName(surveyCode) + " 기준 " + n + "개 저장" + (patrol ? ". 다음 반으로 넘어갑니다." : "."));
        if (patrol && grade != 9) setRoom(room + 1); else render(now);
    }

    void removeRoom(int code) {
        rooms.remove(code);
        rebuildBaseline();
        saveRooms();
        render(System.currentTimeMillis());
    }

    String roomLabel(int code) {
        return code == ROOM_LEGACY ? "이전 버전 기준" : code == ROOM_IGNORED ? "예전에 무시한 기기"
                : code == ROOM_SCHOOL ? "학교 장비 (확인됨)" : code == ROOM_AUTO ? "방과 후 자동 쌓기" : roomName(code);
    }

    /** 와이파이·블루투스를 나눠 적는다(2026-12-09 사용자: 쌓이는 게 어느 쪽인지 구분이 안 됨) */
    static String splitCount(java.util.Collection<String> keys) {
        int w = 0, b = 0;
        for (String k : keys) { if (k.startsWith("W:")) w++; else if (k.startsWith("B:")) b++; }
        return "와이파이 " + w + " · 블루투스 " + b;
    }
    static int realCount(java.util.Collection<String> keys) {
        int n = 0;
        for (String k : keys) if (k.startsWith("W:") || k.startsWith("B:")) n++;
        return n;
    }

    void renderBasePane(long now) {
        int multi = 0, single = 0;
        for (String k : baseline) if (k.startsWith("W:") || k.startsWith("B:")) { if (daysOf(k) >= 2) multi++; else single++; }
        // (맨 위 설명 네 줄은 지움, 2026-12-06 사용자)
        boolean col = collecting();
        btnCollect.setText(col ? "쌓는 중" : "시작");
        styleBtn(btnCollect, col ? NAVY2 : LIME, col ? LIME : NAVY);
        if (col) btnCollect.setBackground(round(NAVY2, 14, LIME));
        styleBtn(btnCollectStop, col ? ORANGE : NAVY2, col ? WHITE : DIM);
        RoomBase auto = rooms.get(ROOM_AUTO);
        String autoN = auto == null ? "" : "\n쌓인 것: " + splitCount(auto.keys);
        collectInfo.setText((col ? Math.max(1, (collectUntil - System.currentTimeMillis()) / 60000) + "분 남음 · 학생이 없을 때 화면을 켠 채 학교를 돌아다니세요"
                : mode == MODE_WATCH && collectUntil > System.currentTimeMillis() ? "감시 중에는 쉬고, 감시를 멈추면 이어집니다" : "학생이 없을 때 시작하고 돌아다니세요 (2시간 뒤 저절로 멈춤)") + autoN);
        styleBtn(btnModePatrol, patrol ? SKY : NAVY2, patrol ? NAVY : WHITE);
        styleBtn(btnModeFixed, !patrol ? SKY : NAVY2, !patrol ? NAVY : WHITE);
        baseRoomText.setText(roomName(loc()) + (grade == 9 ? "" : patrol ? " 앞" : " 교실"));
        styleGradeButtons(gradeBtns2);
        styleClassButtons(classBtns2, classRow2);
        if (surveyHead != null) surveyHead.setText(patrol ? "반 앞에서 기준 재기" : "교실 안에서 기준 재기 (빈 교실 가운데)");
        if (surveying) {
            btnSurvey.setText("재는 중 " + Math.max(1, (surveyEnd - now + 999) / 1000) + "초 · 가만히 서 계세요");
            btnSurvey.setEnabled(false);
            styleBtn(btnSurvey, SKY, NAVY);
        } else {
            RoomBase cur = rooms.get(loc());
            btnSurvey.setText((cur == null ? "여기서 기준 재기" : "여기서 기준 더하기") + " (" + (surveyMs() / 1000) + "초)");
            btnSurvey.setEnabled(true);
            styleBtn(btnSurvey, LIME, NAVY);
        }
        roomList.removeAllViews();
        if (rooms.isEmpty()) roomList.addView(label("아직 잰 곳이 없습니다. 위에서 학년·반을 고르고 '여기서 기준 재기'를 누르세요.", 14, DIM, false));
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("M/d HH:mm", Locale.KOREA);
        for (Map.Entry<Integer, RoomBase> e : rooms.entrySet()) {
            final int code = e.getKey();
            LinearLayout r = new LinearLayout(this);
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding(dp(12), dp(10), dp(12), dp(10));
            r.setBackground(round(NAVY2, 12));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.bottomMargin = dp(8);
            LinearLayout mid = new LinearLayout(this);
            mid.setOrientation(LinearLayout.VERTICAL);
            mid.addView(label(roomLabel(code), 17, WHITE, true));
            mid.addView(label(splitCount(e.getValue().keys) + " · " + f.format(new java.util.Date(e.getValue().t)), 13, DIM, false));
            r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));
            if (code > 0) {
                boolean busy = surveying && surveyCode == code;
                String left = busy ? "재는 중 " + Math.max(1, (surveyEnd - now + 999) / 1000) + "초" : null;
                Button again = btn(busy ? left : "다시 재기", NAVY, LIME);
                again.setTextSize(13);
                again.setOnClickListener(v -> { grade = code / 100; room = code % 100;
                    prefs.edit().putInt("grade", grade).putInt("room", room).apply(); startSurvey(true); });
                r.addView(again, new LinearLayout.LayoutParams(-2, dp(40)));
                Button add = btn(busy ? left : "누적하기", busy ? LIME : NAVY, busy ? NAVY : LIME);
                add.setTextSize(13);
                add.setOnClickListener(v -> { grade = code / 100; room = code % 100;
                    prefs.edit().putInt("grade", grade).putInt("room", room).apply(); startSurvey(false); });
                LinearLayout.LayoutParams alp2 = new LinearLayout.LayoutParams(-2, dp(40));
                alp2.leftMargin = dp(8);
                r.addView(add, alp2);
            }
            if (code == ROOM_SCHOOL) {
                Button see = btn("목록 보기", NAVY, LIME);
                see.setTextSize(13);
                see.setOnClickListener(v -> showSchoolList());
                r.addView(see, new LinearLayout.LayoutParams(-2, dp(40)));
            }
            if (code > 0 || code == ROOM_LEGACY) {
                Button mvB = btn("장소 바꾸기", NAVY, SKY);
                mvB.setTextSize(13);
                mvB.setOnClickListener(v -> askPlaceName(to -> moveRoom(code, to)));
                LinearLayout.LayoutParams mlp2 = new LinearLayout.LayoutParams(-2, dp(40));
                mlp2.leftMargin = dp(8);
                r.addView(mvB, mlp2);
            }
            Button del = btn("지우기", NAVY, ORANGE);
            del.setTextSize(13);
            del.setOnClickListener(v -> new AlertDialog.Builder(this)
                    .setTitle(roomLabel(code) + " 기준 지우기")
                    .setMessage("이 곳에서 잰 기준만 지웁니다. 다른 반에서도 잡힌 신호는 그대로 남습니다.")
                    .setPositiveButton("지우기", (d, w) -> removeRoom(code))
                    .setNegativeButton("취소", null).show());
            LinearLayout.LayoutParams dlp2 = new LinearLayout.LayoutParams(-2, dp(40));
            dlp2.leftMargin = dp(8);
            r.addView(del, dlp2);
            roomList.addView(r, lp);
        }
    }

    /**
     * 엑셀 파일을 만들어 '공유'로 넘긴다 → 드라이브(드라이브에 저장)·카톡·메일 등 고르기.
     * 예전 '저장 위치 고르기' 창으로 구글 드라이브를 고르면 파일이 안 올라가는 일이 있었다(2026-11-30 사용자, 공유는 됨).
     */
    void saveCsv() {
        saveLog();
        if (ledgerDirty) saveLedger();
        try {
            java.io.File dir = new java.io.File(getCacheDir(), "share");
            dir.mkdirs();
            String name = "시험감독기록_" + new java.text.SimpleDateFormat("yyyyMMdd_HHmm", Locale.KOREA).format(new java.util.Date()) + ".csv";
            java.io.File f = new java.io.File(dir, name);
            try (OutputStream o = new java.io.FileOutputStream(f)) { o.write(csv().getBytes("UTF-8")); }
            android.net.Uri u = android.net.Uri.parse("content://" + FileShare.AUTH + "/" + android.net.Uri.encode(name));
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType("text/csv");
            i.putExtra(Intent.EXTRA_STREAM, u);
            i.putExtra(Intent.EXTRA_SUBJECT, name);
            i.setClipData(android.content.ClipData.newRawUri(name, u));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(i, "엑셀 파일 보내기 (드라이브에 저장 추천)"));
        } catch (Exception e) { toast("파일을 만들지 못했습니다."); }
    }

    void shareSummary() {
        Intent i = new Intent(Intent.ACTION_SEND);
        i.setType("text/plain");
        i.putExtra(Intent.EXTRA_SUBJECT, "시험감독 레이더 기록");
        i.putExtra(Intent.EXTRA_TEXT, summary());
        startActivity(Intent.createChooser(i, "기록 보내기"));
    }

    double findShow = Double.NaN;                      // 찾기 화면에 보여 주는 다듬은 세기
    final ArrayList<double[]> findTrack = new ArrayList<>(); // [시각, 다듬은 세기]

    /** 최근 2초(모자라면 4초) 원본 값 중 상위 20% 지점. 반사로 순간 약해지는 값을 버린다. */
    static double stableRssi(Dev d, long now) {
        ArrayList<Integer> v = new ArrayList<>();
        for (long[] s : d.raw) if (now - s[0] <= 2000) v.add((int) s[1]);
        if (v.size() < 3) { v.clear(); for (long[] s : d.raw) if (now - s[0] <= 4000) v.add((int) s[1]); }
        if (v.isEmpty()) return d.ema;
        Collections.sort(v);
        return v.get(Math.min(v.size() - 1, (int) Math.floor(v.size() * 0.8)));
    }

    double avgTrack(long now, long fromAgo, long toAgo) {
        double s = 0; int n = 0;
        for (double[] p : findTrack) { long age = now - (long) p[0]; if (age >= fromAgo && age <= toAgo) { s += p[1]; n++; } }
        return n == 0 ? Double.NaN : s / n;
    }

    /** 1m 에서의 대략 세기. 애플 '사용 중' 신호는 송신 세기를 8·12dBm 로 크게 적어 보내 바로 앞도 20~30m 로 나왔다(2026-12-06 집 실측) → -55~-75 사이로 묶는다 */
    static double bleRef(Dev d) {
        // 무선 이어폰은 송신이 약하고 머리가 가려서 귀에 꽂은 채 바로 옆에서도 -70 안팎(2026-12-06 집 실측: 에어팟 바로 앞인데 6m로 나옴)
        // 단, 주인 폰과 떨어진 에어팟의 '나의 찾기' 신호는 훨씬 세다(2026-12-06 13:13 실측: 닫힌 방 너머 -57~-62인데 '1m 안'으로 나옴)
        if (isEarphone(d) && d.typeLong != null && d.typeLong.contains("나의 찾기")) return -59;
        if (isEarphone(d)) return -78; // 실측: 귀에 꽂고 바로 앞 -76~-81
        if (d.txPower < -30 || d.txPower > 20) return -59;
        return Math.max(-75, Math.min(-55, d.txPower - 41));
    }

    static double metersOf(Dev d, double rssi) {
        double ref = d.wifi ? -40 : bleRef(d);
        double n = d.wifi ? 2.7 : 2.2;
        return Math.max(0.1, Math.min(30, Math.pow(10, (ref - rssi) / (10 * n))));
    }

    /**
     * 찾는 대상은 '주소 하나'가 아니라 '같은 묶음'(같은 이름, 또는 같은 제조사·종류의 이름 없는 기기)이다.
     * 주소를 자주 바꾸는 기기(구글·삼성 찾기 신호 등)를 따라가려고. 묶음 중 가장 최근에 들어온 주소를 대표로 쓴다.
     */
    /**
     * 찾는 대상은 '주소 하나'로 고정한다(묶음 전체를 섞으면 다른 기기를 따라갈 수 있음).
     * 대상이 3초 넘게 끊겼고, 같은 묶음에서 그 직후(8초 안) 새 주소가 비슷한 세기(8dB 안)로 나타났을 때만 넘어간다.
     */
    Dev findTarget() {
        Dev t = devs.get(findKey);
        if (t == null || t.wifi || findGroup == null) return t;
        long now = System.currentTimeMillis();
        if (now - t.lastSeen <= 3000 && findNote.startsWith("신호가 끊겼")) findNote = "";
        if (now - t.lastSeen > 3000) {
            Dev next = null;
            int cands = 0;
            for (Dev o : devs.values()) {
                if (o == t || !kindKey(o).equals(findGroup)) continue;
                long gap = o.firstSeen - t.lastSeen;
                if (gap < 0 || gap > 8000 || now - o.lastSeen > 3000) continue;
                if (!Double.isNaN(findShow) && Math.abs(recentMed(o, now) - findShow) > 8) continue;
                cands++;
                if (next == null || o.firstSeen < next.firstSeen) next = o;
            }
            if (cands > 1) {
                // 비슷한 새 주소가 여럿이면 어느 것인지 모른다: 따라가지 않고 알린다(새 기기는 감시 화면 카드로 다시 뜬다)
                findNote = "신호가 끊겼고, 비슷한 새 주소가 " + cands + "개 생겼습니다. 어느 것인지 몰라 따라가지 않았습니다. 뒤로 가서 카드에서 다시 고르세요.";
                return t;
            }
            if (next != null) {
                findKey = next.key;
                acked.add(next.key);
                resetFindMeasure();
                findNote = "주소가 바뀐 것 같아 따라갔습니다 (같은 기기인지는 추정). 최고점·자리 비교·방향은 새로 잽니다.";
                return next;
            }
            findNote = "신호가 끊겼습니다. 다시 잡히면 이어서 보여 드립니다.";
        }
        return t;
    }

    String findGroup = null, findNote = "";
    long findBucket = 0, findLastWifi = 0;

    /**
     * 다듬기: 0.5초 구간마다 원본 값의 중앙값 → 새 구간마다 0.5 비율로 이어 붙인다.
     * 화면을 다시 그릴 때가 아니라 '새 관측 구간'이 생길 때만 앞으로 나아간다.
     */
    void updateFindFilter(Dev d, long now) {
        if (d.wifi) {
            if (d.lastSeen > findLastWifi) { findLastWifi = d.lastSeen; pushFind(d.ema, d.lastSeen); }
            return;
        }
        long cur = now / 500;
        long b0 = findBucket == 0 ? cur - 4 : findBucket + 1;
        for (long b = b0; b < cur; b++) {
            ArrayList<Integer> v = new ArrayList<>();
            for (long[] s : d.raw) if (s[0] / 500 == b) v.add((int) s[1]);
            if (v.isEmpty()) continue;
            Collections.sort(v);
            pushFind(v.get(v.size() / 2), (b + 1) * 500);
        }
        findBucket = cur - 1;
    }

    void pushFind(double v, long t) {
        findShow = Double.isNaN(findShow) ? v : findShow * 0.5 + v * 0.5;
        findTrack.add(new double[]{t, findShow});
        while (!findTrack.isEmpty() && t - findTrack.get(0)[0] > 8000) findTrack.remove(0);
    }

    void renderFinder(long now) {
        Dev d = findTarget();
        if (d == null) { closeFinder(); return; }
        long ago = (now - d.lastSeen) / 1000;
        updateFindFilter(d, now);
        if (Double.isNaN(findShow)) findShow = d.ema;
        double m = metersOf(d, findShow);
        int lv = score(findShow);
        // 출렁이는 숫자보다 말로 된 구간을 먼저 보여 준다
        String level = lv >= 75 ? "아주 가깝다" : lv >= 60 ? "가깝다" : lv >= 45 ? "중간" : lv >= 30 ? "조금 멀다" : "멀다";
        findName.setText(plainTitle(d) + "\n지금: " + level + "  (아래 숫자는 신호 점수, 클수록 가까움)");
        if (spotting) {
            btnSpot.setText("재는 중… 가만히 계세요");
            btnSpot.setEnabled(false);
            if (now >= spotEnd && finishSpot(d, now)) { btnSpot.setEnabled(true); btnSpot.setText("다음 자리에서 3초 재기 (앞 자리와 비교)"); }
        }
        if (isGone(d, now)) {
            findDist.setText("—");
            findDist.setTextColor(DIM);
            findTrend.setText("최근 미수신 · 마지막으로 잡힌 지 " + ago + "초\n기기를 껐거나, 가려졌거나, 잠깐 안 잡힌 것일 수 있습니다.");
            findTrend.setTextColor(DIM);
        } else {
            int sc = score(findShow);
            findDist.setText(String.valueOf(sc));
            findDist.setTextColor(sc >= 80 ? ORANGE : sc >= 55 ? LIME : WHITE);
            String dist = "거리 추정 " + fineDist(m) + "  ·  ";
            int dir;
            if (d.wifi) {
                // 와이파이는 새 검색 값 두 개로만 비교한다(그 사이엔 '기다리는 중')
                int hs = d.hist.size();
                if (hs < 2 || now - d.lastSeen > 15_000) dir = 9;
                else { double df = d.hist.get(hs - 1)[1] - d.hist.get(hs - 2)[1]; dir = df >= 2 ? 1 : df <= -2 ? -1 : 0; }
            } else {
                // 블루투스: 최근 2초와 그 앞 2초를 비교(4dB 넘게 차이 날 때만 방향 표시, 작은 흔들림은 '그대로')
                double recent = avgTrack(now, 0, 2000), before = avgTrack(now, 2000, 4000);
                if (Double.isNaN(recent) || Double.isNaN(before)) dir = 0;
                else { double df = recent - before; dir = df >= 4 ? 1 : df <= -4 ? -1 : 0; }
            }
            if (dir == 1) { findTrend.setText(dist + "▲ 가까워지는 중"); findTrend.setTextColor(LIME); }
            else if (dir == -1) { findTrend.setText(dist + "▼ 멀어지는 중"); findTrend.setTextColor(ORANGE); }
            else if (dir == 9) { findTrend.setText(dist + "새 값 기다리는 중"); findTrend.setTextColor(DIM); }
            else { findTrend.setText(dist + "● 그대로"); findTrend.setTextColor(WHITE); }
        }
        if (btnDir != null) {
            if (dirScanning) {
                btnDir.setText("도는 중 " + Math.max(1, (dirEnd - now + 999) / 1000) + "초 · 천천히 한 바퀴");
                btnDir.setEnabled(false);
            } else {
                btnDir.setText(Double.isNaN(prevAz) ? "방향 찾기 (제자리에서 천천히 한 바퀴, 20초)" : "한 번 더 돌기 (확인용)");
                btnDir.setEnabled(true);
            }
            btnDir.setVisibility(d.wifi ? View.GONE : View.VISIBLE);
        }
        findRaw.setText((findNote.isEmpty() ? "" : findNote + "\n") + peakLine(d) + d.kind
                + "\n같은 자세로 한 걸음 옮기고, 2~3초 멈춰서 숫자를 비교하세요. 커지는 쪽이 가까운 쪽입니다."
                + (d.wifi ? (Build.VERSION.SDK_INT == 28 || wifiThrottled
                        ? "\n와이파이는 30초마다 갱신됩니다. 블루투스보다 천천히 움직이세요."
                        : "\n와이파이는 4초마다 갱신되어 조금 늦게 반응합니다.") : ""));
        // 막대: -95(0%) ~ -35(100%)
        double pct = Math.max(0.03, Math.min(1, ((Double.isNaN(findShow) ? d.ema : findShow) + 95) / 60.0));
        View parent = (View) findBarFill.getParent();
        int w = parent.getWidth();
        if (w > 0) {
            ViewGroup.LayoutParams lp = findBarFill.getLayoutParams();
            lp.width = (int) (w * pct);
            findBarFill.setLayoutParams(lp);
        }
        findBarFill.setBackground(round(m < 1.5 ? ORANGE : LIME, 12));
        // 소리 켬이면 가까울수록 빠르게 삑
        if (sound && tone != null && ago <= 15) {
            long gap = (long) Math.max(250, Math.min(2000, m * 250));
            if (now - lastBeep >= gap) { tone.startTone(ToneGenerator.TONE_PROP_BEEP, 80); lastBeep = now; }
        }
    }

    // ───────────────────────── 화면 만들기 ─────────────────────────

    void buildUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(NAVY);
        root.setOnApplyWindowInsetsListener((v, ins) -> {
            v.setPadding(ins.getSystemWindowInsetLeft(), ins.getSystemWindowInsetTop(),
                    ins.getSystemWindowInsetRight(), ins.getSystemWindowInsetBottom());
            return ins.consumeSystemWindowInsets();
        });

        // ── 겉틀: 제목 + 업데이트 + [감시|기준|기록] 탭 + 각 화면 ──
        shell = new LinearLayout(this);
        shell.setOrientation(LinearLayout.VERTICAL);
        int g = dp(18);
        shell.setPadding(g, g, g, g);
        main = new LinearLayout(this);   // 감시 화면
        main.setOrientation(LinearLayout.VERTICAL);

        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(label("시험감독 레이더", 22, WHITE, true));
        TextView beta = label("베타", 12, NAVY, true);
        beta.setBackground(round(LIME, 8));
        beta.setPadding(dp(8), dp(2), dp(8), dp(2));
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(-2, -2);
        blp.leftMargin = dp(8);
        top.addView(beta, blp);
        TextView ver = label("v" + myName(), 13, SKY, false);
        ver.setPadding(dp(10), dp(8), dp(4), dp(8));
        ver.setOnClickListener(v -> checkUpdate(true));
        top.addView(ver);
        top.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        TextView help = label("사용법", 14, SKY, true);
        help.setPadding(dp(10), dp(8), dp(4), dp(8));
        help.setOnClickListener(v -> showHelp());
        top.addView(help);
        shell.addView(top);

        btnUpdate = btn("", SKY, NAVY);
        btnUpdate.setVisibility(View.GONE);
        btnUpdate.setOnClickListener(v -> doUpdate());
        LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(-1, dp(50));
        ulp.topMargin = dp(10);
        shell.addView(btnUpdate, ulp);

        LinearLayout pt = hrow(dp(12));
        for (int pi = 0; pi < 3; pi++) {
            final int pp = pi;
            pageBtns[pi] = btn(new String[]{"감시", "기준", "기록"}[pi], NAVY2, WHITE);
            pageBtns[pi].setTextSize(17);
            pageBtns[pi].setOnClickListener(v -> setPage(pp));
            pt.addView(pageBtns[pi], weighted(dp(52), pi == 0 ? 0 : dp(8)));
        }
        shell.addView(pt);

        statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setPadding(dp(20), dp(18), dp(20), dp(18));
        statusCard.setBackground(round(NAVY2, 18));
        status = label("준비", 30, WHITE, true);
        statusSub = label("", 15, WHITE, false);
        statusSub.setPadding(0, dp(4), 0, 0);
        statusCard.addView(status);
        statusCard.addView(statusSub);
        btnAck = btn("경고 확인 (깜빡임 끄기)", WHITE, NAVY);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(-1, dp(48));
        alp.topMargin = dp(12);
        btnAck.setLayoutParams(alp);
        btnAck.setOnClickListener(v -> ackAll());
        statusCard.addView(btnAck);
        btnClearAll = btn("지금 뜬 것 모두 이번만 무시", NAVY, WHITE);
        btnClearAll.setTextSize(14);
        LinearLayout.LayoutParams calp2 = new LinearLayout.LayoutParams(-1, dp(44));
        calp2.topMargin = dp(8);
        btnClearAll.setLayoutParams(calp2);
        btnClearAll.setOnClickListener(v -> new AlertDialog.Builder(this)
                .setTitle("모두 이번만 무시")
                .setMessage("지금 새 신호와 확인 필요에 떠 있는 것을 이번 감시에서 모두 뺍니다. 학생이 이미 있으면 학생 기기도 빠지니 입실 전에만 쓰세요.")
                .setPositiveButton("모두 빼기", (d, w) -> {
                    long now = System.currentTimeMillis();
                    int n = 0;
                    for (Dev o : devs.values()) if (rawAlert(o, now)) { sessionIgnored.add(o.key); n++; }
                    stopFlash();
                    toast(n + "개를 이번 감시에서 뺐습니다.");
                    render(now);
                })
                .setNegativeButton("취소", null).show());
        statusCard.addView(btnClearAll);
        LinearLayout.LayoutParams sclp = new LinearLayout.LayoutParams(-1, -2);
        sclp.topMargin = dp(14);
        main.addView(statusCard, sclp);

        LinearLayout r1 = hrow(dp(12));
        btnBase = btn("", NAVY2, WHITE); // (예전 '기준 잡기' 버튼: 이제 기준 탭으로 옮김, 화면에는 안 붙임)
        // 감시 시작(초록)·멈춤(주황) 같은 크기 정사각형 두 개(2026-11-30 사용자)
        btnWatch = btn("▶\n감시 시작", LIME, NAVY);
        btnWatch.setTextSize(20);
        btnWatch.setOnClickListener(v -> { if (mode != MODE_WATCH) toggleWatch(); });
        btnStopW = btn("■\n멈춤", ORANGE, WHITE);
        btnStopW.setTextSize(20);
        btnStopW.setOnClickListener(v -> { if (mode == MODE_WATCH) toggleWatch(); });
        r1.setGravity(Gravity.CENTER_HORIZONTAL);
        int sq = dp(132);
        r1.addView(btnWatch, new LinearLayout.LayoutParams(sq, sq));
        LinearLayout.LayoutParams stlp = new LinearLayout.LayoutParams(sq, sq);
        stlp.leftMargin = dp(16);
        r1.addView(btnStopW, stlp);
        // 증거 남기기(2026-12-14 사용자): 한 번 = 지금 화면(떠 있는 기기 전부) 사진, 1분 안에 한 번 더 = 카메라 동영상
        btnEvid = btn("📷\n화면 저장", SKY, NAVY);
        btnEvid.setTextSize(18);
        btnEvid.setOnClickListener(v -> evidence());
        LinearLayout.LayoutParams evlp = new LinearLayout.LayoutParams(sq, sq);
        evlp.leftMargin = dp(16);
        r1.addView(btnEvid, evlp);
        main.addView(r1);
        // 앱 안 녹화 미리보기: 찍는 동안에도 감시 화면을 보도록 카메라 앱으로 넘어가지 않는다(2026-12-14 사용자)
        camBox = new android.widget.FrameLayout(this);
        camBox.setVisibility(View.GONE);
        camBox.setBackgroundColor(0xFF000000);
        LinearLayout.LayoutParams cblp = new LinearLayout.LayoutParams(-1, dp(220));
        cblp.topMargin = dp(10);
        main.addView(camBox, cblp);

        // ── 기준 화면 ──
        basePane = new LinearLayout(this);
        basePane.setOrientation(LinearLayout.VERTICAL);
        baseHead = label("", 15, WHITE, false); // (설명 네 줄은 지움, 2026-12-06 사용자) 화면에는 안 붙임
        // ① 감시 방식: 복도 순회 / 교실 고정
        TextView mh = label("감시 방식", 16, SKY, true);
        mh.setPadding(dp(4), dp(14), 0, dp(6));
        basePane.addView(mh);
        LinearLayout mrow = hrow(0);
        btnModePatrol = btn("복도 순회", NAVY2, WHITE);
        btnModeFixed = btn("교실 고정", NAVY2, WHITE);
        btnModePatrol.setTextSize(17);
        btnModeFixed.setTextSize(17);
        btnModePatrol.setOnClickListener(v -> { if (!patrol) togglePatrol(); });
        btnModeFixed.setOnClickListener(v -> { if (patrol) togglePatrol(); });
        mrow.addView(btnModePatrol, weighted(dp(54), 0));
        mrow.addView(btnModeFixed, weighted(dp(54), dp(8)));
        basePane.addView(mrow);
        // ② 반 앞에서 기준 재기
        TextView sth = surveyHead = label("", 16, LIME, true);
        sth.setPadding(dp(4), dp(16), 0, dp(6));
        basePane.addView(sth);
        LinearLayout sbox = new LinearLayout(this);
        sbox.setOrientation(LinearLayout.VERTICAL);
        sbox.setPadding(dp(14), dp(12), dp(14), dp(12));
        sbox.setBackground(round(NAVY2, 14, LIME));
        baseRoomText = label("", 26, WHITE, true);
        baseRoomText.setGravity(Gravity.CENTER);
        sbox.addView(baseRoomText);
        LinearLayout sg = new LinearLayout(this);
        addGradeButtons(sg, gradeBtns2);
        LinearLayout.LayoutParams sglp = new LinearLayout.LayoutParams(-1, -2);
        sglp.topMargin = dp(8);
        sbox.addView(sg, sglp);
        classRow2 = addClassButtons(classBtns2);
        LinearLayout.LayoutParams cr2lp = new LinearLayout.LayoutParams(-1, -2);
        cr2lp.topMargin = dp(6);
        sbox.addView(classRow2, cr2lp);
        btnSurvey = btn("", LIME, NAVY);
        btnSurvey.setTextSize(19);
        btnSurvey.setOnClickListener(v -> startSurvey(false));
        LinearLayout.LayoutParams svlp = new LinearLayout.LayoutParams(-1, dp(66));
        svlp.topMargin = dp(10);
        sbox.addView(btnSurvey, svlp);
        basePane.addView(sbox);
        // ③ 방과 후 자동 쌓기: 시작 / 멈춤
        TextView ch = label("방과 후 자동 쌓기", 16, LIME, true);
        ch.setPadding(dp(4), dp(16), 0, dp(6));
        basePane.addView(ch);
        TextView clh = label("돌아다니기만 하세요 — 걸으며 기준을 쌓습니다. 학생이 없을 때 켜고 학교를 돌면, 여러 날 하면 교사·학교 기기가 '상시 기기'로 쌓입니다.", 13, DIM, false);
        clh.setPadding(dp(4), 0, dp(4), dp(6));
        basePane.addView(clh);
        LinearLayout crow = hrow(0);
        btnCollect = btn("시작", LIME, NAVY);
        btnCollect.setTextSize(17);
        btnCollect.setOnClickListener(v -> { if (!collecting()) toggleCollect(); });
        btnCollectStop = btn("멈춤", NAVY2, ORANGE);
        btnCollectStop.setTextSize(17);
        btnCollectStop.setOnClickListener(v -> { if (collecting()) toggleCollect(); });
        crow.addView(btnCollect, weighted(dp(54), 0));
        crow.addView(btnCollectStop, weighted(dp(54), dp(8)));
        basePane.addView(crow);
        collectInfo = label("", 14, DIM, false);
        collectInfo.setPadding(dp(4), dp(6), dp(4), 0);
        basePane.addView(collectInfo);
        TextView rlh = label("반별 기준", 16, LIME, true);
        rlh.setPadding(dp(4), dp(16), 0, dp(6));
        basePane.addView(rlh);
        roomList = new LinearLayout(this);
        roomList.setOrientation(LinearLayout.VERTICAL);
        basePane.addView(roomList);
        Button clearAll = btn("기준 전체 지우기", NAVY2, ORANGE);
        clearAll.setTextSize(14);
        clearAll.setOnClickListener(v -> confirmClearAll());
        LinearLayout.LayoutParams calp = new LinearLayout.LayoutParams(-1, dp(46));
        calp.topMargin = dp(12);
        basePane.addView(clearAll, calp);
        Button undoClear = btn("예전 기준으로 되돌리기 (날짜별)", NAVY2, LIME);
        undoClear.setTextSize(14);
        undoClear.setOnClickListener(v -> showBaseHistory());
        LinearLayout.LayoutParams uclp = new LinearLayout.LayoutParams(-1, dp(46));
        uclp.topMargin = dp(8);
        basePane.addView(undoClear, uclp);
        TextView mvH = label("다른 태블릿과 자료 옮기기", 16, SKY, true);
        mvH.setPadding(dp(4), dp(18), 0, dp(6));
        basePane.addView(mvH);
        LinearLayout mv = hrow(0);
        Button sendB = btn("다른 태블릿으로 보내기", SKY, NAVY);
        sendB.setTextSize(14);
        sendB.setOnClickListener(v -> sendToOther());
        Button getB = btn("받은 자료 가져오기", SKY, NAVY); // 받는 쪽은 이걸 눌러야 들어간다 — 보내기와 같은 무게로(0.84)
        getB.setTextSize(14);
        getB.setOnClickListener(v -> pickImport());
        mv.addView(sendB, weighted(dp(50), 0));
        mv.addView(getB, weighted(dp(50), dp(8)));
        basePane.addView(mv);
        LinearLayout mv2 = hrow(0);
        Button codeS = btn("번호로 보내기", LIME, NAVY);
        codeS.setTextSize(14);
        codeS.setOnClickListener(v -> sendByCode());
        Button codeG = btn("번호로 받기", LIME, NAVY);
        codeG.setTextSize(14);
        codeG.setOnClickListener(v -> getByCode());
        mv2.addView(codeS, weighted(dp(50), 0));
        mv2.addView(codeG, weighted(dp(50), dp(8)));
        LinearLayout.LayoutParams mv2lp = new LinearLayout.LayoutParams(-1, -2);
        mv2lp.topMargin = dp(8);
        basePane.addView(mv2, mv2lp);
        TextView mvc = label("Quick Share가 안 되면(갤럭시탭 S3 등) 번호로 옮기세요. 두 태블릿 모두 인터넷이 되어야 합니다. 자료는 서버에 10분만 있고, 한 번 받으면 지워집니다.", 13, DIM, false);
        mvc.setPadding(dp(4), dp(4), dp(4), 0);
        basePane.addView(mvc);
        TextView mvt = label("⚠ 받기만 하면 들어가지 않습니다. 받은 태블릿에서 꼭 '받은 자료 가져오기'를 눌러 파일을 고르고 '합치기'를 누르세요.", 15, ORANGE, true);
        mvt.setPadding(dp(4), dp(8), dp(4), 0);
        basePane.addView(mvt);
        mvt = label("보내기를 누르고 'Quick Share'로 옆 태블릿을 고르면 됩니다. 반별 기준·기록이 한 번에 옮겨집니다(합치기는 받는 쪽 학년·반 설정을 그대로 둡니다).", 13, DIM, false);
        mvt.setPadding(dp(4), dp(4), dp(4), 0);
        basePane.addView(mvt);
        TextView setH = label("설정", 16, SKY, true);
        setH.setPadding(dp(4), dp(18), 0, dp(6));
        basePane.addView(setH);

        LinearLayout r2 = hrow(dp(10));
        btnRange = btn("", NAVY2, WHITE);
        btnRange.setTextSize(14);
        btnRange.setOnClickListener(v -> { wide = !wide; prefs.edit().putBoolean("wide", wide).apply(); });
        btnSound = btn("", NAVY2, WHITE);
        btnSound.setTextSize(14);
        btnSound.setOnClickListener(v -> { sound = !sound; prefs.edit().putBoolean("sound", sound).apply(); });
        r2.addView(btnRange, weighted(dp(46), 0));
        basePane.addView(r2);

        btnPatrol = btn("", NAVY2, WHITE);
        btnPatrol.setTextSize(14);
        btnPatrol.setOnClickListener(v -> togglePatrol());
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(-1, dp(46));
        plp.topMargin = dp(10);
        // (복도 순회 버튼은 맨 위 '감시 방식'으로 옮김)

        // 순회 칸: [◀] 3반 앞 [다음 교실 ▶] + 가장 센 새 신호
        patrolBox = new LinearLayout(this);
        patrolBox.setOrientation(LinearLayout.VERTICAL);
        patrolBox.setPadding(dp(14), dp(12), dp(14), dp(12));
        patrolBox.setBackground(round(NAVY2, 14, SKY));
        LinearLayout rr = new LinearLayout(this);
        rr.setGravity(Gravity.CENTER_VERTICAL);
        Button prev = btn("◀", NAVY, WHITE);
        prev.setTextSize(20);
        prev.setOnClickListener(v -> setRoom(room - 1));
        roomText = label("", 26, WHITE, true);
        roomText.setGravity(Gravity.CENTER);
        roomText.setOnLongClickListener(v -> { setRoom(1); return true; });
        Button next = btn("▶", NAVY, WHITE);
        next.setTextSize(20);
        next.setOnClickListener(v -> setRoom(room + 1));
        rr.addView(prev, new LinearLayout.LayoutParams(dp(64), dp(64)));
        rr.addView(roomText, new LinearLayout.LayoutParams(0, -2, 1));
        rr.addView(next, new LinearLayout.LayoutParams(dp(64), dp(64)));
        patrolBox.addView(rr);
        LinearLayout gr = new LinearLayout(this);
        addGradeButtons(gr, gradeBtns);
        LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(-1, -2);
        glp.topMargin = dp(8);
        patrolBox.addView(gr, glp);
        classRow = addClassButtons(classBtns);
        LinearLayout.LayoutParams crlp = new LinearLayout.LayoutParams(-1, -2);
        crlp.topMargin = dp(6);
        patrolBox.addView(classRow, crlp);
        btnMeasure = btn("", SKY, NAVY);
        btnMeasure.setTextSize(20);
        btnMeasure.setOnClickListener(v -> startMeasure());
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(-1, dp(68));
        mlp.topMargin = dp(10);
        patrolBox.addView(btnMeasure, mlp);
        topText = label("", 17, WHITE, true);
        topText.setPadding(0, dp(10), 0, 0);
        patrolBox.addView(topText);
        // '고른 곳'이 있으니 거기서만 감시를 눌러야 하나 헷갈린다(2026-12-14 사용자) → 경고와 상관없음을 먼저 말한다
        TextView ph = label("감시는 아무 곳에서나 시작해도 됩니다 — 경고는 고른 곳과 상관없이 울립니다.\n고른 곳은 기록용입니다: 반을 옮길 때 ▶ 또는 '여기서 재기'를 누르면 기록에 그 반 이름이 맞게 남습니다.", 14, SKY, false);
        ph.setPadding(0, dp(6), 0, 0);
        patrolBox.addView(ph);
        LinearLayout.LayoutParams pblp = new LinearLayout.LayoutParams(-1, -2);
        pblp.topMargin = dp(12);
        main.addView(patrolBox, pblp);

        // ── 기록 화면 ──
        logPane = new LinearLayout(this);
        logPane.setOrientation(LinearLayout.VERTICAL);
        LinearLayout lb = hrow(dp(14));
        Button saveB = btn("엑셀 파일 보내기 (드라이브 저장)", LIME, NAVY);
        saveB.setTextSize(15);
        saveB.setOnClickListener(v -> saveCsv());
        Button shareB = btn("공유", NAVY2, WHITE);
        shareB.setTextSize(15);
        shareB.setOnClickListener(v -> shareSummary());
        lb.addView(saveB, weighted(dp(50), 0));
        lb.addView(shareB, weighted(dp(50), dp(8)));
        logPane.addView(lb);
        logText = label("", 16, WHITE, false);
        logText.setPadding(dp(4), dp(14), dp(4), dp(14));
        logPane.addView(logText);
        Button newLog = btn("기록 비우고 새로 시작", NAVY2, ORANGE);
        newLog.setTextSize(14);
        newLog.setOnClickListener(v -> new AlertDialog.Builder(this)
                .setTitle("기록 비우기")
                .setMessage("지금까지의 감시 기록을 지웁니다. 필요하면 먼저 파일로 저장하세요.")
                .setPositiveButton("비우기", (d, w) -> { log.clear(); watchStart = mode == MODE_WATCH ? System.currentTimeMillis() : 0; saveLog(); render(System.currentTimeMillis()); })
                .setNegativeButton("취소", null).show());
        logPane.addView(newLog, new LinearLayout.LayoutParams(-1, dp(46)));
        // 기기 기록장(주소·횟수 30일치)까지 비우기 — 기준을 새로 잡을 때 시험 삼아 쌓인 기록을 지우려고(2026-11-30 사용자)
        Button clrLedger = btn("기기 기록장(30일치)까지 모두 비우기", NAVY2, ORANGE);
        clrLedger.setTextSize(14);
        clrLedger.setOnClickListener(v -> new AlertDialog.Builder(this)
                .setTitle("기기 기록장 비우기")
                .setMessage("지금까지 쌓인 주소·기기 정보·위치·잡힌 횟수(최대 30일치)와 감시 기록을 모두 지웁니다. 되돌릴 수 없으니 필요하면 먼저 '엑셀 파일 보내기'로 저장하세요.")
                .setPositiveButton("모두 비우기", (d, w) -> {
                    ledger.clear(); roomMax.clear(); minuteSet.clear();
                    ledgerFile().delete();
                    ledgerDirty = false;
                    log.clear(); watchStart = mode == MODE_WATCH ? System.currentTimeMillis() : 0; saveLog();
                    toast("기기 기록장과 감시 기록을 비웠습니다.");
                    render(System.currentTimeMillis());
                })
                .setNegativeButton("취소", null).show());
        LinearLayout.LayoutParams clrLp = new LinearLayout.LayoutParams(-1, dp(46));
        clrLp.topMargin = dp(8);
        logPane.addView(clrLedger, clrLp);

        tip = label("", 14, NAVY, false);
        tip.setBackground(round(LIME, 12));
        tip.setPadding(dp(14), dp(10), dp(14), dp(10));
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(-1, -2);
        tlp.topMargin = dp(12);
        main.addView(tip, tlp);

        // 목록 탭: 와이파이 / 블루투스 / 전체
        LinearLayout tabs = hrow(dp(18));
        for (int ti = 0; ti < 6; ti++) {
            final int tt = ti;
            tabBtns[ti] = btn("", NAVY2, WHITE);
            tabBtns[ti].setTextSize(13);
            tabBtns[ti].setPadding(dp(2), 0, dp(2), 0);
            tabBtns[ti].setOnClickListener(v -> { tab = tt; render(System.currentTimeMillis()); });
            tabs.addView(tabBtns[ti], weighted(dp(48), ti == 0 ? 0 : dp(5)));
        }
        main.addView(tabs);
        View gapV = new View(this);
        main.addView(gapV, new LinearLayout.LayoutParams(1, dp(10)));
        LinearLayout listWrap = new LinearLayout(this);
        listWrap.setOrientation(LinearLayout.VERTICAL);
        // 확인할 신호 카드는 따로 두고 자리를 고정한다(매초 다시 만들지 않음 → 누르려던 버튼이 움직이지 않게)
        cardBox = new LinearLayout(this);
        cardBox.setOrientation(LinearLayout.VERTICAL);
        listWrap.addView(cardBox);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        listWrap.addView(list);
        main.addView(listWrap, new LinearLayout.LayoutParams(-1, -2));

        // 감시 화면 전체를 스크롤되게(휴대폰처럼 화면이 짧으면 목록이 잘리던 문제)
        mainScroll = new ScrollView(this);
        mainScroll.addView(main);
        shell.addView(mainScroll, new LinearLayout.LayoutParams(-1, 0, 1));
        baseScroll = new ScrollView(this);
        baseScroll.addView(basePane);
        shell.addView(baseScroll, new LinearLayout.LayoutParams(-1, 0, 1));
        logScroll = new ScrollView(this);
        logScroll.addView(logPane);
        shell.addView(logScroll, new LinearLayout.LayoutParams(-1, 0, 1));
        // 검색 상태줄은 화면 맨 아래에 고정(어느 탭에서나 보이게)
        baseInfo = label("", 13, DIM, false);
        baseInfo.setPadding(0, dp(8), 0, 0);
        shell.addView(baseInfo);
        root.addView(shell, new FrameLayout.LayoutParams(-1, -1));
        setPage(page);

        // ── 찾기 화면 ──
        findView = new LinearLayout(this);
        findView.setOrientation(LinearLayout.VERTICAL);
        findView.setPadding(g, g, g, g);
        findView.setVisibility(View.GONE);
        Button back = btn("← 목록으로", NAVY2, WHITE);
        back.setOnClickListener(v -> closeFinder());
        findView.addView(back, new LinearLayout.LayoutParams(-2, dp(48)));
        findName = label("", 24, WHITE, true);
        findName.setPadding(0, dp(24), 0, 0);
        findName.setGravity(Gravity.CENTER);
        findView.addView(findName, new LinearLayout.LayoutParams(-1, -2));
        // 휴대폰(가로 600dp 미만)은 큰 숫자를 조금 줄인다
        findDist = label("", getResources().getConfiguration().smallestScreenWidthDp < 600 ? 72 : 96, LIME, true);
        findDist.setGravity(Gravity.CENTER);
        findView.addView(findDist, new LinearLayout.LayoutParams(-1, -2));
        findTrend = label("", 28, WHITE, true);
        findTrend.setGravity(Gravity.CENTER);
        findView.addView(findTrend, new LinearLayout.LayoutParams(-1, -2));
        arrow = label("↑", 110, ORANGE, true);
        arrow.setGravity(Gravity.CENTER);
        arrow.setVisibility(View.INVISIBLE);
        findView.addView(arrow, new LinearLayout.LayoutParams(-1, dp(150)));
        dirText = label("", 14, WHITE, false);
        dirText.setGravity(Gravity.CENTER);
        findView.addView(dirText, new LinearLayout.LayoutParams(-1, -2));
        btnDir = btn("방향 찾기 (제자리에서 천천히 한 바퀴, 20초)", SKY, NAVY);
        btnDir.setOnClickListener(v -> startDir());
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(-1, dp(54));
        dlp.topMargin = dp(8);
        findView.addView(btnDir, dlp);
        // 자리 비교: 멈춰서 3초 재고, 옮겨서 또 재면 앞 자리와 비교(걸으면서 보는 숫자보다 덜 흔들림)
        btnSpot = btn("이 자리에서 3초 재기 (앞 자리와 비교)", LIME, NAVY);
        btnSpot.setTextSize(16);
        btnSpot.setOnClickListener(v -> startSpot());
        LinearLayout.LayoutParams splp = new LinearLayout.LayoutParams(-1, dp(56));
        splp.topMargin = dp(8);
        findView.addView(btnSpot, splp);
        spotText = label("", 16, WHITE, true);
        spotText.setGravity(Gravity.CENTER);
        spotText.setPadding(0, dp(6), 0, 0);
        findView.addView(spotText, new LinearLayout.LayoutParams(-1, -2));
        FrameLayout bar = new FrameLayout(this);
        bar.setBackground(round(NAVY2, 12));
        LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(-1, dp(28));
        barLp.topMargin = dp(28);
        findBarFill = new View(this);
        bar.addView(findBarFill, new FrameLayout.LayoutParams(0, -1));
        findView.addView(bar, barLp);
        LinearLayout ends = new LinearLayout(this);
        TextView far = label("멀다", 13, DIM, false);
        TextView near = label("가깝다", 13, DIM, false);
        ends.addView(far, new LinearLayout.LayoutParams(0, -2, 1));
        near.setGravity(Gravity.END);
        ends.addView(near, new LinearLayout.LayoutParams(0, -2, 1));
        findView.addView(ends);
        findRaw = label("", 15, WHITE, false);
        findRaw.setPadding(0, dp(18), 0, 0);
        findRaw.setGravity(Gravity.CENTER);
        findView.addView(findRaw, new LinearLayout.LayoutParams(-1, -2));
        View sp = new View(this);
        findView.addView(sp, new LinearLayout.LayoutParams(1, dp(16)));
        Button ign = btn("괜찮은 기기 (학교 장비 / 이번만 무시)", NAVY2, WHITE);
        ign.setOnClickListener(v -> { Dev d = devs.get(findKey); if (d != null) handle(d); });
        findView.addView(ign, new LinearLayout.LayoutParams(-1, dp(52)));
        // 찾기 화면도 스크롤되게(휴대폰처럼 화면이 짧을 때 아래 버튼이 잘리지 않게)
        findScroll = new ScrollView(this);
        findScroll.addView(findView);
        findScroll.setVisibility(View.GONE);
        root.addView(findScroll, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
    }

    void showHelp() {
        new AlertDialog.Builder(this)
                .setTitle("사용법")
                .setMessage("① 학생 입실 전, 빈 교실에서 '기준 잡기'를 누릅니다(1분). 학교 공유기, 옆 반 기기, 감독관 폰이 '원래 있던 것'으로 저장됩니다.\n\n"
                        + "② 끝나면 저절로 감시가 시작됩니다. 새 신호가 가까이 나타나면 화면이 깜빡이고 진동합니다.\n\n"
                        + "③ 목록에서 항목을 누르면 거리 화면이 나옵니다. 태블릿을 들고 걸으며 ▲(가까워짐)가 뜨는 쪽으로 가세요.\n\n"
                        + "④ 괜찮은 기기면 '무시'를 누르면 다시 경고하지 않습니다.\n\n"
                        + "복도 순회 모드\n"
                        + "· 태블릿 한 대로 한 층을 살핍니다. 기준은 입실 전 복도를 끝까지 한 번 걸으며 잡고, 다 걸었으면 '기준 잡기 끝'을 누릅니다.\n"
                        + "· '1분 기준'은 교실 고정 모드(태블릿을 한 교실에 두는 방식)에서만 씁니다.\n"
                        + "· 교실 문 앞(가운데)에 멈춰 '여기서 재기'를 누르고 가만히 서 있습니다. 신호가 충분히 모이면(5~15초) 다음 반으로 자동으로 넘어갑니다.\n"
                        + "· '무시'를 누른 기기는 목록에서 사라지고 다시 경고하지 않습니다(기록에는 '무시'로 남습니다). 새 기준을 잡으면 초기화됩니다.\n"
                        + "· 층을 옮기면 위의 학년 버튼을 누르세요(1반부터 다시 셉니다).\n"
                        + "· 새 신호마다 '○학년 ○반 쪽 · 잰 곳 중 뚜렷하게 강함 / 조금 강함 / 판정 불가'가 뜹니다. 잰 곳끼리 비교한 것이라, 기기가 잰 곳 밖(위층·복도)에 있을 수도 있습니다.\n"
                        + "· 목록은 세 칸입니다: 새 신호(경고) / 확인 필요(경고 아님, 접혀 있음) / 사라진 신호(잡혔다가 끊김).\n"
                        + "· 아래 상태줄이 '정상'일 때만 '새 신호 없음'을 믿으세요. 전원·무선을 끈 기기, 비행기 모드 폰은 잡히지 않습니다.\n"
                        + "· 매번 같은 높이·같은 방향으로 들고 재야 정확합니다(몸이 신호를 가립니다).\n"
                        + "· 한 바퀴 돈 뒤 가장 센 교실 감독에게 알려 주세요.\n\n"
                        + "감독관 폰\n"
                        + "· 감독관 폰은 블루투스 주소를 계속 바꿔서 앱이 학생 기기와 확실히 구별할 수 없습니다. 감독 중에는 블루투스·핫스팟을 꺼 두는 것이 가장 확실합니다.\n\n"
                        + "알아 둘 점\n"
                        + "· 잡히는 것: 핫스팟을 켠 폰, 블루투스를 켠 폰·이어폰·스마트워치\n"
                        + "· 안 잡히는 것: 비행기 모드·전원을 끈 폰, 핫스팟 없이 LTE만 쓰는 폰\n"
                        + "· 거리는 대략입니다. 몸·책상에 가리면 2~3배 차이 납니다.\n"
                        + "· 블루투스 주소를 바꾸는 폰 때문에 가끔 가짜 경고가 생길 수 있습니다. 같은 제조사 기기가 방금 사라졌으면 자동으로 걸러 냅니다.\n"
                        + "· 화면을 켜 둔 채로 앱을 띄워 두세요. 다른 앱으로 가면 검색이 멈춥니다.\n"
                        + "· 신호는 이 태블릿 안에서만 다루며 어디에도 보내지 않습니다.")
                .setPositiveButton("닫기", null).show();
    }

    // ───────────────────────── 작은 도우미 ─────────────────────────

    int dp(int v) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()); }

    TextView label(String s, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    Button btn(String s, int bg, int fg) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setStateListAnimator(null);
        styleBtn(b, bg, fg);
        return b;
    }

    void styleBtn(Button b, int bg, int fg) {
        b.setBackground(round(bg, 14));
        b.setTextColor(fg);
        b.setTypeface(Typeface.DEFAULT_BOLD);
    }

    LinearLayout hrow(int topMargin) {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = topMargin;
        r.setLayoutParams(lp);
        return r;
    }

    LinearLayout.LayoutParams weighted(int height, int leftMargin) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, height, 1);
        lp.leftMargin = leftMargin;
        return lp;
    }

    static GradientDrawable round(int color, int radiusDp) { return round(color, radiusDp, 0); }

    static GradientDrawable round(int color, int radiusDp, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        float px = radiusDp * android.content.res.Resources.getSystem().getDisplayMetrics().density;
        d.setCornerRadius(px);
        if (stroke != 0) d.setStroke((int) (2 * android.content.res.Resources.getSystem().getDisplayMetrics().density), stroke);
        return d;
    }
}
