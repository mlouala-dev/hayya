package com.hayya.app;

import android.app.Activity;
import android.app.WallpaperManager;
import android.content.ComponentName;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Launcher, manual preview, and settings entry point for the system dream picker. */
public class MainActivity extends Activity {
    private HayyaWebView scene;
    private static final int EXPORT_SETTINGS = 20;
    private static final int IMPORT_SETTINGS = 21;
    private static final int IMPORT_MOD = 22;
    private static final int MAX_MOD_BYTES = 32 * 1024 * 1024;
    private static final int MOD_CHUNK_BYTES = 64 * 1024;
    private String pendingExport;
    private String pendingExportLabel = "Settings";
    private final ExecutorService modReader = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "Hayya-mod-import");
        thread.setDaemon(true);
        return thread;
    });
    private Future<?> modRead;
    private boolean modImportBusy;
    private boolean modPickerPending;
    private volatile int modGeneration;

    protected boolean isWallpaperSettingsEntry() { return false; }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        HayyaWebView.SettingsTransfer transfers = new HayyaWebView.SettingsTransfer() {
                    public void exportSettings(String json) { beginExport(json); }
                    public void exportBenchmark(String json) { beginExport(json, "Hayya-benchmark.json", "Benchmark report"); }
                    public void importSettings() { beginImport(); }
                    public void importMod() { beginModImport(); }
                    public void setWallpaper() { openWallpaperPreview(); }
                    public void openWallpaperSettings() { MainActivity.this.openWallpaperSettings(); }
                };
        scene = isWallpaperSettingsEntry()
                ? HayyaWebView.wallpaperSettings(this, this::finish, this::openScreensaverSettings, transfers)
                : new HayyaWebView(this, false, this::finish, this::openScreensaverSettings, transfers);
        setContentView(scene);
    }

    private void openWallpaperSettings() {
        try { startActivity(new Intent(this, WallpaperSettingsActivity.class)); }
        catch (ActivityNotFoundException | SecurityException exception) {
            Toast.makeText(this, "Wallpaper settings are unavailable.", Toast.LENGTH_LONG).show();
        }
    }

    private void openWallpaperPreview() {
        if (!HayyaWebView.isLiveWallpaperAvailable(this)) {
            Toast.makeText(this, "Live wallpapers are unavailable or restricted on this device.", Toast.LENGTH_LONG).show();
            return;
        }
        Intent preview = new Intent(WallpaperManager.ACTION_CHANGE_LIVE_WALLPAPER);
        preview.putExtra(WallpaperManager.EXTRA_LIVE_WALLPAPER_COMPONENT,
                new ComponentName(this, HayyaWallpaperService.class));
        try { startActivity(preview); }
        catch (ActivityNotFoundException | SecurityException exception) {
            Toast.makeText(this, "This device does not expose a live wallpaper preview.", Toast.LENGTH_LONG).show();
        }
    }

    private void beginExport(String json) {
        beginExport(json, "Hayya-settings.json", "Settings");
    }

    private void beginExport(String json, String filename, String label) {
        pendingExport = json;
        pendingExportLabel = label;
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("application/json");
        picker.putExtra(Intent.EXTRA_TITLE, filename);
        try { startActivityForResult(picker, EXPORT_SETTINGS); }
        catch (ActivityNotFoundException exception) { showTransferError(); pendingExport = null; }
    }

    private void beginImport() {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("*/*");
        picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain"});
        try { startActivityForResult(picker, IMPORT_SETTINGS); }
        catch (ActivityNotFoundException exception) { showTransferError(); }
    }

    private void beginModImport() {
        if (modImportBusy || scene == null || isFinishing() || isDestroyed()) return;
        modImportBusy = true;
        modPickerPending = true;
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        // Providers often identify the custom extension as generic binary.
        // Keep every document selectable; the archive loader validates content.
        picker.setType("*/*");
        try { startActivityForResult(picker, IMPORT_MOD); }
        catch (ActivityNotFoundException exception) {
            modImportBusy = false;
            modPickerPending = false;
            showModError("This device does not expose a document picker.");
        }
    }

    private static final class ModDocument {
        final String id = UUID.randomUUID().toString();
        final String name;
        final List<byte[]> chunks;
        final int size;
        ModDocument(String name, List<byte[]> chunks, int size) {
            this.name = name; this.chunks = chunks; this.size = size;
        }
    }

    private ModDocument readMod(Uri uri, int generation) throws IOException {
        String name = "Hayya-mod.hymod";
        try (Cursor metadata = getContentResolver().query(uri,
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (metadata != null && metadata.moveToFirst()) {
                int nameColumn = metadata.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeColumn = metadata.getColumnIndex(OpenableColumns.SIZE);
                if (nameColumn >= 0 && !metadata.isNull(nameColumn)) {
                    String candidate = metadata.getString(nameColumn);
                    if (candidate != null && !candidate.isEmpty()) name = candidate.substring(0, Math.min(candidate.length(), 240));
                }
                if (sizeColumn >= 0 && !metadata.isNull(sizeColumn) && metadata.getLong(sizeColumn) > MAX_MOD_BYTES)
                    throw new IOException("The mod exceeds the 32 MiB limit.");
            }
        }
        List<byte[]> chunks = new ArrayList<>();
        int total = 0;
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException("The selected document is unavailable.");
            byte[] buffer = new byte[MOD_CHUNK_BYTES];
            int count, used = 0;
            while ((count = input.read(buffer, used, buffer.length - used)) != -1) {
                if (generation != modGeneration || Thread.currentThread().isInterrupted())
                    throw new IOException("Mod import cancelled.");
                if (count == 0) continue;
                if (total > MAX_MOD_BYTES - count) throw new IOException("The mod exceeds the 32 MiB limit.");
                total += count;
                used += count;
                if (used == buffer.length) {
                    chunks.add(buffer);
                    buffer = new byte[MOD_CHUNK_BYTES];
                    used = 0;
                }
            }
            if (used > 0) chunks.add(Arrays.copyOf(buffer, used));
        }
        if (total == 0) throw new IOException("The selected mod is empty.");
        return new ModDocument(name, chunks, total);
    }

    private boolean currentMod(int generation) {
        return generation == modGeneration && modImportBusy && scene != null && !isFinishing() && !isDestroyed();
    }

    private void importMod(Uri uri) {
        final int generation = ++modGeneration;
        modRead = modReader.submit(() -> {
            try {
                ModDocument document = readMod(uri, generation);
                runOnUiThread(() -> {
                    if (!currentMod(generation)) return;
                    try {
                        JSONObject metadata = new JSONObject().put("id", document.id).put("name", document.name).put("size", document.size);
                        modStep(generation, document.id, "hayyaBeginModImport", metadata.toString(),
                                () -> sendModChunk(generation, document, 0));
                    } catch (Exception exception) { failModImport(generation, document.id, exception.getMessage()); }
                });
            } catch (Exception exception) {
                runOnUiThread(() -> failModImport(generation, null, exception.getMessage()));
            }
        });
    }

    private void modStep(int generation, String id, String function, String arguments, Runnable next) {
        if (!currentMod(generation)) return;
        String script = "(()=>{try{const fn=window[" + JSONObject.quote(function)
                + "];return typeof fn==='function'&&fn(" + arguments + ")!==false}catch(error){return false}})()";
        try {
            scene.evaluateJavascript(script, result -> {
                if (!currentMod(generation)) return;
                if (!"true".equals(result)) {
                    failModImport(generation, id, "The app could not accept this mod transfer.");
                    return;
                }
                try { next.run(); }
                catch (Exception exception) { failModImport(generation, id, exception.getMessage()); }
            });
        } catch (Exception exception) { failModImport(generation, id, exception.getMessage()); }
    }

    private void sendModChunk(int generation, ModDocument document, int index) {
        if (!currentMod(generation)) return;
        if (index >= document.chunks.size()) {
            modStep(generation, document.id, "hayyaFinishModImport", JSONObject.quote(document.id), () -> {
                modImportBusy = false;
                modRead = null;
            });
            return;
        }
        // Release each byte chunk after encoding, and wait for JS acknowledgement
        // before posting the next one. No large script crosses WebView's IPC.
        String encoded = Base64.encodeToString(document.chunks.set(index, null), Base64.NO_WRAP);
        modStep(generation, document.id, "hayyaAppendModImport", JSONObject.quote(document.id) + "," + JSONObject.quote(encoded),
                () -> sendModChunk(generation, document, index + 1));
    }

    private void failModImport(int generation, String id, String message) {
        if (!currentMod(generation)) return;
        modImportBusy = false;
        modRead = null;
        if (id != null) {
            try {
                scene.evaluateJavascript("if(window.hayyaAbortModImport)window.hayyaAbortModImport("
                        + JSONObject.quote(id) + "," + JSONObject.quote(message == null ? "Mod import failed." : message) + ")", null);
            } catch (Exception ignored) { /* A view that has just closed cannot receive cleanup. */ }
        }
        showModError(message);
    }

    private void showModError(String message) {
        Toast.makeText(this, message == null ? "Unable to open this Hayya mod." : message, Toast.LENGTH_LONG).show();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == IMPORT_MOD) {
            if (!modImportBusy || !modPickerPending) return;
            modPickerPending = false;
            if (result != RESULT_OK || data == null || data.getData() == null) { modImportBusy = false; return; }
            importMod(data.getData());
            return;
        }
        if (request != EXPORT_SETTINGS && request != IMPORT_SETTINGS) return;
        if (result != RESULT_OK || data == null || data.getData() == null) { pendingExport = null; return; }
        Uri uri = data.getData();
        try {
            if (request == EXPORT_SETTINGS && pendingExport != null) {
                try (OutputStream output = getContentResolver().openOutputStream(uri)) {
                    if (output == null) throw new java.io.IOException("Document unavailable");
                    output.write(pendingExport.getBytes(StandardCharsets.UTF_8));
                }
                Toast.makeText(this, pendingExportLabel + " exported", Toast.LENGTH_SHORT).show();
            } else if (request == IMPORT_SETTINGS) {
                try (InputStream input = getContentResolver().openInputStream(uri);
                     ByteArrayOutputStream content = new ByteArrayOutputStream()) {
                    if (input == null) throw new java.io.IOException("Document unavailable");
                    byte[] buffer = new byte[4096];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        if (content.size() + count > 262144) throw new java.io.IOException("Settings file too large");
                        content.write(buffer, 0, count);
                    }
                    String json = content.toString(StandardCharsets.UTF_8.name());
                    new JSONObject(json);
                    if (scene != null) scene.evaluateJavascript("if(window.hayyaImportSettings)window.hayyaImportSettings(" + JSONObject.quote(json) + ")", null);
                }
            }
        } catch (Exception exception) { showTransferError(); }
        finally { pendingExport = null; }
    }

    private void showTransferError() {
        Toast.makeText(this, "Unable to open this settings document. Choose a valid Hayya JSON file.", Toast.LENGTH_LONG).show();
    }

    private void openScreensaverSettings() {
        try { startActivity(new Intent(Settings.ACTION_DREAM_SETTINGS)); }
        catch (ActivityNotFoundException exception) {
            Toast.makeText(this, "This device does not expose Android screensaver settings.", Toast.LENGTH_LONG).show();
            try { startActivity(new Intent(Settings.ACTION_DISPLAY_SETTINGS)); }
            catch (ActivityNotFoundException ignored) { /* OEM has no settings activity. */ }
        }
    }

    @Override protected void onPause() {
        if (scene != null) scene.pauseScene();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        if (scene != null) { scene.requestLatestWallpaperPreferences(); scene.resumeScene(); }
    }
    @Override protected void onDestroy() {
        modGeneration++;
        modImportBusy = false;
        modPickerPending = false;
        if (modRead != null) modRead.cancel(true);
        modReader.shutdownNow();
        if (scene != null) { scene.dispose(); scene = null; }
        super.onDestroy();
    }
}
