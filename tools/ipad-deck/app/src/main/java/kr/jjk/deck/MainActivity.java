package kr.jjk.deck;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;

/** PC 버튼판(deck_server.py)을 주소창 없이 전체 화면으로 보여 준다. 화면 내용은 전부 PC 가 보낸다. */
public class MainActivity extends Activity {
    private WebView web;
    private TextView msg;      // PC 를 못 찾을 때 덮는 안내(누르면 주소 바꾸기)
    private boolean failed;
    private final Runnable retry = this::load;

    private String url() {
        return getPreferences(0).getString("url", getString(R.string.deck_url));
    }

    private boolean ours(Uri u) {
        Uri d = Uri.parse(url());
        return "http".equals(u.getScheme()) && d.getAuthority() != null && d.getAuthority().equals(u.getAuthority());
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(29, 33, 41));
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(29, 33, 41));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                       // 비밀번호 기억
        s.setTextZoom(100);                                 // 태블릿 글자 크기 설정에 배치가 깨지지 않게
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface public void hold(boolean on) { runOnUiThread(() -> keepOn(on)); }
        }, "DeckApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return !ours(r.getUrl()); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) fail("PC를 찾는 중입니다");
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse p) {
                if (r.isForMainFrame()) fail("PC가 이 태블릿을 받지 않습니다 (" + p.getStatusCode() + ")");
            }
            @Override public void onPageFinished(WebView v, String u) { if (!failed) msg.setVisibility(View.GONE); }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { recreate(); return true; }
        });
        msg = new TextView(this);
        msg.setGravity(Gravity.CENTER);
        msg.setText("PC에 연결하는 중입니다\n\nPC 주소를 바꾸려면 화면을 누르세요.");
        msg.setTextSize(22);
        msg.setTextColor(Color.rgb(238, 241, 245));
        msg.setBackgroundColor(Color.rgb(29, 33, 41));
        msg.setOnClickListener(v -> askUrl());
        root.addView(web);
        root.addView(msg);
        setContentView(root);
        load();
    }

    private void load() {
        msg.removeCallbacks(retry);
        failed = false;
        if (Uri.parse(url()).getHost() == null) { fail("PC 주소가 없습니다"); return; }
        web.loadUrl(url());
    }

    private void fail(String why) {
        failed = true;
        keepOn(false);                                      // PC 가 꺼져 있으면 화면도 꺼지게 둔다
        msg.setText(why + "\n\n5초마다 다시 해 봅니다.\nPC 주소를 바꾸려면 화면을 누르세요.");
        msg.setVisibility(View.VISIBLE);
        msg.removeCallbacks(retry);
        msg.postDelayed(retry, 5000);
    }

    private void askUrl() {
        msg.removeCallbacks(retry);
        EditText e = new EditText(this);
        e.setSingleLine();
        e.setText(url());
        new AlertDialog.Builder(this).setTitle("PC 버튼판 주소").setView(e)
            .setPositiveButton("저장", (d, w) -> {
                String u = e.getText().toString().trim();
                getPreferences(0).edit().putString("url", u.startsWith("http://") ? u : "http://" + u).apply();
            })
            .setNegativeButton("취소", null)
            .setOnDismissListener(d -> load()).show();
    }

    private void keepOn(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has) getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override protected void onDestroy() {
        msg.removeCallbacks(retry);
        web.destroy();
        super.onDestroy();
    }
}
