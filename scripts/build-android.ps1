#requires -Version 7.2
[CmdletBinding()]
param(
    [ValidateSet('Debug','Release')][string]$Configuration = 'Release',
    [ValidateSet('Apk','Aab','Both')][string]$Artifact = 'Both',
    [string]$SigningPropertiesPath = $env:HAYYA_SIGNING_PROPERTIES,
    [string]$AndroidSdkRoot = $env:ANDROID_SDK_ROOT,
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$GradleUserHome = $env:GRADLE_USER_HOME,
    [ValidatePattern('^[A-Za-z0-9](?:[A-Za-z0-9._+-]*[A-Za-z0-9])?$')]
    [string]$VersionName = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../package.json') -Raw | ConvertFrom-Json).version,
    [ValidateRange(1,2147483647)][int]$VersionCode = 1,
    [switch]$Offline,
    [switch]$SkipLint
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'native-web-assets.ps1')
$androidRoot = Join-Path $repo 'android'
$releaseRoot = Join-Path $repo 'release'

if (-not $AndroidSdkRoot) {
    $AndroidSdkRoot = $env:ANDROID_HOME
    if (-not $AndroidSdkRoot) { $AndroidSdkRoot = Join-Path $env:USERPROFILE 'AppData/Local/Android/Sdk' }
}
if (-not (Test-Path -LiteralPath (Join-Path $AndroidSdkRoot 'platforms/android-36/android.jar'))) {
    throw 'Android SDK 36 is required. Set ANDROID_SDK_ROOT or pass -AndroidSdkRoot.'
}
if (-not $JavaHome) {
    $studioJava = Join-Path $env:ProgramFiles 'Android/Android Studio/jbr'
    if (Test-Path -LiteralPath (Join-Path $studioJava 'bin/java.exe')) { $JavaHome = $studioJava }
}
if (-not $JavaHome -or -not (Test-Path -LiteralPath (Join-Path $JavaHome 'bin/java.exe'))) {
    throw 'JDK 17 or 21 is required. Set JAVA_HOME or pass -JavaHome.'
}
if (-not $GradleUserHome) { $GradleUserHome = Join-Path $env:USERPROFILE '.gradle' }
if ($Configuration -eq 'Release' -and -not $SigningPropertiesPath -and -not $env:HAYYA_ANDROID_KEYSTORE_PATH) {
    $localSigningProperties = Join-Path $repo '.local/android-signing.properties'
    if (Test-Path -LiteralPath $localSigningProperties -PathType Leaf) {
        $SigningPropertiesPath = $localSigningProperties
    }
}
if ($Configuration -eq 'Release' -and -not $SigningPropertiesPath -and -not $env:HAYYA_ANDROID_KEYSTORE_PATH) {
    throw 'Release signing is missing. Pass -SigningPropertiesPath or configure HAYYA_ANDROID_KEYSTORE_* and HAYYA_ANDROID_KEY_PASSWORD.'
}
if ($SigningPropertiesPath) {
    $SigningPropertiesPath = (Resolve-Path -LiteralPath $SigningPropertiesPath).Path
}
$environment = @{
    JAVA_HOME = $JavaHome
    ANDROID_SDK_ROOT = $AndroidSdkRoot
    ANDROID_HOME = $AndroidSdkRoot
    GRADLE_USER_HOME = $GradleUserHome
    HAYYA_SIGNING_PROPERTIES = $SigningPropertiesPath
    HAYYA_ANDROID_VERSION_CODE = [string]$VersionCode
    HAYYA_ANDROID_VERSION_NAME = $VersionName
}
$previous = @{}
foreach ($entry in $environment.GetEnumerator()) {
    $previous[$entry.Key] = [Environment]::GetEnvironmentVariable($entry.Key, 'Process')
    [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
}
try {
    $tasks = [Collections.Generic.List[string]]::new()
    if ($Artifact -in @('Apk','Both')) { $tasks.Add(":app:assemble$Configuration") }
    if ($Artifact -in @('Aab','Both')) { $tasks.Add(":app:bundle$Configuration") }
    if (-not $SkipLint) { $tasks.Add(":app:lint$Configuration") }
    $gradleArguments = @('--no-daemon', '--console=plain', '--warning-mode=summary')
    if ($Offline) { $gradleArguments += '--offline' }
    Push-Location $androidRoot
    try {
        & (Join-Path $androidRoot 'gradlew.bat') @gradleArguments @tasks
        if ($LASTEXITCODE -ne 0) { throw "Android build failed (exit $LASTEXITCODE)." }
    } finally { Pop-Location }

    New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
    $variant = $Configuration.ToLowerInvariant()
    $suffix = if ($Configuration -eq 'Debug') { '-debug' } else { '' }
    $outputs = [Collections.Generic.List[string]]::new()
    if ($Artifact -in @('Apk','Both')) {
        $apk = Join-Path $androidRoot "app/build/outputs/apk/$variant/app-$variant.apk"
        $apksigner = Join-Path $AndroidSdkRoot 'build-tools/35.0.0/apksigner.bat'
        & $apksigner verify --verbose $apk
        if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed.' }
        $outputs.Add($apk)
    }
    if ($Artifact -in @('Aab','Both')) {
        $aab = Join-Path $androidRoot "app/build/outputs/bundle/$variant/app-$variant.aab"
        $verifyResult = & (Join-Path $JavaHome 'bin/jarsigner.exe') '-J-Duser.language=en' '-J-Duser.country=US' -verify $aab 2>&1
        if ($LASTEXITCODE -ne 0 -or (($verifyResult | Out-String) -notmatch 'jar verified')) {
            throw 'AAB JAR signature verification failed.'
        }
        Write-Host 'AAB JAR signature verified.'
        $outputs.Add($aab)
    }
    # Verify the shared source was embedded byte-for-byte in every delivered archive.
    $webRoot = Join-Path $repo 'web'
    $webAssets = @()
    foreach ($source in (Get-HayyaNativeWebFiles $webRoot)) {
        $relative = [IO.Path]::GetRelativePath($webRoot, $source.FullName).Replace('\', '/')
        $webAssets += @{ file = $relative; bytes = $source.Length; sha256 = (Get-FileHash -LiteralPath $source.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
    }
    foreach ($archivePath in $outputs) {
        $prefix = if ($archivePath.EndsWith('.aab')) { 'base/assets/web/' } else { 'assets/web/' }
        Assert-HayyaNativeWebArchive -ArchivePath $archivePath -WebRoot $webRoot -Prefix $prefix
    }
    Write-Host "Verified $($webAssets.Count) bundled web assets against current source in every artifact."
    $nativeChecks = @{ signed = $true; embeddedWebVerified = $true; graphicalModContentAbsent = $true }
    if ($Artifact -in @('Apk','Both')) {
        $aapt = Join-Path $AndroidSdkRoot 'build-tools/35.0.0/aapt.exe'
        $badging = (& $aapt dump badging $apk | Out-String)
        if ($LASTEXITCODE -ne 0 -or $badging -notmatch "package: name='com.hayya.app'") { throw 'APK package identity verification failed.' }
        if ($badging -match 'uses-permission.*android.permission.INTERNET') { throw 'Unexpected INTERNET permission in offline app.' }
        $tree = (& $aapt dump xmltree $apk AndroidManifest.xml | Out-String)
        if ($LASTEXITCODE -ne 0 -or $tree -notmatch 'com.hayya.app.HayyaDreamService|\.HayyaDreamService' -or
            $tree -notmatch 'android.permission.BIND_DREAM_SERVICE' -or $tree -notmatch 'android.service.dreams.DreamService') {
            throw 'APK DreamService registration verification failed.'
        }
        $nativeChecks.packageId = 'com.hayya.app'
        $nativeChecks.dreamServiceRegistered = $true
        $nativeChecks.internetPermissionAbsent = $true
        Write-Host 'Verified APK package identity, DreamService registration, and absence of INTERNET permission.'
    }
    # Publish only after every requested archive has passed verification.
    $publishedOutputs = [Collections.Generic.List[string]]::new()
    foreach ($archivePath in $outputs) {
        $destination = Join-Path $releaseRoot "Hayya-$VersionName$suffix$([IO.Path]::GetExtension($archivePath))"
        Copy-Item -LiteralPath $archivePath -Destination $destination -Force
        $publishedOutputs.Add($destination)
    }
    $outputs = $publishedOutputs
    $manifest = @{
        appId = 'com.hayya.app'
        configuration = $Configuration
        versionName = $VersionName
        versionCode = $VersionCode
        builtAtUtc = [DateTime]::UtcNow.ToString('o')
        artifacts = @($outputs | ForEach-Object {
            @{ file = [IO.Path]::GetFileName($_); bytes = (Get-Item -LiteralPath $_).Length; sha256 = (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant() }
        })
        verification = $nativeChecks
        webAssets = $webAssets
    }
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $releaseRoot "android$suffix-manifest.json") -Encoding utf8
    # Keep only this successful Android build, including both formats when requested.
    Get-ChildItem -LiteralPath $releaseRoot -File | Where-Object {
        $_.Name -match '^Hayya(?:-.*)?\.(apk|aab)$' -and $_.FullName -notin $outputs
    } | ForEach-Object { Remove-Item -LiteralPath $_.FullName }
    $previousManifest = Join-Path $releaseRoot $(if ($suffix) { 'android-manifest.json' } else { 'android-debug-manifest.json' })
    if (Test-Path -LiteralPath $previousManifest) { Remove-Item -LiteralPath $previousManifest }
    Get-ChildItem -LiteralPath $releaseRoot -File | Where-Object {
        $_.Extension -in @('.apk', '.aab', '.scr')
    } | Sort-Object Name | ForEach-Object {
        "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $($_.Name)"
    } | Set-Content -LiteralPath (Join-Path $releaseRoot 'SHA256SUMS.txt') -Encoding utf8
    Write-Host "Android artifacts: $($outputs -join ', ')"
} finally {
    foreach ($entry in $previous.GetEnumerator()) { [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process') }
}
