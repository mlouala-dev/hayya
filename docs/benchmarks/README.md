# Hayya benchmarks

## Simulation

Run a fixed-seed simulation benchmark from the repository root. This measures the CPU cost of advancing the scene.

```sh
node scripts/benchmark.mjs --runtime simulation --suite full --duration 3 --warmup 1 --width 1920 --height 1080 --web-root web --report .tmp/benchmarks/simulation-full.json
```

Use `--suite quick` for a shorter set of scenarios.

## Windows screensaver

Complete a local build before benchmarking so the WebView2 build dependencies are cached. [Windows build guide](../windows.md)

```powershell
pwsh -NoProfile -File ./hayya.ps1 -Action Benchmark -BenchmarkSuite Quick
pwsh -NoProfile -File ./hayya.ps1 -Action Benchmark -BenchmarkSuite Full
pwsh -NoProfile -File ./hayya.ps1 -Action Benchmark -BenchmarkSuite Soak -BenchmarkDurationSeconds 1800
```

The Windows run opens the screensaver fullscreen with an isolated WebView2 profile. Press Escape to cancel. Reports and temporary profiles go under `.tmp/benchmarks/`.

## Reading reports

Compare the same scenario, population, viewport, display scale, quality and playback rate. Canvas submission time measures JavaScript drawing work. Frame cadence measures the time between animation callbacks. The simulation rate in scene seconds per wall-clock second shows how closely the run kept pace with the requested clock.

Benchmark reports can include local paths and hardware details. Review them before sharing.
