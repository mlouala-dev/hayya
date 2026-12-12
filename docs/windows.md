# Windows screensaver

Hayya runs on 64-bit Windows 10 and 11. The settings dialog uses Windows Forms and requires .NET Framework 4.7.2 or newer. The scene and Control Panel preview also require the WebView2 Evergreen Runtime. The simulation runs offline from bundled assets. [WebView2 runtime](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)

## Build and validate

Run from the checkout root with PowerShell 7.2 or newer and Node.js 22 or newer.

```powershell
./scripts/build-windows.ps1 -SmokeTest
```

The script uses the C# compiler included with .NET Framework. It downloads the pinned WebView2 SDK from NuGet, verifies its checksum and caches it in `.local/windows`. Add `-SkipDownload` to require the cached SDK. The local output is `release/Hayya.scr`, with a SHA-256 checksum beside it. The screensaver is unsigned.

`-SmokeTest` starts the embedded scene under an isolated data root. To work on browser source without rebuilding the wrapper, use the Windows debug action. Ctrl+R reloads source edits and F12 opens the WebView2 developer tools.

```powershell
./hayya.ps1 -Action DebugWindows
```

## Register and configure

After building, use the launcher’s **Install Windows** action or right-click your local `Hayya.scr` and choose **Install**. Select **Hayya** in Windows **Screen Saver Settings**. Set the idle delay and use **Preview** to check it. Windows handles normal dismissal on input.

```powershell
./hayya.ps1 -Action InstallWindows
```

The native settings dialog stores preferences in `%LOCALAPPDATA%\Hayya\settings.json`. **Apply** refreshes a running preview. **OK** saves and closes. On first scene launch, the app imports any existing WebView2 preferences and previously active design. Settings applied in the native dialog during migration take precedence.

In **Designs**, use **Load .hymod…** to import a graphical mod. Archives are kept under `%LOCALAPPDATA%\Hayya\mods`. The current preview or next scene validates the mod before activation. [Graphical mod format](HYMOD-FORMAT.md)

The native entry points are `/s` for fullscreen, `/p HWND` for a parented system preview, and `/c` for the settings dialog. For timings and benchmark scope, see the [performance guide](PERFORMANCE.md).
