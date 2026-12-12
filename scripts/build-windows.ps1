#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\release'),
    [switch]$SkipDownload,
    [switch]$SmokeTest
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'native-web-assets.ps1')
$cache = Join-Path $repo '.local\windows'
$sdkVersion = '1.0.4314.35'
$sdkHash = '90778DEB1B77E36292828B4B5833C9255C27533F40E0DDD55891AE718944EDC4'
$archivePath = Join-Path $cache "webview2-$sdkVersion.zip"
$sdk = Join-Path $cache "webview2-$sdkVersion"
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'Windows .NET Framework C# compiler is missing. Install .NET Framework 4.7.2 or newer.' }
if (-not (Test-Path -LiteralPath (Join-Path $repo 'web\index.html'))) { throw 'web/index.html is missing.' }
New-Item -ItemType Directory -Path $cache, $OutputDirectory -Force | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'))) {
    if ($SkipDownload) { throw "WebView2 SDK is not cached: $sdk" }
    Invoke-WebRequest -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg" -OutFile $archivePath
    if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $sdkHash) { throw 'WebView2 SDK checksum mismatch.' }
    Expand-Archive -LiteralPath $archivePath -DestinationPath $sdk -Force
}
$webZip = Join-Path $cache 'web.zip'
Write-HayyaNativeWebArchive -WebRoot (Join-Path $repo 'web') -ArchivePath $webZip
$assetHash = (Get-FileHash -LiteralPath $webZip -Algorithm SHA256).Hash.ToLowerInvariant().Substring(0, 20)
$buildInfo = Join-Path $cache 'BuildInfo.cs'
$catalog = Join-Path $cache 'settings-catalog.json'
& node (Join-Path $PSScriptRoot 'windows-settings-catalog.mjs') $catalog
if ($LASTEXITCODE -ne 0) { throw 'Windows settings catalog generation failed.' }
[IO.File]::WriteAllText($buildInfo, "namespace Hayya { internal static class BuildInfo { internal const string AssetHash = `"$assetHash`"; } }")
$output = Join-Path ([IO.Path]::GetFullPath($OutputDirectory)) 'Hayya.scr'
$arguments = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/utf8output',
    "/out:$output", "/win32manifest:$(Join-Path $repo 'windows\Hayya.manifest')",
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/reference:System.IO.Compression.dll', '/reference:System.Web.Extensions.dll',
    "/reference:$(Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll')",
    "/reference:$(Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll')",
    "/resource:$webZip,Hayya.Web.zip",
    "/resource:$(Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.Core.dll'),Hayya.Core.dll",
    "/resource:$(Join-Path $sdk 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'),Hayya.WinForms.dll",
    "/resource:$(Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'),Hayya.Loader.dll",
    "/resource:$catalog,Hayya.Settings.json",
    (Join-Path $repo 'windows\Program.cs'), (Join-Path $repo 'windows\NativeSettings.cs'),
    (Join-Path $repo 'windows\SettingsStore.cs'), $buildInfo
)
$icon = @((Join-Path $repo 'web\assets\icon.ico'), (Join-Path $repo 'web\assets\hayya.ico')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($icon) { $arguments += "/win32icon:$icon" }
& $compiler @arguments
if ($LASTEXITCODE -ne 0) { throw "C# compilation failed with exit code $LASTEXITCODE." }
Copy-Item -LiteralPath (Join-Path $repo 'windows\Hayya.exe.config') -Destination "$output.config" -Force
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash
[IO.File]::WriteAllText("$output.sha256", "$hash  Hayya.scr`n")
Write-Host "Built $output ($((Get-Item -LiteralPath $output).Length) bytes; SHA256 $hash)"
if ($SmokeTest) {
    $report = Join-Path $cache 'smoke-test.json'
    if (Test-Path -LiteralPath $report) { Remove-Item -LiteralPath $report }
    $startInfo = [Diagnostics.ProcessStartInfo]::new($output, "--self-test `"$report`" --data-root `"$(Join-Path $cache 'smoke-runtime')`"")
    $startInfo.UseShellExecute = $false
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $process = [Diagnostics.Process]::Start($startInfo)
    if (-not $process.WaitForExit(35000)) { $process.Kill(); throw 'Windows WebView smoke test timed out.' }
    if (-not (Test-Path -LiteralPath $report)) { throw "Windows smoke test exited $($process.ExitCode) without a report." }
    $result = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
    Get-Content -LiteralPath $report
    if ($process.ExitCode -ne 0 -or -not $result.ok) { throw 'Windows WebView smoke test failed.' }
}
