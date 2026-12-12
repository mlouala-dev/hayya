# Performance

Hayya separates scene time from display frame rate. **Performance quality** adjusts the visual detail and resolution. **Playback speed** changes the amount of simulated time requested per wall-clock second. F in debug mode shows the requested and actual speed as well as physics, frame and scene counters.

## Run a benchmark

```sh
npm run benchmark -- --runtime=simulation
npm run benchmark:physics
npm run benchmark:contacts
npm run benchmark:shoreline
```

The general runner supports `--runtime=simulation` and `--runtime=chromium`. Chromium runs require Playwright and its Chromium build. Use a constant seed, population, quality level and playback speed when comparing results.

On Windows, `./hayya.ps1 -Action Benchmark` runs the fullscreen screensaver benchmark. On Android, open **Performance check** in Hayya's settings to run the scene and save a report, or see the [live wallpaper guide](ANDROID-WALLPAPER.md) for physical-device profiling.

Keep native benchmark applications visible and uninterrupted. Simulation-only runs measure physics and browser profiles measure browser behavior. Record physical-device performance on the device and mode you want to characterize. [Benchmark guide](benchmarks/README.md)
