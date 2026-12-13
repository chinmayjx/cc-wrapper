package io.github.ccwrapper;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.WebView;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * Whether the app's web views are online (navigator.onLine, and the online/offline events), told to them from Android's
 * own default network instead of left to the web view to work out.
 *
 * Left alone, a web view watches the network itself, and it has been seen stuck at offline with the network fine
 * (Android 17, a VPN up): claude.ai then says "You're offline. This session will load when you're back online" for
 * ever. WebView.setNetworkAvailable() turns that watching off and takes the app's word, so each web view made is given
 * it (track()), and again whenever the default network comes or goes. A page still saying it's offline while there is a
 * network is reloaded (recover()).
 */
final class WebNet {
    private static final String TAG = "CCMWebNet";
    private static final long RELOAD_GAP_MS = 30_000;
    // The page believes it's offline: by navigator.onLine, or by claude.ai's own notice.
    private static final String SAYS_OFFLINE =
        "(function(){try{return navigator.onLine===false||/You.re offline/.test(document.body.innerText.slice(0,20000))}catch(e){return false}})()";

    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final List<WeakReference<WebView>> views = new ArrayList<>();
    private static ConnectivityManager cm;
    private static long reloaded;

    private WebNet() {}

    /** For each web view made, on the main thread. */
    static void track(WebView web) {
        if (cm == null) watch(web.getContext().getApplicationContext());
        views.add(new WeakReference<>(web));
        web.setNetworkAvailable(online());
    }

    private static boolean online() {
        return cm != null && cm.getActiveNetwork() != null;
    }

    private static void watch(Context ctx) {
        cm = ctx.getSystemService(ConnectivityManager.class);
        try {
            cm.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network n) {
                    main.post(() -> tell(true));
                }

                // Wi-Fi to mobile data loses one network just before the next is there: offline only if none follows.
                @Override
                public void onLost(Network n) {
                    main.postDelayed(() -> tell(online()), 1500);
                }
            });
        } catch (RuntimeException e) {
            Log.w(TAG, "can't watch the network: " + e);
        }
    }

    private static void tell(boolean now) {
        for (Iterator<WeakReference<WebView>> i = views.iterator(); i.hasNext();) {
            WebView v = i.next().get();
            if (v == null) { i.remove(); continue; }
            try { v.setNetworkAvailable(now); } catch (RuntimeException ignored) {}
        }
    }

    /**
     * The app came to the front, or a chat was opened: if this page says it's offline while there is a network, it is
     * told it's online, and reloaded when it still says so a little later (at most once in 30 s). Checked again after
     * a few seconds, for a page that only then gets to say it.
     */
    static void recover(WebView web) {
        check(web);
        main.postDelayed(() -> check(web), 4000);
    }

    private static void check(WebView web) {
        if (!online()) return;
        web.evaluateJavascript(SAYS_OFFLINE, said -> {
            if (!"true".equals(said) || !online()) return;
            Log.i(TAG, "the page says it's offline with a network up: telling it, then reloading if it still does");
            web.setNetworkAvailable(false); // so that true is a change, and the page gets its "online" event
            web.setNetworkAvailable(true);
            main.postDelayed(() -> web.evaluateJavascript(SAYS_OFFLINE, still -> {
                if (!"true".equals(still) || !online() || SystemClock.elapsedRealtime() - reloaded < RELOAD_GAP_MS) return;
                reloaded = SystemClock.elapsedRealtime();
                Log.i(TAG, "still offline: reloading " + web.getUrl());
                web.reload();
            }), 2000);
        });
    }
}
