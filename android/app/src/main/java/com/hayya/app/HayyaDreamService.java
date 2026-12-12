package com.hayya.app;

import android.content.Intent;
import android.provider.Settings;
import android.service.dreams.DreamService;

/** Registered system screensaver. Android owns activation, dismissal, and charging policy. */
public final class HayyaDreamService extends DreamService {
    private HayyaWebView scene;

    @Override public void onAttachedToWindow() {
        super.onAttachedToWindow();
        setInteractive(false);
        setFullscreen(true);
        setScreenBright(false);
        scene = new HayyaWebView(this, true, this::finish, () -> {
            Intent intent = new Intent(Settings.ACTION_DREAM_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        }, null);
        setContentView(scene);
        scene.pauseScene();
    }
    @Override public void onDreamingStarted() {
        super.onDreamingStarted();
        if (scene != null) scene.resumeScene();
    }
    @Override public void onDreamingStopped() {
        if (scene != null) scene.pauseScene();
        super.onDreamingStopped();
    }
    @Override public void onDetachedFromWindow() {
        if (scene != null) { scene.dispose(); scene = null; }
        super.onDetachedFromWindow();
    }
}
