package com.hayya.app;

import android.app.Presentation;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.service.wallpaper.WallpaperService;
import android.util.Log;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.Window;
import android.view.WindowManager;
import java.io.FileDescriptor;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Live wallpaper uses a private VirtualDisplay/Presentation GPU bridge to
 * preserve the local scene and mod renderer, without screen capture or copies. */
public final class HayyaWallpaperService extends WallpaperService {
    private static final String TAG = "HayyaWallpaper";
    private static final Set<HayyaWallpaperService> SERVICES = Collections.newSetFromMap(new IdentityHashMap<>());
    private final Handler main = new Handler(Looper.getMainLooper());
    private final CopyOnWriteArrayList<SceneEngine> engines = new CopyOnWriteArrayList<>();
    private int nextEngineId;
    private PowerManager power;
    private boolean receiverRegistered, thermalRegistered;
    private volatile int thermalStatus;
    private final BroadcastReceiver powerReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { updateProfiles(); }
    };
    private PowerManager.OnThermalStatusChangedListener thermalListener;

    @Override public void onCreate() {
        super.onCreate();
        synchronized (SERVICES) { SERVICES.add(this); }
        power = (PowerManager) getSystemService(POWER_SERVICE);
        IntentFilter filter = new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(powerReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(powerReceiver, filter);
        receiverRegistered = true;
        if (Build.VERSION.SDK_INT >= 29 && power != null) {
            thermalStatus = power.getCurrentThermalStatus();
            thermalListener = status -> main.post(() -> { thermalStatus = status; updateProfiles(); });
            power.addThermalStatusListener(thermalListener); thermalRegistered = true;
        }
    }

    @Override public Engine onCreateEngine() {
        SceneEngine engine = new SceneEngine(++nextEngineId);
        engines.add(engine); return engine;
    }

    /** Launcher owns preference writes; preview/active engines each refresh
     * their scene without global WebView timers or shared renderer instances. */
    public static void notifySettingsChanged() {
        synchronized (SERVICES) {
            for (HayyaWallpaperService service : SERVICES) service.main.post(() -> {
                for (SceneEngine engine : service.engines) if (engine.scene != null) engine.scene.requestSettingsReload();
            });
        }
    }

    public static void notifyPreferencesChanged(String envelope) {
        synchronized (SERVICES) {
            for (HayyaWallpaperService service : SERVICES) service.main.post(() -> {
                for (SceneEngine engine : service.engines) if (engine.scene != null) engine.scene.receiveWallpaperPreferences(envelope);
            });
        }
    }

    private boolean powerSaving() {
        return (power != null && power.isPowerSaveMode()) ||
                (Build.VERSION.SDK_INT >= 29 && thermalStatus >= PowerManager.THERMAL_STATUS_MODERATE);
    }
    private void updateProfiles() { for (SceneEngine engine : engines) engine.updateProfile(); }

    @Override public void onDestroy() {
        for (SceneEngine engine : new ArrayList<>(engines)) engine.dispose();
        if (receiverRegistered) { unregisterReceiver(powerReceiver); receiverRegistered = false; }
        if (Build.VERSION.SDK_INT >= 29 && thermalRegistered && power != null) power.removeThermalStatusListener(thermalListener);
        synchronized (SERVICES) { SERVICES.remove(this); }
        super.onDestroy();
    }

    @Override protected void dump(FileDescriptor fd, PrintWriter writer, String[] arguments) {
        super.dump(fd, writer, arguments);
        // A diagnostics request samples JavaScript once; there is no hidden
        // polling timer. A timeout never blocks the wallpaper's main thread.
        SceneEngine[] snapshot = engines.toArray(new SceneEngine[0]);
        CountDownLatch sampled = new CountDownLatch(snapshot.length);
        Runnable sample = () -> {
            for (SceneEngine engine : snapshot) {
                HayyaWebView scene = engine.scene;
                if (scene == null) {
                    engine.sceneStatus = "{\"diagnostic\":\"no-webview\"}";
                    engine.sceneStatusAt = SystemClock.uptimeMillis(); sampled.countDown();
                } else scene.evaluateStatus(value -> {
                    engine.sceneStatus = value == null || "null".equals(value)
                            ? "{\"diagnostic\":\"page-not-ready-or-status-unavailable\"}" : value;
                    engine.sceneStatusAt = SystemClock.uptimeMillis(); sampled.countDown();
                });
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            // Service.dump may be dispatched on main. Trigger the asynchronous
            // JS sample here but print the preceding cached result; waiting
            // would prevent the WebView callback from ever completing.
            sample.run();
        } else {
            main.post(sample);
            try { sampled.await(1200, TimeUnit.MILLISECONDS); }
            catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
        }
        writer.println("HayyaWallpaper engines=" + engines.size() + " powerSaving=" + powerSaving() + " thermalStatus=" + thermalStatus);
        for (SceneEngine engine : snapshot) engine.dumpState(writer);
    }

    private final class SceneEngine extends Engine {
        private final int id;
        private final HayyaWallpaperRenderer renderer;
        private volatile HayyaWebView scene;
        private volatile Presentation presentation;
        private volatile VirtualDisplay virtualDisplay;
        private volatile boolean visible, surfaceReady, disposed;
        private volatile int width, height, generation, failures, targetFps = 30;
        private volatile long visibleSince, visibleMillis, sceneStatusAt;
        private volatile String lastError = "", sceneStatus = "null";
        private final Runnable retry = this::startBridge;

        SceneEngine(int id) { this.id = id; renderer = new HayyaWallpaperRenderer(main, id); }

        @Override public void onCreate(SurfaceHolder holder) {
            super.onCreate(holder);
            // Fixed visible-display world avoids allocating multiple launcher
            // pages and never intercepts icon/home-screen interaction.
            setOffsetNotificationsEnabled(false); setTouchEventsEnabled(false);
        }
        @Override public void onSurfaceCreated(SurfaceHolder holder) {
            super.onSurfaceCreated(holder); surfaceReady = true;
            Rect frame = holder.getSurfaceFrame(); resize(frame.width(), frame.height());
        }
        @Override public void onSurfaceChanged(SurfaceHolder holder, int format, int width, int height) {
            super.onSurfaceChanged(holder, format, width, height); surfaceReady = true; resize(width, height);
        }
        private void resize(int width, int height) {
            width = Math.max(1, width); height = Math.max(1, height);
            if (this.width == width && this.height == height && (scene != null || presentation != null)) return;
            this.width = width; this.height = height; failures = 0;
            stopBridge(); if (surfaceReady && !disposed) startBridge();
        }
        private void startBridge() {
            main.removeCallbacks(retry);
            if (disposed || !surfaceReady || width <= 0 || height <= 0 || scene != null || presentation != null) return;
            Surface surface = getSurfaceHolder().getSurface();
            if (surface == null || !surface.isValid()) return;
            final int token = ++generation;
            renderer.start(surface, width, height, new HayyaWallpaperRenderer.Listener() {
                @Override public void onInputSurface(Surface producer) {
                    if (disposed || token != generation || !surfaceReady) return;
                    try {
                        DisplayManager manager = (DisplayManager) getSystemService(DISPLAY_SERVICE);
                        int density = getResources().getDisplayMetrics().densityDpi;
                        virtualDisplay = manager.createVirtualDisplay("Hayya wallpaper " + id, width, height, density,
                                producer, DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY | DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION);
                        if (virtualDisplay == null) throw new IllegalStateException("Virtual display unavailable");
                        presentation = new Presentation(HayyaWallpaperService.this, virtualDisplay.getDisplay());
                        Window window = presentation.getWindow();
                        if (window != null) {
                            window.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                                    | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE);
                            window.setBackgroundDrawableResource(android.R.color.black);
                        }
                        scene = HayyaWebView.wallpaper(presentation.getContext());
                        presentation.setContentView(scene);
                        presentation.setOnCancelListener(dialog -> {
                            if (!disposed && token == generation) bridgeFailed("Presentation removed");
                        });
                        presentation.show(); updateProfile();
                        scene.setWallpaperVisible(visible); renderer.setVisible(visible);
                        Log.i(TAG, "engine=" + id + " ready size=" + width + "x" + height + " preview=" + isPreview());
                    } catch (RuntimeException failure) { bridgeFailed("presentation: " + failure); }
                }
                @Override public void onError(String message) { if (token == generation) bridgeFailed(message); }
            });
        }
        private void bridgeFailed(String message) {
            lastError = message; failures++; Log.e(TAG, "engine=" + id + " " + message); stopBridge();
            if (!disposed && visible && surfaceReady && failures <= 3) main.postDelayed(retry, 2000);
        }
        private void stopBridge() {
            generation++; main.removeCallbacks(retry); renderer.setVisible(false);
            if (scene != null) { scene.setWallpaperVisible(false); scene.dispose(); scene = null; }
            if (presentation != null) { presentation.setOnCancelListener(null); presentation.dismiss(); presentation = null; }
            if (virtualDisplay != null) { virtualDisplay.release(); virtualDisplay = null; }
            renderer.stopAndWait();
        }
        @Override public void onVisibilityChanged(boolean visible) {
            super.onVisibilityChanged(visible);
            if (this.visible != visible) {
                long now = SystemClock.elapsedRealtime();
                if (visible) visibleSince = now; else visibleMillis += now - visibleSince;
            }
            this.visible = visible;
            if (visible) {
                if (scene == null) { failures = 0; startBridge(); }
                updateProfile();
                // contentChanged queues a reload only after an actual edit.
                // Returning home must resume this world, not reload/reset it.
                if (scene != null) scene.setWallpaperVisible(true);
                renderer.setVisible(scene != null);
            } else {
                if (scene != null) scene.setWallpaperVisible(false);
                renderer.setVisible(false); main.removeCallbacks(retry);
            }
            Log.i(TAG, "engine=" + id + " visible=" + visible + " " + renderer.diagnostics());
        }
        void updateProfile() {
            boolean economical = powerSaving(); targetFps = economical ? 15 : 30;
            renderer.setFrameRate(targetFps);
            if (scene != null) scene.setWallpaperProfile(targetFps, economical ? 0.75f : 1f);
        }
        @Override public void onZoomChanged(float zoom) { renderer.setZoom(zoom); }
        @Override public void onSurfaceRedrawNeeded(SurfaceHolder holder) {
            super.onSurfaceRedrawNeeded(holder); if (visible && scene == null) startBridge();
        }
        @Override public void onSurfaceDestroyed(SurfaceHolder holder) {
            surfaceReady = false; stopBridge(); super.onSurfaceDestroyed(holder);
        }
        @Override public void onDestroy() { dispose(); super.onDestroy(); }
        private void dispose() {
            if (disposed) return; disposed = true;
            if (visible) visibleMillis += SystemClock.elapsedRealtime() - visibleSince;
            visible = false; stopBridge(); renderer.close(); engines.remove(this);
        }
        private void dumpState(PrintWriter writer) {
            long totalVisible = visibleMillis + (visible ? SystemClock.elapsedRealtime() - visibleSince : 0);
            writer.println("  engine=" + id + " preview=" + isPreview() + " visible=" + visible
                    + " surface=" + surfaceReady + " webView=" + (scene != null) + " virtualDisplay=" + (virtualDisplay != null)
                    + " size=" + width + "x" + height + " targetFps=" + targetFps + " visibleMillis=" + totalVisible
                    + " preferencesRevision=" + (scene == null ? -1 : scene.wallpaperPreferencesRevision())
                    + " failures=" + failures + " lastError=" + lastError);
            writer.println("    " + renderer.diagnostics());
            writer.println("    sceneStatusUptime=" + sceneStatusAt + " sceneStatus=" + sceneStatus);
        }
    }
}
