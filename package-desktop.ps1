#requires -Version 5.1
# Build a relocatable Agent Plugins folder and ZIP without changing client settings.
[CmdletBinding()]
param([ValidateNotNullOrEmpty()][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$meta = Join-Path $PSScriptRoot 'packaging'
$manifest = Get-Content -LiteralPath "$meta\plugin.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(-preview)?$') { throw 'Invalid package version' }
if (!$OutputDirectory) {
    $OutputDirectory = Join-Path $PSScriptRoot ("bin\package-" + [guid]::NewGuid().ToString('N'))
}
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $out) { throw 'Choose a new package directory.' }
$plugin = Join-Path $out 'quiet-control'
$zip = Join-Path $out "QuietControl-Kettu-$($manifest.version)-win-x64.zip"

# Package only this build and known files. Local mcp.json contains user settings.
& "$PSScriptRoot\build.ps1" -OutputDirectory "$out\build"
foreach ($file in 'plugin.json','mcp.json','README.md','.kettu\listing.json',
                    'skills\quiet-desktop\SKILL.md','QuietDesktop.exe','Interop.UIA.dll') {
    $source = switch ($file) {
        'skills\quiet-desktop\SKILL.md' { $PSScriptRoot }
        'QuietDesktop.exe' { "$out\build" }
        'Interop.UIA.dll' { "$out\build" }
        default { $meta }
    }
    $dest = Join-Path $plugin $file
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
    [IO.File]::Copy((Join-Path $source $file), $dest)
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($plugin, $zip)
Write-Output "Plugin folder: $plugin"
Write-Output "Plugin archive: $zip"
