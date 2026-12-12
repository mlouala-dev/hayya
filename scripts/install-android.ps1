#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$ApkPath,
    [string]$DeviceSerial,
    [string]$AndroidSdkRoot = $env:ANDROID_SDK_ROOT,
    [switch]$OpenScreensaverSettings,
    [switch]$NoLaunch
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not $ApkPath) {
    $latestApk = Get-ChildItem -LiteralPath (Join-Path $repo 'release') -Filter 'Hayya*.apk' -File |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if (-not $latestApk) { throw 'No Hayya APK in release/. Run scripts/build-android.ps1 -Artifact Apk first, or pass -ApkPath.' }
    $ApkPath = $latestApk.FullName
}
$ApkPath = (Resolve-Path -LiteralPath $ApkPath).Path
if (-not $AndroidSdkRoot) { $AndroidSdkRoot = Join-Path $env:USERPROFILE 'AppData/Local/Android/Sdk' }
$adb = Join-Path $AndroidSdkRoot 'platform-tools/adb.exe'
if (-not (Test-Path -LiteralPath $adb)) { throw 'ADB is missing; pass -AndroidSdkRoot.' }
$devicesOutput = & $adb devices
if ($LASTEXITCODE -ne 0) { throw 'Cannot contact ADB. Check USB debugging and the ADB server.' }
$devices = @($devicesOutput | Where-Object { $_ -match '^\S+\s+device$' } | ForEach-Object { ($_ -split '\s+')[0] })
if ($DeviceSerial) {
    if ($DeviceSerial -notin $devices) { throw 'The requested device is unavailable or has not authorized USB debugging.' }
} elseif ($devices.Count -eq 1) { $DeviceSerial = $devices[0] }
elseif ($devices.Count -eq 0) { throw 'No authorized Android device. Connect a phone, enable USB debugging, and accept its authorization prompt.' }
else { throw 'Several devices are connected. Pass -DeviceSerial to select one.' }
$target = @('-s', $DeviceSerial)
& $adb @target install -r $ApkPath
if ($LASTEXITCODE -ne 0) { throw 'APK installation failed.' }
if ($OpenScreensaverSettings) {
    & $adb @target shell am start -a android.settings.DREAM_SETTINGS
} elseif (-not $NoLaunch) {
    & $adb @target shell am start -n com.hayya.app/.MainActivity
}
if ($LASTEXITCODE -ne 0) { throw 'Installed successfully, but Android could not open the requested screen.' }
Write-Host "Hayya installed on $DeviceSerial. Choose Hayya in Android's Screensaver settings to enable automatic activation."
