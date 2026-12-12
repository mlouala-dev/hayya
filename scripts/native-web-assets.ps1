# Shared native asset policy. Graphical mod content is distributed separately
# and imported through the app's file picker; the loader modules stay bundled.
function Test-HayyaNativeWebPath {
    param([Parameter(Mandatory)][string]$RelativePath)
    $parts = $RelativePath.Replace('\', '/').Split('/')
    if ($parts -contains 'mods') { return $false }
    $name = $parts[-1]
    return -not ($name.EndsWith('.hymod', [StringComparison]::OrdinalIgnoreCase) -or
        $name.EndsWith('.map', [StringComparison]::OrdinalIgnoreCase) -or $name -ieq '.DS_Store')
}

function Get-HayyaNativeWebFiles {
    param([Parameter(Mandatory)][string]$WebRoot)
    foreach ($file in Get-ChildItem -LiteralPath $WebRoot -File -Recurse | Sort-Object FullName) {
        $relative = [IO.Path]::GetRelativePath($WebRoot, $file.FullName).Replace('\', '/')
        if (Test-HayyaNativeWebPath $relative) { $file }
    }
}

function Assert-HayyaNativeWebArchive {
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [Parameter(Mandatory)][string]$WebRoot,
        [string]$Prefix = ''
    )
    Add-Type -AssemblyName System.IO.Compression
    $expected = @{}
    foreach ($file in Get-HayyaNativeWebFiles $WebRoot) {
        $relative = [IO.Path]::GetRelativePath($WebRoot, $file.FullName).Replace('\', '/')
        $expected[$relative] = $file
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($entry in $archive.Entries) {
            $path = $entry.FullName.Replace('\', '/')
            if ($path.EndsWith('.hymod', [StringComparison]::OrdinalIgnoreCase)) {
                throw "Graphical mod archive must not be bundled: $path"
            }
            if (-not $path.StartsWith($Prefix, [StringComparison]::Ordinal) -or $path.EndsWith('/')) { continue }
            $relative = $path.Substring($Prefix.Length)
            if (-not (Test-HayyaNativeWebPath $relative)) { throw "Excluded native web content was bundled: $path" }
            if (-not $expected.ContainsKey($relative) -or -not $seen.Add($relative)) { throw "Unexpected or duplicate bundled web asset: $path" }
            $stream = $entry.Open()
            $hasher = [Security.Cryptography.SHA256]::Create()
            try { $embeddedHash = [Convert]::ToHexString($hasher.ComputeHash($stream)) }
            finally { $stream.Dispose(); $hasher.Dispose() }
            if ($embeddedHash -ne (Get-FileHash -LiteralPath $expected[$relative].FullName -Algorithm SHA256).Hash) {
                throw "Bundled web asset differs from source: $relative"
            }
        }
        foreach ($relative in $expected.Keys) {
            if (-not $seen.Contains($relative)) { throw "Missing bundled web asset: $relative" }
        }
    } finally { $archive.Dispose() }
}

function Write-HayyaNativeWebArchive {
    param(
        [Parameter(Mandatory)][string]$WebRoot,
        [Parameter(Mandatory)][string]$ArchivePath
    )
    Add-Type -AssemblyName System.IO.Compression
    # Create truncates a previous staging ZIP so stale files cannot survive.
    $fileStream = [IO.File]::Create($ArchivePath)
    try {
        $zip = [IO.Compression.ZipArchive]::new($fileStream, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($file in Get-HayyaNativeWebFiles $WebRoot) {
                $relative = [IO.Path]::GetRelativePath($WebRoot, $file.FullName).Replace('\', '/')
                $entry = $zip.CreateEntry($relative, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
                $inputStream = [IO.File]::OpenRead($file.FullName)
                $outputStream = $entry.Open()
                try { $inputStream.CopyTo($outputStream) }
                finally { $inputStream.Dispose(); $outputStream.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $fileStream.Dispose() }
    Assert-HayyaNativeWebArchive -ArchivePath $ArchivePath -WebRoot $WebRoot
}
