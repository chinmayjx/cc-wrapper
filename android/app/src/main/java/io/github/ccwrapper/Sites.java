package io.github.ccwrapper;

import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The other agents' web apps, each in a WebView of its own over the Claude one and kept alive while hidden: Antigravity,
 * and your own sites from SITES in android/.env ("Name|https://host:port/", comma-separated; your OpenCode, say).
 * The apps list (SettingsTray) shows one; so does a link to one, loading it only when it's a different page. Back hides
 * it, and claude.ai underneath keeps its state. Signing in happens in the view itself: Google's hosts, Cloudflare
 * Access's and the site's own stay in it; any other site goes to its own app. A page's file input opens the system's
 * file picker.
 */
class Sites {
    static final class Site {
        final String name, home, origin;

        Site(String name, String home) {
            this.name = name;
            this.home = home;
            this.origin = origin(Uri.parse(home));
        }
    }

    /** Antigravity, then SITES, in the order the apps list shows them. */
    static final List<Site> ALL = parse();

    private static List<Site> parse() {
        List<Site> all = new ArrayList<>();
        all.add(new Site("Antigravity", "https://antigravity.google.com/"));
        for (String entry : BuildConfig.SITES.split(",")) {
            String[] p = entry.split("\\|", 2);
            if (p.length < 2 || p[0].trim().isEmpty() || !p[1].trim().startsWith("https://")) continue;
            all.add(new Site(p[0].trim(), p[1].trim()));
        }
        return Collections.unmodifiableList(all);
    }

    /** scheme://host[:port], as a site is told apart by. */
    private static String origin(Uri uri) {
        if (uri == null || uri.getHost() == null) return "";
        return uri.getScheme() + "://" + uri.getHost().toLowerCase() + (uri.getPort() > 0 ? ":" + uri.getPort() : "");
    }

    /** The site a link belongs to, or null. */
    static Site of(Uri uri) {
        String o = origin(uri);
        for (Site s : ALL) if (s.origin.equals(o)) return s;
        return null;
    }

    static boolean handles(Uri uri) {
        return of(uri) != null;
    }

    /** Pages a site's sign-in may pass through: Google's hosts (regional ones too, after 2-step verification),
     * Cloudflare Access's, and the site's own. */
    private static boolean staysIn(Uri uri, Site site) {
        String host = uri.getHost();
        if (host == null) return false;
        return site.origin.equals(origin(uri)) || host.equals("google.com") || host.endsWith(".google.com")
            || host.matches("(.+\\.)?google\\.[a-z]{2,3}(\\.[a-z]{2})?") || host.equals("accounts.youtube.com")
            || host.endsWith(".cloudflareaccess.com");
    }

    private final ComponentActivity activity;
    private final ActivityResultLauncher<Intent> picker;
    private ValueCallback<Uri[]> picking; // the page waiting for files; it must be answered, or its input stays dead
    private FrameLayout root;
    private final Map<String, WebView> views = new HashMap<>();
    private final Map<String, String> shown = new HashMap<>();
    private Site current;

    Sites(ComponentActivity activity) {
        this.activity = activity;
        picker = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            ValueCallback<Uri[]> page = picking;
            picking = null;
            if (page != null) page.onReceiveValue(picked(result.getResultCode(), result.getData()));
        });
    }

    /** The files chosen (several come as clip data), or null when the picker was dismissed. */
    private static Uri[] picked(int resultCode, Intent data) {
        ClipData clip = data == null ? null : data.getClipData();
        if (resultCode != android.app.Activity.RESULT_OK || clip == null || clip.getItemCount() == 0) {
            return WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        }
        Uri[] uris = new Uri[clip.getItemCount()];
        for (int i = 0; i < uris.length; i++) uris[i] = clip.getItemAt(i).getUri();
        return uris;
    }

    boolean visible() {
        return root != null && root.getVisibility() == View.VISIBLE;
    }

    /** The site on screen, or null when it's Claude. */
    Site current() {
        return visible() ? current : null;
    }

    void hide() {
        if (root != null) root.setVisibility(View.GONE);
    }

    /** Reloads the site on screen. */
    void reload() {
        WebView web = current == null ? null : views.get(current.origin);
        if (web != null) web.reload();
    }

    /** A link to a site: shows its view, loading the page unless it's the one there already. */
    void open(String url) {
        Site site = of(Uri.parse(url));
        if (site == null) return;
        WebView web = show(site);
        if (!url.equals(shown.get(site.origin))) {
            shown.put(site.origin, url);
            web.loadUrl(url);
        }
    }

    /** From the apps list: the site as it was left, or its home page the first time. */
    void show(String name) {
        for (Site s : ALL) {
            if (!s.name.equals(name)) continue;
            WebView web = show(s);
            if (!shown.containsKey(s.origin)) {
                shown.put(s.origin, s.home);
                web.loadUrl(s.home);
            }
        }
    }

    private WebView show(Site site) {
        if (root == null) {
            root = new FrameLayout(activity);
            root.setBackgroundColor(Color.parseColor("#1f1e1d"));
            ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            activity.addContentView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            ViewCompat.requestApplyInsets(root);
        }
        WebView web = views.get(site.origin);
        if (web == null) {
            web = make(site);
            views.put(site.origin, web);
            root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        for (WebView w : views.values()) w.setVisibility(w == web ? View.VISIBLE : View.GONE);
        current = site;
        root.setVisibility(View.VISIBLE);
        root.bringToFront();
        return web;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView make(Site site) {
        WebView web = new WebView(activity);
        WebNet.track(web);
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
                if (staysIn(uri, site)) return false;
                Site other = of(uri);
                if (other != null) { open(uri.toString()); return true; } // another app's link: its own view
                try {
                    activity.startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> page, FileChooserParams params) {
                if (picking != null) picking.onReceiveValue(null);
                picking = page;
                Intent intent = params.createIntent();
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    picker.launch(intent);
                } catch (Exception e) { // no app to pick files with
                    picking = null;
                    return false;
                }
                return true;
            }
        });
        return web;
    }
}
