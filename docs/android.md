# Android

Hayya runs on Android 7 (API 24) and later with an up-to-date Android System WebView. The launcher, system screensaver and live wallpaper share an offline Canvas simulation. The app ID is `com.hayya.app`.

## Build and install

Use PowerShell 7.2 or newer on Windows with JDK 17 or 21, Android SDK platform 36, and Android SDK build tools 35.0.0. The Gradle wrapper installs the pinned build dependencies on the first run. Set `JAVA_HOME` and `ANDROID_SDK_ROOT` if the tooling is outside the standard Windows locations.

```powershell
./scripts/build-android.ps1 -Configuration Debug -Artifact Apk
./scripts/install-android.ps1 -OpenScreensaverSettings
```

The debug build uses Android's local debug key. Enable USB debugging, connect the phone and authorize it before running the install script. Use `-ApkPath` and `-DeviceSerial` to choose a specific APK and device. An AAB is for store distribution. Use an APK for direct installation.

The build writes APKs, AABs, build metadata and checksums to the local `release/` directory. The default version comes from `package.json`. Set `-VersionName` and increase `-VersionCode` for a new store build. `-Offline` uses cached Gradle dependencies.

## Release signing

For a release build, use your own Android signing material. The [properties template](../android/signing.properties.example) lists the required values. Save the filled-in copy and keystore outside the checkout, then pass the properties file with `-SigningPropertiesPath` or `HAYYA_SIGNING_PROPERTIES`. An existing `.local/android-signing.properties` is also supported. You can instead set `HAYYA_ANDROID_KEYSTORE_PATH`, `HAYYA_ANDROID_KEYSTORE_ALIAS`, `HAYYA_ANDROID_KEYSTORE_PASSWORD`, and `HAYYA_ANDROID_KEY_PASSWORD`.

```powershell
./scripts/build-android.ps1 -Configuration Release -Artifact Both -SigningPropertiesPath $env:HAYYA_SIGNING_PROPERTIES
```

The build checks APK signatures and the bundled web assets. The release key must be available to sign future updates for the same app.

## Screensaver and wallpaper

Open **Android screensaver settings** in the launcher and choose **Hayya**. Android controls when to start a screensaver. Available conditions include charging or docking and vary by device. The launcher also opens the world directly for a manual preview. [Android DreamService](https://developer.android.com/reference/android/service/dreams/DreamService)

Choose **Settings → Install wallpaper** in Hayya to open Android's live wallpaper picker. See the [wallpaper guide](ANDROID-WALLPAPER.md) for settings and profiling.

The app serves its bundled files through a local HTTPS origin and blocks remote requests. It has no Internet permission. Use **Settings → Designs → Load .hymod…** to import a local design. Builds bundle the core simulation without the sample mod archives. [Graphical mod format](HYMOD-FORMAT.md)
