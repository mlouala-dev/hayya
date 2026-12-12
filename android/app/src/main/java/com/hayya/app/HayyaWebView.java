package com.hayya.app;

import android.annotation.SuppressLint;
import android.app.WallpaperManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.view.ViewGroup;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;

/** A local HTTPS origin gives ES modules and localStorage their normal browser behavior. */
final class HayyaWebView extends WebView {
    interface SettingsTransfer {
        void exportSettings(String json);
        default void exportBenchmark(String json) { exportSettings(json); }
        void importSettings();
        default void importMod() { /* The passive dream has no document picker. */ }
        default void setWallpaper() { /* Only the launcher opens the system picker. */ }
        default void openWallpaperSettings() { /* Only an activity opens settings. */ }
    }
    static final String ORIGIN = "https://appassets.androidplatform.net";
    private final Runnable closeAction;
    private final Runnable settingsAction;
    private final boolean dream;
    private final boolean wallpaper;
    private final boolean wallpaperSettings;
    private final SettingsTransfer transfer;
    private boolean pageReady;
    private volatile int pageGeneration;
    private boolean desiredPaused;
    private boolean disposed;
    private boolean settingsReloadPending;
    private boolean modRefreshInFlight;
    private int modRefreshToken, modRefreshPage;
    private String pendingWallpaperPreferences;
    private long pendingWallpaperRevision = -1;
    private volatile long appliedWallpaperRevision = -1;
    private boolean preferencesInFlight;
    private int wallpaperFps = 30;
    private float wallpaperMaxDpr = 1f;

    /** Every wallpaper Engine gets its own passive, initially suspended scene. */
    static HayyaWebView wallpaper(Context context) {
        return new HayyaWebView(context, false, true, false, () -> {}, () -> {}, null);
    }

    static HayyaWebView wallpaperSettings(Context context, Runnable close, Runnable settings, SettingsTransfer transfer) {
        return new HayyaWebView(context, false, false, true, close, settings, transfer);
    }

    HayyaWebView(Context context, boolean isDream, Runnable close, Runnable settings, SettingsTransfer settingsTransfer) {
        this(context, isDream, false, false, close, settings, settingsTransfer);
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private HayyaWebView(Context context, boolean isDream, boolean isWallpaper, boolean isWallpaperSettings, Runnable close, Runnable settings,
            SettingsTransfer settingsTransfer) {
        super(context);
        dream = isDream;
        wallpaper = isWallpaper;
        wallpaperSettings = isWallpaperSettings;
        desiredPaused = dream || wallpaper;
        closeAction = close;
        settingsAction = settings;
        transfer = settingsTransfer;
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        setBackgroundColor(Color.rgb(8, 12, 15));
        WebSettings config = getSettings();
        config.setJavaScriptEnabled(true);
        config.setDomStorageEnabled(true);
        config.setAllowFileAccess(false);
        config.setAllowContentAccess(false);
        config.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        config.setMediaPlaybackRequiresUserGesture(true);
        config.setSupportMultipleWindows(false);
        if (Build.VERSION.SDK_INT >= 26) config.setSafeBrowsingEnabled(true);
        setOverScrollMode(OVER_SCROLL_NEVER);
        setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageReady = false;
                pageGeneration++;
                modRefreshInFlight = preferencesInFlight = false;
                modRefreshToken++;
                appliedWallpaperRevision = -1;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isLocal(url)) {
                    String assetPath = url.getPath().substring("/assets/".length());
                    if (!assetPath.contains("\\") && !assetPath.contains("/../") && !assetPath.endsWith("/..")) {
                        try {
                            return new WebResourceResponse(mimeType(assetPath), "UTF-8", 200, "OK",
                                    Collections.singletonMap("X-Content-Type-Options", "nosniff"),
                                    context.getAssets().open(assetPath));
                        } catch (IOException ignored) { /* Missing assets fail locally; never fetch remotely. */ }
                    }
                }
                byte[] message = "Resource unavailable offline".getBytes(StandardCharsets.UTF_8);
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                        new ByteArrayInputStream(message));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isLocal(request.getUrl());
            }
        });
        addJavascriptInterface(new Bridge(), "HayyaNative");
        loadUrl(ORIGIN + "/assets/web/index.html?native=android&" +
                (wallpaper ? "screensaver=1&wallpaper=1" : dream ? "screensaver=1" : wallpaperSettings ? "debug=1&wallpaperSettings=1" : "debug=1"));
    }

    static boolean isLiveWallpaperAvailable(Context context) {
        try {
            PackageManager packages = context.getPackageManager();
            if (!packages.hasSystemFeature(PackageManager.FEATURE_LIVE_WALLPAPER)) return false;
            packages.getServiceInfo(new ComponentName(context, HayyaWallpaperService.class), 0);
            WallpaperManager manager = WallpaperManager.getInstance(context);
            return manager.isWallpaperSupported() && manager.isSetWallpaperAllowed();
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) {
            return false;
        }
    }

    private static boolean isLocal(Uri uri) {
        return "https".equals(uri.getScheme()) && "appassets.androidplatform.net".equals(uri.getHost())
                && uri.getPath() != null && uri.getPath().startsWith("/assets/web/");
    }

    private static String mimeType(String path) {
        String file = path.toLowerCase(Locale.ROOT);
        if (file.endsWith(".js") || file.endsWith(".mjs")) return "text/javascript";
        if (file.endsWith(".css")) return "text/css";
        if (file.endsWith(".html")) return "text/html";
        if (file.endsWith(".json")) return "application/json";
        if (file.endsWith(".webmanifest")) return "application/manifest+json";
        if (file.endsWith(".svg")) return "image/svg+xml";
        if (file.endsWith(".png")) return "image/png";
        if (file.endsWith(".jpg") || file.endsWith(".jpeg")) return "image/jpeg";
        if (file.endsWith(".webp")) return "image/webp";
        if (file.endsWith(".hymod") || file.endsWith(".zip")) return "application/zip";
        if (file.endsWith(".ico")) return "image/x-icon";
        if (file.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    void resumeScene() {
        if (disposed) return;
        desiredPaused = false;
        onResume();
        applyDesiredState();
    }
    void pauseScene() {
        if (disposed) return;
        desiredPaused = true;
        applyDesiredState();
        onPause();
    }

    void setWallpaperVisible(boolean visible) {
        if (!wallpaper || disposed) return;
        if (visible) resumeScene(); else pauseScene();
    }

    void setWallpaperProfile(int fps, float maxDpr) {
        if (!wallpaper || disposed) return;
        wallpaperFps = Math.max(1, Math.min(30, fps));
        wallpaperMaxDpr = Float.isFinite(maxDpr) ? Math.max(0.25f, Math.min(1f, maxDpr)) : 1f;
        if (pageReady) applyWallpaperProfile();
    }

    void requestSettingsReload() {
        if (!wallpaper || disposed) return;
        settingsReloadPending = true;
        applyDesiredState();
    }

    void receiveWallpaperPreferences(String envelope) {
        if (dream || disposed) return;
        long revision = HayyaWallpaperPreferences.revision(envelope);
        if (revision < 0 || revision <= appliedWallpaperRevision || revision < pendingWallpaperRevision) return;
        pendingWallpaperPreferences = envelope; pendingWallpaperRevision = revision;
        applyDesiredState();
    }

    void requestLatestWallpaperPreferences() {
        if (!dream && !disposed) receiveWallpaperPreferences(HayyaWallpaperPreferences.read(getContext()));
    }

    long wallpaperPreferencesRevision() { return appliedWallpaperRevision; }

    private void applyPendingPreferences() {
        if (dream || disposed || !pageReady || desiredPaused || modRefreshInFlight || preferencesInFlight || pendingWallpaperPreferences == null) return;
        final String envelope = pendingWallpaperPreferences;
        final long revision = pendingWallpaperRevision;
        final int generation = pageGeneration;
        preferencesInFlight = true;
        evaluateJavascript("if(window.hayyaApplyWallpaperPreferences){window.hayyaApplyWallpaperPreferences(" + envelope + ");true}else{false}", value -> {
            if (disposed || generation != pageGeneration) return;
            preferencesInFlight = false;
            if ("true".equals(value)) {
                appliedWallpaperRevision = Math.max(appliedWallpaperRevision, revision);
                if (pendingWallpaperRevision == revision) pendingWallpaperPreferences = null;
                applyPendingPreferences();
            }
        });
    }

    private void applyWallpaperProfile() {
        evaluateJavascript("if(window.hayyaWallpaperProfile)window.hayyaWallpaperProfile({fps:" + wallpaperFps +
                ",maxDpr:" + Float.toString(wallpaperMaxDpr) + "})", null);
    }

    private void applyDesiredState() {
        if (!pageReady || disposed) return;
        if (wallpaper) {
            applyWallpaperProfile();
            if (modRefreshInFlight) {
                // Visibility can change while image decoding is awaiting a
                // Promise. An old completion must never resume a hidden scene.
                if (desiredPaused) evaluateJavascript("if(window.hayyaLifecycle)window.hayyaLifecycle('pause')", null);
                return;
            }
            if (!desiredPaused && settingsReloadPending) {
                settingsReloadPending = false;
                modRefreshInFlight = true;
                modRefreshPage = pageGeneration;
                final int token = ++modRefreshToken;
                evaluateJavascript("if(window.hayyaLifecycle)window.hayyaLifecycle('pause');" +
                        "Promise.resolve().then(()=>window.hayyaReloadPreferences?.()).catch(e=>console.warn('Wallpaper mod refresh failed',e))" +
                        ".then(()=>window.HayyaNative?.modRefreshFinished(" + token + "))", null);
                return;
            }
        }
        applyPendingPreferences();
        evaluateJavascript("if(window.hayyaLifecycle)window.hayyaLifecycle('" +
                (desiredPaused ? "pause" : "resume") + "')", null);
    }

    void evaluateStatus(ValueCallback<String> callback) {
        if (disposed || !pageReady) { callback.onReceiveValue("null"); return; }
        evaluateJavascript("window.hayyaWallpaperStatus?window.hayyaWallpaperStatus():null", callback);
    }

    void dispose() {
        if (disposed) return;
        disposed = true;
        pageReady = false;
        if (getParent() instanceof ViewGroup) ((ViewGroup) getParent()).removeView(this);
        stopLoading();
        removeJavascriptInterface("HayyaNative");
        loadUrl("about:blank");
        destroy();
    }

    public final class Bridge {
        @JavascriptInterface public void openScreensaverSettings() { if (!wallpaper) post(settingsAction); }
        @JavascriptInterface public void close() { if (!wallpaper) post(closeAction); }
        @JavascriptInterface public boolean isDream() { return dream; }
        @JavascriptInterface public boolean isWallpaper() { return wallpaper; }
        @JavascriptInterface public boolean isWallpaperSettings() { return wallpaperSettings; }
        @JavascriptInterface public boolean isWallpaperAvailable() { return isLiveWallpaperAvailable(getContext()); }
        @JavascriptInterface public void setWallpaper() {
            if (transfer != null && !dream && !wallpaper) post(transfer::setWallpaper);
        }
        @JavascriptInterface public void openWallpaperSettings() {
            if (transfer != null && !dream && !wallpaper) post(transfer::openWallpaperSettings);
        }
        @JavascriptInterface public String getWallpaperPreferences() {
            return HayyaWallpaperPreferences.read(getContext());
        }
        @JavascriptInterface public String applyWallpaperPreferences(String json) {
            if (dream) return HayyaWallpaperPreferences.read(getContext());
            String previous = HayyaWallpaperPreferences.read(getContext());
            // A passive engine may initialize the default record once, but
            // ongoing writes belong to the normal/settings activities.
            if (wallpaper && HayyaWallpaperPreferences.revision(previous) >= 0) return previous;
            String latest = HayyaWallpaperPreferences.apply(getContext(), json);
            if (HayyaWallpaperPreferences.revision(latest) != HayyaWallpaperPreferences.revision(previous))
                post(() -> HayyaWallpaperService.notifyPreferencesChanged(latest));
            return latest;
        }
        @JavascriptInterface public void ready() {
            final int generation = pageGeneration;
            post(() -> {
                if (disposed || generation != pageGeneration) return;
                pageReady = true;
                if (!dream) {
                    String envelope = HayyaWallpaperPreferences.read(getContext());
                    long revision = HayyaWallpaperPreferences.revision(envelope);
                    if (revision > appliedWallpaperRevision) { pendingWallpaperPreferences = envelope; pendingWallpaperRevision = revision; }
                }
                applyDesiredState();
            });
        }
        @JavascriptInterface public void modRefreshFinished(int token) {
            post(() -> {
                if (disposed || !modRefreshInFlight || token != modRefreshToken || pageGeneration != modRefreshPage) return;
                modRefreshInFlight = false;
                applyDesiredState();
            });
        }
        @JavascriptInterface public void contentChanged() {
            if (!dream && !wallpaper) post(HayyaWallpaperService::notifySettingsChanged);
        }
        @JavascriptInterface public void exportSettings(String json) {
            if (transfer != null && json != null && json.length() <= 262144) post(() -> transfer.exportSettings(json));
        }
        @JavascriptInterface public void exportBenchmark(String json) {
            if (transfer != null && json != null && json.length() <= 1048576) post(() -> transfer.exportBenchmark(json));
        }
        @JavascriptInterface public void importSettings() {
            if (transfer != null) post(transfer::importSettings);
        }
        @JavascriptInterface public void importMod() {
            if (transfer != null && !dream) post(transfer::importMod);
        }
    }
}
