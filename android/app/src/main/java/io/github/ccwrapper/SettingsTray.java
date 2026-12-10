package io.github.ccwrapper;

import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.appcompat.widget.SwitchCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.ArrayList;

/**
 * The apps overlay: the handle at the top of the page (MainActivity) fades it in over the whole screen; the handle
 * again, or Back, fades it out. Built in code, following the system's dark or light mode like claude.ai does.
 *
 * Its screens, one at a time (a new one fades in over the last; Back or the back arrow returns):
 * - Apps: Claude Code, Antigravity and your own sites (Sites: SITES in android/.env), the one on screen marked; a tap
 *   shows it. Each keeps its own page and sign-in while another is shown.
 * - Settings: Kindle dictation.
 */
final class SettingsTray extends FrameLayout {
    interface Host {
        /** The dictation switch was flipped by the user; the host deals with permissions, then calls refresh(). */
        void onDictationSwitch(boolean on);
        /** The overlay opened or closed (for the Back handler). */
        void onTrayShown(boolean shown);
        /** The reload button: reload the page. */
        void onReload();
        /** An app was tapped: show it (CLAUDE, or a site's name). */
        void onOpenApp(String name);
        /** The app on screen: CLAUDE, or a site's name. */
        String currentApp();
    }

    static final String CLAUDE = "Claude Code";

    private static final int ANIM_MS = 220;
    private static final int RUNNING = 0xFF5FB87F;

    private final Host host;
    private final LinearLayout frame;
    private final FrameLayout pages;
    private final ArrayList<View> stack = new ArrayList<>();
    private final int bg, card, line, onSurface, muted, accent;
    private final boolean dark;
    private boolean open;
    private float shown; // 0 (gone) .. 1 (open), as the pull or the grab bar leaves it

    // Settings: Kindle dictation (made when the settings screen opens).
    private SwitchCompat dictation;
    private TextView dictationStatus;
    private boolean updating;
    private final Runnable stateListener = () -> post(this::refresh);

    // The apps screen.
    private LinearLayout appsBody;

    SettingsTray(Context context, Host host) {
        super(context);
        this.host = host;
        dark = (context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        bg = dark ? 0xFF262624 : 0xFFFAF9F5;
        card = dark ? 0xFF30302E : 0xFFF0EEE6;
        line = dark ? 0xFF3A3936 : 0xFFE2DFD5;
        onSurface = dark ? 0xFFF5F4EE : 0xFF141413;
        muted = dark ? 0xFFA6A39A : 0xFF6B6A65;
        accent = 0xFFD97757;

        setVisibility(GONE);
        setClickable(true);

        frame = new LinearLayout(context);
        frame.setOrientation(LinearLayout.VERTICAL);
        frame.setBackgroundColor(bg);
        addView(frame, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        pages = new FrameLayout(context);
        frame.addView(pages, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        View apps = appsPage(context);
        stack.add(apps);
        pages.addView(apps);
        ViewCompat.setOnApplyWindowInsetsListener(this, (v, in) -> {
            Insets bars = in.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            frame.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return in;
        });
    }

    boolean isShowing() {
        return getVisibility() == VISIBLE;
    }

    /** Shows the dictation switch as the setting stands. Safe to call any time on the UI thread. */
    void refresh() {
        if (dictation == null) return;
        updating = true;
        boolean on = MicService.switchedOn(getContext());
        dictation.setChecked(on);
        updating = false;
        dictationStatus.setVisibility(on ? VISIBLE : GONE);
        dictationStatus.setText(MicService.describe(MicService.state));
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        MicService.listen(stateListener);
    }

    @Override
    protected void onDetachedFromWindow() {
        MicService.unlisten(stateListener);
        super.onDetachedFromWindow();
    }

    // ---- showing and hiding: the handle (MainActivity), Back ---------------------------------------------------

    /** The handle was tapped: shows the overlay, or hides it when it's showing. */
    void toggle() {
        if (isShowing() && open) close();
        else { prepare(); open(); }
    }

    /** About to show: the apps screen, the one on screen marked, still invisible. */
    private void prepare() {
        while (stack.size() > 1) pop(false);
        showApps();
        // The bars' insets, read directly: the WebView consumes the window's insets (MainActivity), so they may
        // never be dispatched here.
        WindowInsetsCompat in = ViewCompat.getRootWindowInsets(this);
        if (in != null) {
            Insets bars = in.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            frame.setPadding(bars.left, bars.top, bars.right, bars.bottom);
        }
        setVisibility(VISIBLE);
        place(0);
        host.onTrayShown(true);
    }

    void open() {
        open = true;
        settle(1, null);
    }

    void close() {
        open = false;
        if (!isShowing()) return;
        settle(0, () -> {
            if (!open) {
                setVisibility(GONE);
                host.onTrayShown(false);
            }
        });
    }

    /** Back: the screen before, or closes the overlay on the first. */
    void back() {
        if (stack.size() > 1) pop(true);
        else close();
    }

    private android.animation.ValueAnimator settling;

    private void settle(float to, Runnable end) {
        if (settling != null) settling.cancel();
        settling = android.animation.ValueAnimator.ofFloat(shown, to);
        settling.setDuration(ANIM_MS);
        settling.addUpdateListener(x -> place((float) x.getAnimatedValue()));
        if (end != null) settling.addListener(new android.animation.AnimatorListenerAdapter() {
            boolean cancelled;
            @Override public void onAnimationCancel(android.animation.Animator a) { cancelled = true; }
            @Override public void onAnimationEnd(android.animation.Animator a) { if (!cancelled) end.run(); }
        });
        settling.start();
    }

    /** 0: gone; 1: open. It only fades. */
    private void place(float f) {
        shown = f;
        setAlpha(f);
    }

    // ---- screens ------------------------------------------------------------------------------------------------

    /** A screen: a header (a back arrow when it isn't the first, the title, buttons) over a body that scrolls. */
    private LinearLayout page(Context ctx, String title, boolean backArrow, LinearLayout body, View... buttons) {
        LinearLayout p = new LinearLayout(ctx);
        p.setOrientation(LinearLayout.VERTICAL);
        p.setBackgroundColor(bg);
        p.setClickable(true);
        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.setPadding(dp(backArrow ? 4 : 20), dp(16), dp(6), dp(6)); // the handle sits above it
        if (backArrow) head.addView(icon(ctx, R.drawable.ic_back, onSurface, "Back", () -> pop(true)));
        TextView t = text(ctx, title, 20, onSurface);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.START);
        head.addView(t, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        for (View b : buttons) head.addView(b);
        p.addView(head);
        View rule = new View(ctx);
        rule.setBackgroundColor(line);
        p.addView(rule, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(0.5f))));
        ScrollView scroll = new ScrollView(ctx);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(0, dp(8), 0, dp(16));
        scroll.addView(body);
        p.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        return p;
    }

    private void push(View p) {
        View under = stack.get(stack.size() - 1);
        stack.add(p);
        pages.addView(p);
        p.setAlpha(0f);
        p.animate().alpha(1f).setDuration(ANIM_MS).withEndAction(() -> under.setVisibility(INVISIBLE)).start();
    }

    private void pop(boolean animate) {
        if (stack.size() < 2) return;
        View top = stack.remove(stack.size() - 1), under = stack.get(stack.size() - 1);
        if (top == settingsPage) { dictation = null; settingsPage = null; }
        under.setVisibility(VISIBLE);
        if (!animate) { top.animate().cancel(); pages.removeView(top); return; }
        top.animate().alpha(0f).setDuration(ANIM_MS).withEndAction(() -> pages.removeView(top)).start();
    }

    // The apps screen.

    private View appsPage(Context ctx) {
        appsBody = new LinearLayout(ctx);
        return page(ctx, "Apps", false, appsBody,
            icon(ctx, R.drawable.ic_refresh, onSurface, "Reload the page", host::onReload),
            icon(ctx, R.drawable.ic_settings, onSurface, "Settings", () -> push(settingsPage(ctx))));
    }

    private void showApps() {
        Context ctx = getContext();
        appsBody.removeAllViews();
        String here = host.currentApp();
        appsBody.addView(app(ctx, CLAUDE, "claude.ai/code", here));
        for (Sites.Site s : Sites.ALL) appsBody.addView(app(ctx, s.name, s.origin.replaceFirst("^https://", ""), here));
    }

    private View app(Context ctx, String name, String where, String here) {
        boolean on = name.equals(here);
        LinearLayout row = row(ctx, on, name, on ? where + " · on screen" : where, on);
        row.setOnClickListener(v -> { close(); host.onOpenApp(name); });
        return row;
    }

    // Settings.

    private View settingsPage;

    private View settingsPage(Context ctx) {
        LinearLayout body = new LinearLayout(ctx);
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(4), dp(20), 0);
        dictation = new SwitchCompat(ctx);
        dictation.setText("Kindle dictation (use this phone's mic)");
        dictation.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        dictation.setTextColor(onSurface);
        dictation.setMinHeight(dp(48));
        int[][] states = { { android.R.attr.state_checked }, {} };
        dictation.setThumbTintList(new ColorStateList(states, new int[] { accent, dark ? 0xFFC2C0B6 : 0xFFFFFFFF }));
        dictation.setTrackTintList(new ColorStateList(states, new int[] { (accent & 0x00FFFFFF) | 0x80000000, dark ? 0xFF5A5954 : 0xFFC9C7BE }));
        dictation.setOnCheckedChangeListener((b, on) -> { if (!updating) host.onDictationSwitch(on); });
        box.addView(dictation);
        box.addView(text(ctx, MicService.configured()
            ? "Your hub's Kindle panel records through this phone, locked or not; the mic is only on while you dictate there."
            : "Needs HUB_URL in android/.env at build time (see the README).", 13, muted));
        dictationStatus = text(ctx, "", 13, accent);
        box.addView(dictationStatus);
        if (!MicService.configured()) dictation.setEnabled(false);
        body.addView(box);
        refresh();
        settingsPage = page(ctx, "Settings", true, body);
        return settingsPage;
    }

    // ---- pieces -------------------------------------------------------------------------------------------------

    /** A list row: a dot (green when up), a title, a line under it. */
    private LinearLayout row(Context ctx, boolean up, String title, String sub, boolean here) {
        LinearLayout row = new LinearLayout(ctx);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(56));
        row.setPadding(dp(20), dp(6), dp(6), dp(6));
        if (here) row.setBackgroundColor(card);
        else {
            TypedValue ripple = new TypedValue();
            ctx.getTheme().resolveAttribute(android.R.attr.selectableItemBackground, ripple, true);
            row.setBackgroundResource(ripple.resourceId);
        }
        View dot = new View(ctx);
        dot.setBackground(round(up ? RUNNING : muted, dp(5)));
        dot.setAlpha(up ? 1f : 0.45f);
        LinearLayout.LayoutParams dp9 = new LinearLayout.LayoutParams(dp(9), dp(9));
        dp9.rightMargin = dp(14);
        row.addView(dot, dp9);
        LinearLayout words = new LinearLayout(ctx);
        words.setOrientation(LinearLayout.VERTICAL);
        TextView t = text(ctx, title, 15, onSurface);
        t.setSingleLine(true);
        t.setEllipsize(android.text.TextUtils.TruncateAt.END);
        words.addView(t);
        if (!sub.isEmpty()) {
            TextView s = text(ctx, sub, 12.5f, muted);
            s.setSingleLine(true);
            words.addView(s);
        }
        row.addView(words, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        return row;
    }

    private ImageButton icon(Context ctx, int res, int color, String label, Runnable click) {
        ImageButton b = new ImageButton(ctx);
        b.setImageResource(res);
        b.setColorFilter(color);
        if (label != null) b.setContentDescription(label);
        TypedValue ripple = new TypedValue();
        ctx.getTheme().resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true);
        b.setBackgroundResource(ripple.resourceId);
        if (click != null) b.setOnClickListener(v -> click.run());
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(44), dp(44)));
        return b;
    }

    private static GradientDrawable round(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radius);
        return d;
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private static TextView text(Context c, String s, float sp, int color) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        return t;
    }
}
