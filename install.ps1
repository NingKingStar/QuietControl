#requires -Version 5.1
# Default: Rust skills and local MCP. -Legacy selects the original installer.
[CmdletBinding()]
param(
    [ValidateSet('Auto','Kettu','Agents','Codex','Claude','OpenCode','VSCode','Cursor','Json','Toml',
                 'Qwen','Kimi','TraeCN','TraeCLI','CodeBuddy','Qoder','CodeArts')]
    [string]$Client = 'Auto',
    [ValidateSet('Full','Skill','MCP')][string]$Mode = 'Full',
    [switch]$Legacy,
    [string]$Archive,
    [switch]$Register
)
$ErrorActionPreference = 'Stop'
if (!$Legacy -and $PSVersionTable.PSEdition -eq 'Desktop') {
    # A Windows PowerShell child may inherit incompatible PowerShell 7 modules.
    Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -Scope Local
}
if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitOperatingSystem) {
    throw 'QuietControl needs a local Windows x64 user session.'
}
if ($Client -eq 'Auto') {
    $Client = if (!$Legacy -and $env:KETTU_MCP_SESSION) { 'Kettu' }
              elseif ($env:QWEN_CODE -eq '1' -or $env:QWEN_CODE_SESSION_ID) { 'Qwen' }
              elseif ($env:CLAUDECODE -eq '1') { 'Claude' }
              elseif ($env:CODEX_THREAD_ID -or $env:CODEX_SESSION_ID) { 'Codex' }
              elseif ($env:OPENCODE -eq '1') { 'OpenCode' }
              elseif ($env:KIMI_CODE_HOME -and !$env:CODEX_HOME -and !$env:CLAUDE_CONFIG_DIR) { 'Kimi' }
              elseif ($env:CLAUDE_CONFIG_DIR -and !$env:CODEX_HOME) { 'Claude' }
              elseif ($env:CODEX_HOME -and !$env:CLAUDE_CONFIG_DIR) { 'Codex' }
              else { 'Agents' }
}
if ($Legacy -and $Mode -eq 'Full') { $Mode='Skill' }
if ($Register -and ($Mode -eq 'Skill' -or $Client -notin 'Codex','Claude')) {
    throw 'Registration requires -Mode MCP and a Codex or Claude client.'
}
if ($Mode -eq 'Skill' -and $Client -in 'Json','Toml') { throw 'Configuration formats require -Mode MCP.' }
$profileRoot = $env:USERPROFILE
if (!$profileRoot) { throw 'No local user profile.' }
$base = switch ($Client) {
    'Claude'   { if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $profileRoot '.claude' } }
    'Codex'    { if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $profileRoot '.codex' } }
    'OpenCode' { if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'opencode' } else { Join-Path $profileRoot '.config\opencode' } }
    'Qwen'     { if ($env:QWEN_HOME) { $env:QWEN_HOME } else { Join-Path $profileRoot '.qwen' } }
    'Kimi'     { if ($env:KIMI_CODE_HOME) { $env:KIMI_CODE_HOME } else { Join-Path $profileRoot '.kimi-code' } }
    'TraeCN'   { Join-Path $profileRoot '.trae-cn' }
    'TraeCLI'  { Join-Path $profileRoot '.trae' }
    'CodeBuddy' { Join-Path $profileRoot '.codebuddy' }
    'CodeArts' { Join-Path $profileRoot '.codeartsdoer' }
    'Qoder'    { Join-Path $profileRoot '.qoder' }
    { !$Legacy -and $_ -eq 'VSCode' } { Join-Path $profileRoot '.copilot' }
    { !$Legacy -and $_ -eq 'Cursor' } { Join-Path $profileRoot '.cursor' }
    default    { Join-Path $profileRoot '.agents' }
}
if ($base -notmatch '^[a-z]:[\\/]') { throw 'Expected an absolute local client directory.' }
$parent = [IO.Path]::GetFullPath([IO.Path]::Combine($base, 'skills'))
if (!$Legacy) {
    & "$PSScriptRoot\packaging\install-rust.ps1" -Client $Client -Mode $Mode -Skills $parent -Archive $Archive -Register:$Register
    return
}
$name = 'quiet-desktop'
$dest = [IO.Path]::Combine($parent, $name)
$source = Join-Path $PSScriptRoot 'skills\quiet-desktop'
$files = [ordered]@{}
foreach ($file in 'references\usage.md','scripts\QuietDesktop.ps1','scripts\QuietDesktop.exe','Viewer.cmd','SKILL.md') {
    $files[$file] = Join-Path $source $file
}
$shared = Join-Path $profileRoot '.agents\skills\quiet-desktop'
if ($Mode -eq 'MCP') {
    # Use the portable setup code for all clients. Never register a path in a
    # temporary checkout. A new runtime gets its own immutable directory.
    if ($env:LOCALAPPDATA -notmatch '^[a-z]:[\\/]') { throw 'Expected a local application data directory.' }
    if ($Client -eq 'TraeCN' -and $env:LOCALAPPDATA -match '\s') {
        throw 'TRAE CN cannot parse spaces in its MCP command. Use install.ps1 -Client TraeCN for the skill, or a portable copy in a path without spaces.'
    }
    $files = [ordered]@{
        'QuietDesktop.exe' = Join-Path $source 'scripts\QuietDesktop.exe'
        'Setup.ps1' = Join-Path $PSScriptRoot 'packaging\portable\Setup.ps1'
    }
    $pin = & "$source\scripts\QuietDesktop.ps1" -Run { $expectedHash }
    $setupHash = (Get-FileHash -LiteralPath $files['Setup.ps1']).Hash
    $parent = Join-Path $env:LOCALAPPDATA 'QuietControl\mcp'
    $dest = Join-Path $parent ($pin.Substring(0,16) + '-' + $setupHash.Substring(0,12))
} elseif ($Client -in 'Codex','Qwen','Kimi','CodeBuddy' -and !(Test-Path -LiteralPath $dest) -and (Test-Path -LiteralPath $shared)) {
    # These clients can also discover the shared user skill. Do not add it twice.
    $dest = $shared
}
foreach ($file in $files.Keys) {
    if (![IO.File]::Exists($files[$file])) { throw "Incomplete package. Missing $file" }
}
# The source launcher checks its pinned binary and verifies idle status with no GUI.
if ($Mode -eq 'Skill') { & (Join-Path $source 'scripts\QuietDesktop.ps1') -Check }
function Complete-Installation([string]$Action) {
    if ($Mode -eq 'MCP') {
        $target = switch ($Client) {
            { $_ -in 'Agents','Qwen','Kimi','TraeCN','TraeCLI','Qoder','CodeArts' } { 'Json' }
            'Claude' { 'ClaudeCode' }
            default { $Client }
        }
        if ((Get-FileHash -LiteralPath "$dest\QuietDesktop.exe").Hash -cne $pin -or
            (Get-FileHash -LiteralPath "$dest\Setup.ps1").Hash -cne $setupHash) {
            throw 'Runtime changed during installation.'
        }
        # stdout must contain only the requested configuration when exporting.
        & "$dest\Setup.ps1" -Client $target -Register:$Register
        return
    }
    Write-Output "${Action}: $dest"
    Write-Output 'Refresh skills or start a new chat if needed. Use quiet-desktop for Windows GUI work.'
}
if (Test-Path -LiteralPath $dest) {
    foreach ($file in $files.Keys) {
        $path = Join-Path $dest $file
        if (![IO.File]::Exists($path) -or
            (Get-FileHash -LiteralPath $path).Hash -ne (Get-FileHash -LiteralPath $files[$file]).Hash) {
            throw "Existing installation differs. No files changed. Review $dest"
        }
    }
    Complete-Installation 'Already installed'
    return
}

# Verify a private staging copy before a same-volume rename. Never merge or overwrite.
$stage = Join-Path $parent ('.quiet-install-' + [guid]::NewGuid().ToString('N'))
try {
    foreach ($file in $files.Keys) {
        $from = $files[$file]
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
        foreach ($file in $files.Keys) { [IO.File]::Delete((Join-Path $stage $file)) }
        foreach ($dir in 'scripts','references','') {
            $path = [IO.Path]::Combine($stage, $dir)
            if ([IO.Directory]::Exists($path)) { [IO.Directory]::Delete($path, $false) }
        }
    }
}
Complete-Installation 'Installed'
