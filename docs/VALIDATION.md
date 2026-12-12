# Validation

Run these commands from a checkout with Node.js 22 or newer.

```sh
npm run check
```

The checks cover the simulation, settings, terrain, playback, mod formats, renderer logic and editor code. For browser tests, install Playwright and Chromium, then run the browser suites.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node scripts/test-browser.mjs
npm run check:editor
```

For native builds, use the [Windows smoke test](windows.md#build-and-validate) or the [Android build and installation workflow](android.md#build-and-install). Check Windows Control Panel preview and native settings on Windows. Verify Android screensaver activation and wallpaper lifecycle on the intended device.

Run the simulation and render benchmarks separately from correctness tests. The [performance guide](PERFORMANCE.md) describes the scope of each run.
