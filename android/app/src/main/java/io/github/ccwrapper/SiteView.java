package io.github.ccwrapper;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

/**
 * Another agent's web app (Antigravity: https://antigravity.google.com/r/<remote control>), in a WebView of its own over
 * the Claude one, kept alive while hidden: its link shows it (loading it only when it's a different page), Back hides
 * it, and claude.ai underneath keeps its state. Google's sign-in stays in it; any other site goes to its own app.
 */
class SiteView {
    static boolean handles(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && "antigravity.google.com".equals(uri.getHost());
    }

    /** Google's own hosts stay in: sign-in hops through several after 2-step verification (regional ones too). */
    private static boolean staysIn(Uri uri) {
        String host = uri.getHost();
        return host != null && (host.equals("google.com") || host.endsWith(".google.com")
            || host.matches("(.+\\.)?google\\.[a-z]{2,3}(\\.[a-z]{2})?") || host.equals("accounts.youtube.com"));
    }

    private final Activity activity;
    private FrameLayout root;
    private WebView web;
    private String shown;

    SiteView(Activity activity) {
        this.activity = activity;
    }

    boolean visible() {
        return root != null && root.getVisibility() == View.VISIBLE;
    }

    void hide() {
        if (root != null) root.setVisibility(View.GONE);
    }

    @SuppressLint("SetJavaScriptEnabled")
    void open(String url) {
        if (root == null) {
            web = new WebView(activity);
            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            // Google refuses sign-in from WebViews it spots by "; wv": pass as Chrome, as the Claude view does.
            s.setUserAgentString(s.getUserAgentString().replace("; wv)", ")").replaceFirst(" Version/[\\d.]+", ""));
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
            web.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                    Uri uri = req.getUrl();
                    if (staysIn(uri)) return false;
                    try {
                        activity.startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {}
                    return true;
                }
            });
            root = new FrameLayout(activity);
            root.setBackgroundColor(Color.parseColor("#1f1e1d"));
            root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            activity.addContentView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            ViewCompat.requestApplyInsets(root);
        }
        root.setVisibility(View.VISIBLE);
        root.bringToFront();
        if (!url.equals(shown)) {
            shown = url;
            web.loadUrl(url);
        }
    }
}
