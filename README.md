# Hayya

Hayya is an offline life simulation for the browser, Windows screensavers, and Android screensavers and live wallpaper. Small creatures swim through procedurally generated worlds, find partners, raise new generations, and compete for space. Leave the scene running as a screensaver, or open Settings to tune how the world looks and behaves.

![Hayya’s built-in Canvas world with glowing cells swimming around islands](docs/previews/hayya-desktop.png)

## Run in a browser

Install Node.js 22 or newer, then run:

```sh
git clone https://github.com/mlouala-dev/hayya.git
cd hayya
npm start
```

Open [localhost:5173](http://localhost:5173). The app runs on the Canvas 2D renderer and has no runtime package installation step. After an initial visit on localhost or HTTPS, the browser can reopen the cached app offline. The native apps bundle the scene and run offline from first launch.

Open **Settings** to change the theme, pace, population, or terrain. Turn on **Faction mode** to watch teams compete and follow their populations. For keyboard controls and simulation diagnostics, start with `npm run dev` and open the debug URL it prints. Press **K** to pause, **J** or **L** to change the pace, **R** to start a new world, and **H** for the full shortcut list.

## Previews

The three animated scenes use Hayya’s built-in theme, with 64 starting cells and a base cell radius of 4 px.

| Dark · One island | Dark · Three islands |
| --- | --- |
| ![Glowing cells gather in loose clusters around one island](docs/previews/hayya-motion-1.gif) | ![Glowing cells follow the shoreline around three islands](docs/previews/hayya-motion-2.gif) |
| **Light** | **Coral Drift** |
| ![Violet cell trails in a light world with three islands](docs/previews/hayya-motion-3.gif) | ![Tropical fish swimming through the Coral Drift reef](docs/previews/coral-drift-desktop.png) |

[View mobile faction mode](docs/previews/hayya-mobile-factions.png).

## Build the native apps

### Windows screensaver

Use x64 Windows 10 or 11 with PowerShell 7.2+, Node.js 22+, .NET Framework 4.7.2+, and the WebView2 Evergreen Runtime. The build downloads and verifies the WebView2 SDK on first use.

```powershell
pwsh -NoProfile -File ./scripts/build-windows.ps1
```

Copy `release/Hayya.scr` to a permanent folder. Right-click it in File Explorer, select **Install**, then select **Hayya** in Windows Screen Saver Settings. Use **Settings** to open Hayya’s native configuration dialog. [Windows build and settings guide](docs/windows.md)

### Android screensaver and live wallpaper

Use PowerShell 7.2+, JDK 17 or 21, and Android SDK Platform 36 with Build Tools 35.0.0. The app runs on Android 7.0 (API 24) and later with an up-to-date Android System WebView.

```powershell
pwsh -NoProfile -File ./scripts/build-android.ps1 -Configuration Debug -Artifact Apk
```

Install the generated `release/Hayya-*-debug.apk` on your device. For the live wallpaper, open Hayya and choose **Settings → Install wallpaper**. To use it as a screensaver, select Hayya in the device’s system screensaver settings. For signed builds, use your own signing configuration and the steps in the Android guide. [Android build guide](docs/android.md) · [Live wallpaper guide](docs/ANDROID-WALLPAPER.md)

## Graphical mods

The sample designs are [From Field to Crown](mods/field-to-crown/), [Coral Drift](mods/coral-drift/), [Sugarwild](mods/sugarwild/), and [Emberkin Caldera](mods/emberkin-caldera/). Build a `.hymod` from its prepared assets, then import it in **Settings → Designs → Load .hymod…**. Select **Unload mod** to return to the previous design and settings.

```sh
node scripts/pack-mod.mjs mods/coral-drift --out=release/mods/coral-drift.hymod
npm run editor
```

The standalone editor opens at [localhost:5174](http://localhost:5174). Use it to edit a mod’s manifest, preview its artwork and settings, and export a `.hymod` package. [Editor guide](docs/MOD-EDITOR.md) · [Mod format reference](docs/HYMOD-FORMAT.md)

## Development checks

```sh
npm run check
```

Install Playwright locally for the browser and editor checks:

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node scripts/test-browser.mjs
npm run check:editor
```

| Path | Contents |
| --- | --- |
| [web/](web/) | Shared simulation, Canvas renderer, settings, and offline app |
| [windows/](windows/) | C# screensaver host and native settings dialog |
| [android/](android/) | Android app, screensaver service, and wallpaper service |
| [editor/](editor/) and [mods/](mods/) | Standalone graphical-mod editor and sample designs |
| [scripts/](scripts/) and [tests/](tests/) | Build tools, checks, and simulation tests |

## License

Hayya’s first-party code is available under the [MIT License](LICENSE). The logo, artwork, sample mod artwork, and preview media retain their existing terms. Vendored components retain their own licenses, including [fflate’s MIT notice](web/vendor/fflate-LICENSE.txt).
