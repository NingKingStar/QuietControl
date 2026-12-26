#requires -Version 5.1
# Install the one bundled skill for this agent. Never edit project policy or MCP settings.
[CmdletBinding()]
param([ValidateSet('Auto','Agents','Codex','Claude','OpenCode')][string]$Client = 'Auto')
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitOperatingSystem) {
    throw 'QuietControl needs a local Windows x64 user session.'
}
if ($Client -eq 'Auto') {
    $Client = if ($env:CLAUDECODE -eq '1') { 'Claude' }
              elseif ($env:CODEX_THREAD_ID -or $env:CODEX_SESSION_ID) { 'Codex' }
              elseif ($env:OPENCODE -eq '1') { 'OpenCode' }
              elseif ($env:CLAUDE_CONFIG_DIR -and !$env:CODEX_HOME) { 'Claude' }
              elseif ($env:CODEX_HOME -and !$env:CLAUDE_CONFIG_DIR) { 'Codex' }
              else { 'Agents' }
}
$profileRoot = $env:USERPROFILE
if (!$profileRoot) { throw 'No local user profile.' }
$base = switch ($Client) {
    'Claude'   { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $profileRoot '.claude' } }
    'Codex'    { if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $profileRoot '.codex' } }
    'OpenCode' { if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode' } else { Join-Path $profileRoot '.config\opencode' } }
    'Agents'   { Join-Path $profileRoot '.agents' }
}
if ($base -notmatch '^[a-z]:[\\/]') { throw 'Expected an absolute local client directory.' }
$parent = [IO.Path]::GetFullPath([IO.Path]::Combine($base, 'skills'))
$name = 'quiet-desktop'
$dest = [IO.Path]::Combine($parent, $name)
$source = Join-Path $PSScriptRoot 'skills\quiet-desktop'
$files = @('SKILL.md','references\usage.md','scripts\QuietDesktop.ps1','scripts\QuietDesktop.exe')
$shared = Join-Path $profileRoot '.agents\skills\quiet-desktop'
if ($Client -eq 'Codex' -and !(Test-Path -LiteralPath $dest) -and (Test-Path -LiteralPath $shared)) {
    # Codex can also discover the shared user skill. Do not add it twice.
    $dest = $shared
}
foreach ($file in $files) {
    if (![IO.File]::Exists((Join-Path $source $file))) { throw "Incomplete skill. Missing $file" }
}
# The source launcher checks its pinned binary and verifies idle status with no GUI.
& (Join-Path $source 'scripts\QuietDesktop.ps1') -Check
if (Test-Path -LiteralPath $dest) {
    foreach ($file in $files) {
        $path = Join-Path $dest $file
        if (![IO.File]::Exists($path) -or
            (Get-FileHash -LiteralPath $path).Hash -ne (Get-FileHash -LiteralPath (Join-Path $source $file)).Hash) {
            throw "Existing skill differs. No files changed. Review $dest"
        }
    }
    Write-Output "Already installed: $dest"
    return
}

# Verify a private staging copy before a same-volume rename. Never merge or overwrite.
$stage = Join-Path $parent ('.quiet-install-' + [guid]::NewGuid().ToString('N'))
try {
    foreach ($file in $files) {
        $from = Join-Path $source $file
        $to = Join-Path $stage $file
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
        [IO.File]::Copy($from, $to)
        if ((Get-FileHash -LiteralPath $to).Hash -ne (Get-FileHash -LiteralPath $from).Hash) {
            throw "Copy failed verification: $file"
        }
    }
    [IO.Directory]::Move($stage, $dest)
} finally {
    if ([IO.Directory]::Exists($stage)) {
        foreach ($file in $files) { [IO.File]::Delete((Join-Path $stage $file)) }
        foreach ($dir in 'scripts','references','') {
            $path = [IO.Path]::Combine($stage, $dir)
            if ([IO.Directory]::Exists($path)) { [IO.Directory]::Delete($path, $false) }
        }
    }
}
Write-Output "Installed: $dest"
Write-Output 'Refresh skills or start a new chat if needed. Use quiet-desktop for Windows GUI work.'
