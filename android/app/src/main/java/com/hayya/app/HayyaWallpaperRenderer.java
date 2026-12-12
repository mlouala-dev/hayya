package com.hayya.app;

import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.Matrix;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** GPU-only WebView texture compositor; EGL and texture access stay on one thread. */
final class HayyaWallpaperRenderer {
    interface Listener { void onInputSurface(Surface surface); void onError(String message); }
    private static final String TAG = "HayyaWallpaper";
    // Preview and active engines share EGL's default display, but never a
    // context. Terminating it for one engine must not invalidate its sibling.
    private static final Object DISPLAY_LOCK = new Object();
    private static EGLDisplay sharedDisplay = EGL14.EGL_NO_DISPLAY;
    private static int displayUsers;
    private static final String VERTEX = "attribute vec2 aPosition;attribute vec2 aTexCoord;"
            + "uniform mat4 uTexture;uniform mat4 uView;varying vec2 vTexCoord;"
            + "void main(){gl_Position=uView*vec4(aPosition,0.0,1.0);"
            + "vTexCoord=(uTexture*vec4(aTexCoord,0.0,1.0)).xy;}";
    private static final String FRAGMENT = "#extension GL_OES_EGL_image_external : require\n"
            + "precision mediump float;uniform samplerExternalOES uScene;varying vec2 vTexCoord;"
            + "void main(){gl_FragColor=texture2D(uScene,vTexCoord);}";
    private final Handler main;
    private final HandlerThread thread;
    private final Handler gl;
    private final FloatBuffer vertices;
    private final float[] textureMatrix = new float[16], viewMatrix = new float[16];
    private final Runnable drawFrame = this::draw;
    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext context = EGL14.EGL_NO_CONTEXT;
    private EGLSurface output = EGL14.EGL_NO_SURFACE;
    private SurfaceTexture texture;
    private Surface input;
    private int program, textureId, positionLocation, texCoordLocation, textureLocation, viewLocation, samplerLocation;
    private boolean scheduled, newFrame, hasFrame, redraw;
    private long lastDraw;
    private volatile int generation;
    private Listener listener;
    private volatile boolean visible, closed, ready;
    private volatile int width, height, fps = 30;
    private volatile float zoom;
    private volatile long frames, receivedFrames, errors, lastFrameAt;
    private volatile String lastError = "";

    private static EGLDisplay acquireDisplay() {
        synchronized (DISPLAY_LOCK) {
            if (displayUsers == 0) {
                EGLDisplay candidate = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
                int[] version = new int[2];
                if (candidate == EGL14.EGL_NO_DISPLAY || !EGL14.eglInitialize(candidate, version, 0, version, 1))
                    throw new IllegalStateException("Unable to initialize EGL");
                sharedDisplay = candidate;
            }
            displayUsers++;
            return sharedDisplay;
        }
    }

    private static void releaseDisplay() {
        synchronized (DISPLAY_LOCK) {
            if (displayUsers > 0 && --displayUsers == 0) {
                EGL14.eglTerminate(sharedDisplay); sharedDisplay = EGL14.EGL_NO_DISPLAY;
            }
        }
    }

    HayyaWallpaperRenderer(Handler main, int engineId) {
        this.main = main;
        vertices = ByteBuffer.allocateDirect(16 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        vertices.put(new float[]{-1,-1,0,0, 1,-1,1,0, -1,1,0,1, 1,1,1,1}).position(0);
        thread = new HandlerThread("Hayya-wallpaper-GL-" + engineId);
        thread.start(); gl = new Handler(thread.getLooper());
    }

    void start(Surface surface, int width, int height, Listener listener) {
        if (closed) return;
        this.width = width; this.height = height;
        gl.post(() -> {
            releaseGl(); this.listener = listener;
            final int token = ++generation;
            try {
                createGl(surface, width, height); ready = true;
                final Surface producer = input;
                main.post(() -> { if (!closed && ready && token == generation) listener.onInputSurface(producer); });
            } catch (RuntimeException failure) { fail("initialize", failure); }
        });
    }

    void setVisible(boolean value) {
        visible = value;
        gl.post(() -> {
            if (!value) { gl.removeCallbacks(drawFrame); scheduled = false; }
            else { redraw = hasFrame; schedule(); }
        });
    }
    void setFrameRate(int value) { fps = value <= 15 ? 15 : 30; }
    void setZoom(float value) {
        zoom = Math.max(0, Math.min(1, value));
        gl.post(() -> { redraw = true; schedule(); });
    }

    private void createGl(Surface surface, int width, int height) {
        if (surface == null || !surface.isValid()) throw new IllegalStateException("Wallpaper surface unavailable");
        display = acquireDisplay();
        int[] attributes = {EGL14.EGL_RED_SIZE,8, EGL14.EGL_GREEN_SIZE,8, EGL14.EGL_BLUE_SIZE,8,
                EGL14.EGL_ALPHA_SIZE,0, EGL14.EGL_RENDERABLE_TYPE,EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_SURFACE_TYPE,EGL14.EGL_WINDOW_BIT, EGL14.EGL_NONE};
        EGLConfig[] configs = new EGLConfig[1]; int[] count = new int[1];
        if (!EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) || count[0] == 0)
            throw new IllegalStateException("No GLES2 wallpaper configuration");
        context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT,
                new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION,2,EGL14.EGL_NONE}, 0);
        output = EGL14.eglCreateWindowSurface(display, configs[0], surface, new int[]{EGL14.EGL_NONE}, 0);
        if (context == EGL14.EGL_NO_CONTEXT || output == EGL14.EGL_NO_SURFACE || !EGL14.eglMakeCurrent(display, output, output, context))
            throw new IllegalStateException("Unable to attach wallpaper EGL surface");
        EGL14.eglSwapInterval(display, 1);
        program = linkProgram(VERTEX, FRAGMENT);
        positionLocation = GLES20.glGetAttribLocation(program, "aPosition");
        texCoordLocation = GLES20.glGetAttribLocation(program, "aTexCoord");
        textureLocation = GLES20.glGetUniformLocation(program, "uTexture");
        viewLocation = GLES20.glGetUniformLocation(program, "uView");
        samplerLocation = GLES20.glGetUniformLocation(program, "uScene");
        int[] ids = new int[1]; GLES20.glGenTextures(1, ids, 0); textureId = ids[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        texture = new SurfaceTexture(textureId); texture.setDefaultBufferSize(width, height);
        texture.setOnFrameAvailableListener(value -> {
            if (value != texture || !ready || closed) return;
            receivedFrames++; newFrame = true; schedule();
        }, gl);
        input = new Surface(texture);
        GLES20.glViewport(0, 0, width, height); GLES20.glClearColor(0.03f, 0.04f, 0.06f, 1);
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        if (!EGL14.eglSwapBuffers(display, output)) throw new IllegalStateException("Initial wallpaper buffer failed");
    }

    private void schedule() {
        if (!visible || !ready || closed || scheduled || !(newFrame || redraw)) return;
        scheduled = true;
        gl.postDelayed(drawFrame, Math.max(0, lastDraw + 1000 / fps - SystemClock.uptimeMillis()));
    }
    private void draw() {
        scheduled = false;
        if (!visible || !ready || closed || !(newFrame || redraw)) return;
        try {
            if (newFrame) { texture.updateTexImage(); texture.getTransformMatrix(textureMatrix); newFrame = false; hasFrame = true; }
            if (!hasFrame) return;
            redraw = false; Matrix.setIdentityM(viewMatrix, 0);
            float scale = 1 + zoom * 0.04f; Matrix.scaleM(viewMatrix, 0, scale, scale, 1);
            GLES20.glViewport(0, 0, width, height); GLES20.glUseProgram(program);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0); GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId);
            GLES20.glUniform1i(samplerLocation, 0);
            GLES20.glUniformMatrix4fv(textureLocation, 1, false, textureMatrix, 0);
            GLES20.glUniformMatrix4fv(viewLocation, 1, false, viewMatrix, 0);
            vertices.position(0); GLES20.glVertexAttribPointer(positionLocation, 2, GLES20.GL_FLOAT, false, 16, vertices);
            vertices.position(2); GLES20.glVertexAttribPointer(texCoordLocation, 2, GLES20.GL_FLOAT, false, 16, vertices);
            GLES20.glEnableVertexAttribArray(positionLocation); GLES20.glEnableVertexAttribArray(texCoordLocation);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            if (!EGL14.eglSwapBuffers(display, output)) throw new IllegalStateException("Wallpaper swap failed: " + EGL14.eglGetError());
            frames++; lastDraw = lastFrameAt = SystemClock.uptimeMillis();
        } catch (RuntimeException failure) { fail("draw", failure); }
    }
    private static int shader(int type, String source) {
        int value = GLES20.glCreateShader(type); GLES20.glShaderSource(value, source); GLES20.glCompileShader(value);
        int[] success = new int[1]; GLES20.glGetShaderiv(value, GLES20.GL_COMPILE_STATUS, success, 0);
        if (success[0] == 0) { String error = GLES20.glGetShaderInfoLog(value); GLES20.glDeleteShader(value); throw new IllegalStateException(error); }
        return value;
    }
    private static int linkProgram(String vertex, String fragment) {
        int a = shader(GLES20.GL_VERTEX_SHADER, vertex), b = shader(GLES20.GL_FRAGMENT_SHADER, fragment);
        int value = GLES20.glCreateProgram(); GLES20.glAttachShader(value, a); GLES20.glAttachShader(value, b);
        GLES20.glLinkProgram(value); GLES20.glDeleteShader(a); GLES20.glDeleteShader(b);
        int[] success = new int[1]; GLES20.glGetProgramiv(value, GLES20.GL_LINK_STATUS, success, 0);
        if (success[0] == 0) { String error = GLES20.glGetProgramInfoLog(value); GLES20.glDeleteProgram(value); throw new IllegalStateException(error); }
        return value;
    }
    private void fail(String stage, RuntimeException failure) {
        errors++; lastError = stage + ": " + failure.getClass().getSimpleName() + ": " + failure.getMessage();
        Log.e(TAG, lastError, failure); final Listener callback = listener; final String message = lastError;
        releaseGl(); if (callback != null) main.post(() -> callback.onError(message));
    }
    void stopAndWait() {
        ready = false; CountDownLatch stopped = new CountDownLatch(1);
        if (!gl.post(() -> { try { releaseGl(); } finally { stopped.countDown(); } })) return;
        try { if (!stopped.await(1500, TimeUnit.MILLISECONDS)) Log.w(TAG, "Timed out releasing wallpaper surface"); }
        catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
    }
    void close() { if (closed) return; visible = false; closed = true; stopAndWait(); thread.quitSafely(); }
    private void releaseGl() {
        generation++; ready = false; gl.removeCallbacks(drawFrame);
        scheduled = newFrame = hasFrame = redraw = false; lastDraw = 0;
        if (texture != null) texture.setOnFrameAvailableListener(null);
        if (input != null) { input.release(); input = null; }
        if (texture != null) { texture.release(); texture = null; }
        if (display != EGL14.EGL_NO_DISPLAY) {
            if (context != EGL14.EGL_NO_CONTEXT && output != EGL14.EGL_NO_SURFACE) {
                EGL14.eglMakeCurrent(display, output, output, context);
                if (program != 0) GLES20.glDeleteProgram(program);
                if (textureId != 0) GLES20.glDeleteTextures(1, new int[]{textureId}, 0);
            }
            EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (output != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, output);
            if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context);
            EGL14.eglReleaseThread(); releaseDisplay();
        }
        program = textureId = 0; context = EGL14.EGL_NO_CONTEXT; output = EGL14.EGL_NO_SURFACE; display = EGL14.EGL_NO_DISPLAY;
    }
    String diagnostics() {
        return "ready=" + ready + " visible=" + visible + " size=" + width + "x" + height + " fpsLimit=" + fps
                + " frames=" + frames + " receivedFrames=" + receivedFrames + " lastFrameUptime=" + lastFrameAt
                + " errors=" + errors + " lastError=" + lastError;
    }
}
