package com.hayya.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;

/** App-private, revisioned native copy for existing and newly created engines.
 * Settings are shared with the launcher; only wallpaper playback has its own
 * default and persistence. No exported receiver or external IPC accepts edits. */
final class HayyaWallpaperPreferences {
    private static final String STORE = "hayya_wallpaper_preferences";
    private static final String ENVELOPE = "envelope";
    private static final int MAX_LENGTH = 262144;

    private static SharedPreferences store(Context context) {
        return context.getApplicationContext().getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    static synchronized String read(Context context) {
        return store(context).getString(ENVELOPE, "null");
    }

    static long revision(String envelope) {
        if (envelope == null || envelope.length() > MAX_LENGTH) return -1;
        try { return new JSONObject(envelope).optLong("revision", -1); }
        catch (JSONException malformed) { return -1; }
    }

    static synchronized String apply(Context context, String json) {
        if (json == null || json.length() > MAX_LENGTH || json.getBytes(StandardCharsets.UTF_8).length > MAX_LENGTH) return read(context);
        try {
            JSONObject update = new JSONObject(json);
            if (update.has("settings") && !(update.get("settings") instanceof JSONObject)) return read(context);
            if (update.has("speed") && !(update.get("speed") instanceof Number)) return read(context);
            JSONObject current;
            try { current = new JSONObject(read(context)); } catch (JSONException absent) { current = new JSONObject(); }
            JSONObject previous = current.optJSONObject("payload");
            JSONObject payload = previous == null ? new JSONObject() : new JSONObject(previous.toString());
            if (update.has("settings")) payload.put("settings", update.getJSONObject("settings"));
            if (update.has("speed")) {
                double speed = update.getDouble("speed");
                if (!Double.isFinite(speed) || speed <= 0 || speed > 20) return read(context);
                payload.put("speed", speed);
            } else if (!payload.has("speed")) payload.put("speed", 0.5);
            // A partial first speed update must not erase the settings snapshot.
            if (!payload.has("settings")) payload.put("settings", new JSONObject());
            if (previous != null && equivalent(previous, payload)) return current.toString();
            JSONObject envelope = new JSONObject();
            envelope.put("revision", Math.max(0, current.optLong("revision", 0)) + 1);
            envelope.put("payload", payload);
            String encoded = envelope.toString();
            if (encoded.length() > MAX_LENGTH || encoded.getBytes(StandardCharsets.UTF_8).length > MAX_LENGTH) return read(context);
            store(context).edit().putString(ENVELOPE, encoded).apply();
            return encoded;
        } catch (JSONException malformed) { return read(context); }
    }

    private static boolean equivalent(Object a, Object b) throws JSONException {
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject left = (JSONObject) a, right = (JSONObject) b;
            if (left.length() != right.length()) return false;
            java.util.Iterator<String> keys = left.keys();
            while (keys.hasNext()) { String key = keys.next(); if (!right.has(key) || !equivalent(left.get(key), right.get(key))) return false; }
            return true;
        }
        if (a instanceof org.json.JSONArray && b instanceof org.json.JSONArray) {
            org.json.JSONArray left = (org.json.JSONArray) a, right = (org.json.JSONArray) b;
            if (left.length() != right.length()) return false;
            for (int i = 0; i < left.length(); i++) if (!equivalent(left.get(i), right.get(i))) return false;
            return true;
        }
        if (a instanceof Number && b instanceof Number) return Double.compare(((Number) a).doubleValue(), ((Number) b).doubleValue()) == 0;
        return a == b || a != null && a.equals(b);
    }
}
