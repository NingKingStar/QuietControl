#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()][string]$OutputDirectory,
    [switch]$RefreshFromBuild
)
$ErrorActionPreference = 'Stop'
$manifest = Get-Content -LiteralPath "$PSScriptRoot\packaging\plugin.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(-preview)?$') { throw 'Invalid package version.' }
if (!$OutputDirectory) {
    $OutputDirectory = Join-Path $PSScriptRoot ('bin\skill-' + [guid]::NewGuid().ToString('N'))
}
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $out) { throw 'Choose a new package directory.' }
$source = Join-Path $PSScriptRoot 'skills\quiet-desktop'
$stage = Join-Path $out 'quiet-desktop'
$archive = Join-Path $out "QuietControl-Skill-$($manifest.version)-win-x64.zip"
$exe = 'scripts/QuietDesktop.exe'
$launcher = 'scripts/QuietDesktop.ps1'
$files = @('SKILL.md', 'references/usage.md', $exe, $launcher, 'Viewer.cmd')

if ($RefreshFromBuild) {
    & "$PSScriptRoot\build.ps1" -OutputDirectory "$out\build"
}
foreach ($file in $files) {
    $src = Join-Path $source $file
    if ($RefreshFromBuild -and $file -eq $exe) { $src = "$out\build\QuietDesktop.exe" }
    $dest = Join-Path $stage $file
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
    [IO.File]::Copy($src, $dest)
}

# Preserve the launcher's original BOM and line endings when replacing the pin.
$hash = (Get-FileHash -LiteralPath (Join-Path $stage $exe) -Algorithm SHA256).Hash
$path = Join-Path $stage $launcher
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$body = $utf8.GetString([IO.File]::ReadAllBytes($path))
$pins = [regex]::Matches($body, '(?m)^(?:\uFEFF)?\$expectedHash = ''([A-F0-9]{64})''\r?$')
if ($pins.Count -ne 1) { throw 'Expected a single SHA256 pin in QuietDesktop.ps1.' }
$pin = $pins[0].Groups[1]
if ($RefreshFromBuild) {
    [IO.File]::WriteAllText($path, $body.Remove($pin.Index, $pin.Length).Insert($pin.Index, $hash), $utf8)
} elseif ($hash -cne $pin.Value) {
    throw 'QuietDesktop.exe does not match the SHA256 pin in QuietDesktop.ps1.'
}

# Explicit entry names keep forward slashes on Windows PowerShell 5.1.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($archive, 'Create')
try {
    foreach ($file in $files) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $stage $file), "quiet-desktop/$file") | Out-Null
    }
} finally { $zip.Dispose() }
if ($RefreshFromBuild) {
    [IO.File]::Copy((Join-Path $stage $exe), (Join-Path $source $exe), $true)
    [IO.File]::Copy($path, (Join-Path $source $launcher), $true)
}
Write-Output "Skill folder: $stage"
Write-Output "QuietDesktop.exe SHA256: $hash"
Write-Output "Skill archive: $archive"
Write-Output "Archive SHA256: $((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash)"
