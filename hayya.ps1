#requires -Version 7.2
<#
.SYNOPSIS
Hayya control center: preview, build, test, install, and rebuild visual resources.
.EXAMPLE
pwsh -File .\hayya.ps1 -Action Dev -Debug
.EXAMPLE
pwsh -File .\hayya.ps1 -Action Build
.EXAMPLE
pwsh -File .\hayya.ps1 -Action ModEditor
.EXAMPLE
pwsh -File .\hayya.ps1 -Action ModEditor -ModsFolder ./mods -Port 5175
#>
[CmdletBinding()]
param(
    [ValidateSet('Menu','Dev','ModEditor','Test','Benchmark','Branding','Mods','Build','Windows','Android','InstallAndroid','InstallWindows','DebugWindows','Doctor')][string]$Action='Menu',
    [ValidateRange(1024,65535)][int]$Port=5173,
    [switch]$Lan,
    [switch]$NoMenu,
    [string]$ModsFolder,
    [switch]$NoBrowser,
    [string]$Serial,
    [ValidateSet('Quick','Full','Soak')][string]$BenchmarkSuite='Quick',
    [ValidateRange(0,86400)][int]$BenchmarkDurationSeconds=0,
    [ValidateRange(1,400)][int]$BenchmarkCount=300
)
# CmdletBinding supplies the requested -Debug flag as a common parameter.
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
$modEditorPort=if($PSBoundParameters.ContainsKey('Port')){$Port}else{5174}
$isDebug=$PSBoundParameters.ContainsKey('Debug') -and $PSBoundParameters['Debug']
Set-Location -LiteralPath $root
function Invoke-Checked {
    param([string]$Command,[string[]]$Arguments)
    & $Command @Arguments
    if($LASTEXITCODE -ne 0){throw "$Command failed with exit code $LASTEXITCODE"}
}
function Invoke-HayyaAction {
    param([string]$Name)
    switch($Name){
        Dev {$devArgs=@('scripts/dev-server.mjs',"--port=$Port");if($isDebug){$devArgs+='--debug'};if($Lan){$devArgs+='--lan'};Invoke-Checked node $devArgs}
        ModEditor {
            $editorFolder=if($ModsFolder){[IO.Path]::GetFullPath($ModsFolder)}else{Join-Path $root 'mods'}
            $editorArgs=@('scripts/mod-editor-server.mjs',"--port=$modEditorPort","--mods=$editorFolder")
            if(-not $NoBrowser){$editorArgs+='--open'}
            Invoke-Checked node $editorArgs
        }
        Test {Invoke-Checked node @('--check','web/app.js');Invoke-Checked npm.cmd @('test')}
        Benchmark {
            $benchmarkParameters=@{Suite=$BenchmarkSuite;Count=$BenchmarkCount;Fullscreen=$true}
            if($BenchmarkDurationSeconds -gt 0){$benchmarkParameters.DurationSeconds=$BenchmarkDurationSeconds}
            & "$root/scripts/benchmark-windows.ps1" @benchmarkParameters
        }
        Branding {Invoke-Checked python @('scripts/generate-branding.py')}
        Mods {Invoke-Checked node @('scripts/build-example-mod.mjs');Invoke-Checked node @('scripts/build-reef-mod.mjs')}
        Windows {Invoke-HayyaAction Branding; & "$root/scripts/build-windows.ps1"}
        Android {Invoke-HayyaAction Branding; & "$root/scripts/build-android.ps1"}
        Build {Invoke-HayyaAction Test;Invoke-HayyaAction Branding;& "$root/scripts/build-windows.ps1";& "$root/scripts/build-android.ps1"}
        InstallAndroid {if($Serial){& "$root/scripts/install-android.ps1" -DeviceSerial $Serial}else{& "$root/scripts/install-android.ps1"}}
        InstallWindows {
            $saver=Join-Path $root 'release/Hayya.scr'
            if(!(Test-Path -LiteralPath $saver)){Invoke-HayyaAction Windows}
            # Standard Windows install verb opens the Screen Saver control panel.
            Start-Process -FilePath rundll32.exe -ArgumentList @('desk.cpl,InstallScreenSaver',('"'+$saver+'"'))
        }
        DebugWindows {
            $saver=Join-Path $root 'release/Hayya.scr'
            if(!(Test-Path -LiteralPath $saver)){Invoke-HayyaAction Windows}
            $startInfo=[Diagnostics.ProcessStartInfo]::new($saver)
            $startInfo.UseShellExecute=$false
            $startInfo.Arguments='-debug --web-root "'+(Join-Path $root 'web')+'"'
            [Diagnostics.Process]::Start($startInfo)|Out-Null
        }
        Doctor {
            foreach($tool in @('node','npm.cmd','python','java','adb','pwsh')){ $found=Get-Command $tool -ErrorAction SilentlyContinue;Write-Host ($tool+': '+$(if($found){$found.Source}else{'not on PATH'})) }
            Write-Host 'Windows build uses the built-in .NET Framework compiler and WebView2 Evergreen.'
            Write-Host 'Android build finds Android Studio JBR + SDK and existing sibling signing references.'
            Write-Host 'Run -Action Android / Windows for complete platform preflight.'
        }
    }
}
$actions=@(
    @{Name='Dev';Label='Live browser preview'},
    @{Name='ModEditor';Label='Edit graphical mods (standalone editor)'},
    @{Name='DebugWindows';Label='Windows debug preview (live web assets)'},
    @{Name='Test';Label='Run simulation checks'},
    @{Name='Benchmark';Label='Benchmark fullscreen viewport performance'},
    @{Name='Branding';Label='Rebuild branding from source SVG'},
    @{Name='Mods';Label='Rebuild standalone graphical mod archives'},
    @{Name='Build';Label='Build Windows .scr + signed Android APK/AAB'},
    @{Name='Windows';Label='Build Windows screensaver'},
    @{Name='Android';Label='Build signed Android APK/AAB'},
    @{Name='InstallAndroid';Label='Install APK on connected Android'},
    @{Name='InstallWindows';Label='Register Windows screensaver'},
    @{Name='Doctor';Label='Check development tools'}
)
if($NoMenu){$actions;return}
if($Action -ne 'Menu'){Invoke-HayyaAction $Action;return}
$statePath=Join-Path $root '.tmp/menu.json'
if(Test-Path -LiteralPath $statePath){try{$state=Get-Content -Raw -LiteralPath $statePath|ConvertFrom-Json;$Port=$state.port;$isDebug=$state.debug;$Lan=$state.lan}catch{}}
function Select-HayyaMenu {
    $selected=0
    $labels=@($actions|ForEach-Object {$_.Label})+@('Edit preview port','Toggle observer debug','Toggle LAN access','Quit')
    $values=@(1..$actions.Count|ForEach-Object {[string]$_})+@('p','d','l','q')
    while($true){
        if(-not [Console]::IsInputRedirected){Clear-Host}
        Write-Host "`n  H A Y Y A  /  a quiet, evolving world" -ForegroundColor Magenta
        Write-Host "  Port $Port · Debug $isDebug · LAN $Lan`n"
        for($i=0;$i -lt $labels.Count;$i++){
            $line='  '+$(if($selected -eq $i){'›'}else{' '})+' '+$values[$i].PadLeft(2)+'  '+$labels[$i]
            if($selected -eq $i){Write-Host $line -ForegroundColor Magenta}else{Write-Host $line}
        }
        Write-Host "`n  ↑/↓ move · Enter select · P/D/L options · Escape quit"
        if([Console]::IsInputRedirected){return (Read-Host '  Choose')}
        $key=[Console]::ReadKey($true)
        switch($key.Key){
            UpArrow {$selected=($selected-1+$labels.Count)%$labels.Count}
            DownArrow {$selected=($selected+1)%$labels.Count}
            Enter {return $values[$selected]}
            Escape {return 'q'}
            default {if([string]$key.KeyChar -match '^[pdlq]$'){return ([string]$key.KeyChar).ToLowerInvariant()}}
        }
    }
}
while($true){
    $choice=Select-HayyaMenu
    if($choice -eq 'q'){break}
    if($choice -eq 'd'){$isDebug=!$isDebug}elseif($choice -eq 'l'){$Lan=!$Lan}elseif($choice -eq 'p'){$value=Read-Host '  Port (1024–65535)';$candidate=0;if([int]::TryParse($value,[ref]$candidate) -and $candidate -ge 1024 -and $candidate -le 65535){$Port=$candidate}}else{
        $index=0;if([int]::TryParse($choice,[ref]$index) -and $index -ge 1 -and $index -le $actions.Count){try{Invoke-HayyaAction $actions[$index-1].Name}catch{Write-Host $_.Exception.Message -ForegroundColor Red};if(-not [Console]::IsInputRedirected){Read-Host '  Press Enter to return'|Out-Null}}
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $statePath) -Force|Out-Null
    @{port=$Port;debug=[bool]$isDebug;lan=[bool]$Lan}|ConvertTo-Json|Set-Content -LiteralPath $statePath
}
