#requires -Version 7.2
<#
.SYNOPSIS
Measure the actual Windows WebView2 viewport using isolated benchmark settings.
.EXAMPLE
./scripts/benchmark-windows.ps1 -Suite Quick -Fullscreen
.EXAMPLE
./scripts/benchmark-windows.ps1 -Suite Soak -Count 300 -DurationSeconds 1800 -Fullscreen
#>
[CmdletBinding()]
param(
    [ValidateSet('Quick','Full','Soak')][string]$Suite='Quick',
    [ValidateRange(0,86400)][int]$DurationSeconds=0,
    [ValidateRange(1,400)][int]$Count=300,
    [ValidateRange(0,300)][int]$WarmupSeconds=5,
    [ValidateRange(0,300)][int]$CaseSetupAllowanceSeconds=0,
    [ValidateRange(320,16384)][int]$Width=1920,
    [ValidateRange(240,16384)][int]$Height=1080,
    [switch]$Fullscreen,
    [string]$WebRoot,
    [string]$ReportPath,
    [string]$SpecPath,
    [switch]$SkipBuild
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
if(-not $WebRoot){$WebRoot=Join-Path $repo 'web'}
$WebRoot=(Resolve-Path -LiteralPath $WebRoot).Path
if(-not $ReportPath){$ReportPath=Join-Path $repo ('.tmp/benchmarks/windows-'+$Suite.ToLowerInvariant()+'-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.json')}
$ReportPath=[IO.Path]::GetFullPath($ReportPath)
New-Item -ItemType Directory -Path (Split-Path -Parent $ReportPath) -Force | Out-Null
if($DurationSeconds -eq 0){$DurationSeconds=if($Suite -eq 'Soak'){1800}else{10}}
$base=@{seed=20261025;qualityMode='auto';physics=$true;speed=1}
$scenarios=@(
    @{name='30 cells';count=30},@{name='150 cells';count=150},@{name='300 cells';count=300},@{name='300 cells + mindmap';count=300;mindmap=$true}
)
if($Suite -eq 'Full'){
    $scenarios+=@(
        @{name='150 cells + mindmap';count=150;mindmap=$true},
        @{name='300 cells, 180-point histories';count=300;tailPoints=180},
        @{name='300 cells, maximum 360-point histories';count=300;tailPoints=360},
        @{name='150 crowded cells';count=150;scenario='crowded'},
        @{name='300 crowded cells';count=300;scenario='crowded'},
        @{name='300 cells with births and combat';count=300;scenario='churn'},
        @{name='300 cells at 5x';count=300;speed=5},
        @{name='300 cells at 20x';count=300;speed=20},
        @{name='30 render only';count=30;physics=$false},
        @{name='30 render only, no glow';count=30;physics=$false;settings=@{glowRadius=0;glowIntensity=0}},
        @{name='30 render only, heads only';count=30;physics=$false;tailPoints=0}
    )
}
if($Suite -eq 'Soak'){
    $period=$DurationSeconds*1000.0/3
    $scenarios=@(
        @{name="$Count cells, ordinary soak";count=$Count;sampleMs=$period},
        @{name="$Count cells, long tails and mindmap soak";count=$Count;tailPoints=180;mindmap=$true;sampleMs=$period},
        @{name="$Count cells, births and combat soak";count=$Count;scenario='churn';sampleMs=$period}
    )
}
$scenarios=@($scenarios|ForEach-Object {$merged=@{};foreach($item in $base.GetEnumerator()){$merged[$item.Key]=$item.Value};foreach($item in $_.GetEnumerator()){$merged[$item.Key]=$item.Value};$merged})
if($SpecPath){
    $spec=Get-Content -LiteralPath $SpecPath -Raw|ConvertFrom-Json -AsHashtable
}else{$spec=@{scenarios=$scenarios;warmupMs=$WarmupSeconds*1000;sampleMs=$DurationSeconds*1000}}
$plannedMilliseconds=0
foreach($scenario in $spec.scenarios){
    $plannedMilliseconds+=$(if($scenario.ContainsKey('warmupMs')){$scenario.warmupMs}else{$spec.warmupMs})
    $plannedMilliseconds+=$(if($scenario.ContainsKey('sampleMs')){$scenario.sampleMs}else{$spec.sampleMs})
    $plannedMilliseconds+=$CaseSetupAllowanceSeconds*1000
}
$timeoutMilliseconds=[int][Math]::Min([int]::MaxValue-15000,$plannedMilliseconds+90000)
$spec.timeoutMs=$timeoutMilliseconds
function Get-SourceHashes {
    @((Get-ChildItem -LiteralPath $WebRoot -File -Recurse|Sort-Object FullName)|ForEach-Object {@{file=[IO.Path]::GetRelativePath($WebRoot,$_.FullName).Replace('\','/');sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}})
}
$sourceStart=Get-SourceHashes
$spec.source=@{webRoot=$WebRoot;capturedAtUtc=[DateTime]::UtcNow.ToString('o');files=$sourceStart}
$generatedSpec=$ReportPath+'.spec.json'
[IO.File]::WriteAllText($generatedSpec,($spec|ConvertTo-Json -Depth 12))
$build=Join-Path $repo '.local/benchmark-build'
$executable=Join-Path $build 'Hayya.scr'
if(-not $SkipBuild -or -not(Test-Path -LiteralPath $executable)){
    & (Join-Path $PSScriptRoot 'build-windows.ps1') -OutputDirectory $build -SkipDownload
}
foreach($path in @($ReportPath,$ReportPath+'.progress.json',$ReportPath+'.status.txt')){if(Test-Path -LiteralPath $path){Remove-Item -LiteralPath $path}}
$start=[Diagnostics.ProcessStartInfo]::new($executable)
$start.UseShellExecute=$false
$start.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
$runtimeRoot=$ReportPath+'.runtime-'+[Guid]::NewGuid().ToString('N')
$start.Arguments='--benchmark "'+$generatedSpec+'" --report "'+$ReportPath+'" --web-root "'+$WebRoot+'" --data-root "'+$runtimeRoot+'" --width '+$Width+' --height '+$Height
if($Fullscreen){$start.Arguments+=' --benchmark-fullscreen'}
Write-Host "Native WebView2 benchmark: $Suite. This uses isolated settings and does not register the screensaver."
Write-Host "Report: $ReportPath"
$process=[Diagnostics.Process]::Start($start)
[IO.File]::WriteAllText($ReportPath+'.process.json',(@{nativeProcessId=$process.Id;harnessProcessId=$PID;startedAtUtc=[DateTime]::UtcNow.ToString('o');executable=$executable;runtimeRoot=$runtimeRoot}|ConvertTo-Json))
Write-Host "Native process $($process.Id). Escape cancels the benchmark."
try {
$watch=[Diagnostics.Stopwatch]::StartNew()
$lastProgress=''
while(-not $process.WaitForExit(10000)){
    if($watch.ElapsedMilliseconds -gt $timeoutMilliseconds+15000){$process.Kill($true);throw "Native benchmark exceeded its deadline. Inspect $ReportPath.status.txt and .progress.json."}
    $progressPath=$ReportPath+'.progress.json'
    if(Test-Path -LiteralPath $progressPath){
        try{
            $text=Get-Content -LiteralPath $progressPath -Raw
            if($text -ne $lastProgress){
                $lastProgress=$text;$progress=$text|ConvertFrom-Json
                if($progress.phase -eq 'sample' -and $progress.elapsedMs -gt 0){
                    $fps=$progress.simulationMs.count*1000/$progress.elapsedMs
                    $heap=if($null -eq $progress.heapBytes){'n/a'}else{[Math]::Round($progress.heapBytes/1MB,1).ToString()+' MiB'}
                    Write-Host ('  {0}: {1:N0}s; {2:N1} FPS; p95 {3:N2}ms; {4} cells; {5}; {6}' -f $progress.scenario,($progress.elapsedMs/1000),$fps,$progress.frameIntervalMs.p95,$progress.cells,$progress.quality.profile,$heap)
                }else{Write-Host ('  '+$progress.phase+' '+$progress.scenario+' '+[Math]::Round($progress.elapsedMs/1000)+' s')}
            }
        }catch{}
    }
}
if(-not(Test-Path -LiteralPath $ReportPath)){throw "Native benchmark exited $($process.ExitCode) without a report. Inspect $ReportPath.status.txt."}
$result=Get-Content -LiteralPath $ReportPath -Raw|ConvertFrom-Json
if(-not $result.ok){Get-Content -LiteralPath $ReportPath;throw 'Native benchmark failed.'}
$sourceFinish=Get-SourceHashes
$sourceDifference=Compare-Object @($sourceStart|ForEach-Object {$_.file+' '+$_.sha256}) @($sourceFinish|ForEach-Object {$_.file+' '+$_.sha256})
$result|Add-Member -NotePropertyName sourceFinished -NotePropertyValue @{capturedAtUtc=[DateTime]::UtcNow.ToString('o');files=$sourceFinish} -Force
$result|Add-Member -NotePropertyName sourceUnchanged -NotePropertyValue ($null -eq $sourceDifference) -Force
[IO.File]::WriteAllText($ReportPath,($result|ConvertTo-Json -Depth 40))
foreach($row in $result.results){Write-Host ('  {0}: {1:N1} FPS; p95 {2:N2} ms; achieved {3:N2}x; {4} cells' -f $row.options.name,$row.fps,$row.frameIntervalMs.p95,$row.achievedSpeed,$row.finalCells)}
if($process.ExitCode -ne 0){throw "Native benchmark exited $($process.ExitCode)."}
Write-Host "Native benchmark complete: $ReportPath"
} finally {
    try { if(-not $process.HasExited){$process.Kill($true)} } catch {}
}
