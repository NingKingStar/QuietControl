#requires -Version 5.1
# Build client packages without changing client settings.
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()][string]$OutputDirectory,
    [switch]$UseBundledRuntime
)
$ErrorActionPreference = 'Stop'
$meta = Join-Path $PSScriptRoot 'packaging'
$manifest = Get-Content -LiteralPath "$meta\plugin.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(-preview)?$') { throw 'Invalid package version' }
$bundle = Get-Content -LiteralPath "$meta\mcpb\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($bundle.version -ne $manifest.version) { throw 'MCPB and plugin versions differ.' }
if (!$OutputDirectory) {
    $OutputDirectory = Join-Path $PSScriptRoot ("bin\package-" + [guid]::NewGuid().ToString('N'))
}
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $out) { throw 'Choose a new package directory.' }
if ($UseBundledRuntime) {
    # The skill verifies its own SHA256 pin before launching. Read the same
    # pin and the idle handshake result without starting a desktop session.
    $scripts = Join-Path $PSScriptRoot 'skills\quiet-desktop\scripts'
    $runtime = & "$scripts\QuietDesktop.ps1" -Run {
        [pscustomobject]@{version=$hello.server.version; hash=$expectedHash}
    }
    if ($runtime.version -cne $manifest.version) { throw 'Bundled runtime and package versions differ.' }
    [IO.Directory]::CreateDirectory("$out\build") | Out-Null
    $image = "$out\build\QuietDesktop.exe"
    [IO.File]::Copy("$scripts\QuietDesktop.exe", $image)
    if ((Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash -cne $runtime.hash) {
        throw 'Bundled runtime changed during packaging.'
    }
} else {
    & "$PSScriptRoot\build.ps1" -OutputDirectory "$out\build"
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
# Positive lists only. Never package local mcp.json, user settings or test files.
function New-DesktopBundle([string]$Folder, [string]$Name, [string]$Extension,
                           [string]$Templates, [string[]]$Files, [string[]]$Shared) {
    $stage = Join-Path $out $Folder
    $archive = Join-Path $out "QuietControl-$Name-$($manifest.version)-win-x64.$Extension"
    foreach ($file in @('QuietDesktop.exe') + $Files + $Shared) {
        $source = if ($file -in $Files) { $Templates }
                  elseif ($file -in $Shared) { $PSScriptRoot }
                  else { "$out\build" }
        $dest = Join-Path $stage $file
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
        [IO.File]::Copy((Join-Path $source $file), $dest)
    }
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $archive)
    Write-Output "$Name folder: $stage"
    Write-Output "$Name archive: $archive"
}
$skill = 'skills\quiet-desktop\SKILL.md'
New-DesktopBundle 'quiet-control' 'Kettu' 'zip' $meta @('plugin.json','mcp.json','README.md','.kettu\listing.json') @($skill)
New-DesktopBundle 'portable' 'Portable' 'zip' "$meta\portable" @('Setup.cmd','Setup.ps1','README.md') @($skill,'Set-QuietDesktopRules.ps1')
New-DesktopBundle 'claude-desktop' 'ClaudeDesktop' 'mcpb' "$meta\mcpb" @('manifest.json') @()
