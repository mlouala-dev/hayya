# Android live wallpaper

Build and install Hayya using the [Android guide](android.md). In Hayya, open **Settings → Install wallpaper**, inspect the live preview, and apply it in Android's wallpaper picker. Where the operating system offers a choice, select the home screen.

Use **Wallpaper settings ↗** to edit the wallpaper's playback speed separately from the launcher and system screensaver. It defaults to 0.5×, or three scene seconds per wall-clock second. Speeds above 0.5× ask for confirmation. Shared appearance, scene, mod and faction changes synchronize when the wallpaper is active.

The scene sits behind the home screen. Android receives icon taps and launcher gestures. A hidden wallpaper pauses rendering and simulation. The wallpaper caps frame rate at 30 FPS with a device pixel ratio cap of 1. Battery Saver or moderate thermal pressure can reduce those caps to 15 FPS and 0.75. The playback setting controls scene time independently.

## Measure on a phone

Select a connected device with `adb devices`, replace `SERIAL` below, and run a separate sample for each manually selected scenario. Use the same device, launcher, power conditions and interval for comparisons. The reports go in `.tmp/`.

```powershell
node scripts/profile-wallpaper.mjs --serial=SERIAL --audit-only --label=device-audit
node scripts/profile-wallpaper.mjs --serial=SERIAL --label=baseline-home --duration=120 --interval=10
node scripts/profile-wallpaper.mjs --serial=SERIAL --label=hayya-visible --duration=120 --interval=10
node scripts/profile-wallpaper.mjs --serial=SERIAL --label=hayya-hidden --duration=120 --interval=10
```

The tool reads device state. Change wallpapers, open apps, and return to the home screen manually between runs. Keep raw device reports local because they can contain identifiers and environment details.
