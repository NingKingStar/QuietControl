#requires -Version 5.1
# Opt in one explicit project. Do not change client settings or register MCP servers.
[CmdletBinding(SupportsShouldProcess=$true, PositionalBinding=$false)]
param([string]$Project, [switch]$Remove)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Project)) { throw 'Specify -Project with an existing project directory.' }
$folder = Get-Item -LiteralPath $Project -Force
if ($folder -isnot [IO.DirectoryInfo]) { throw '-Project must be a directory.' }
for ($dir = $folder; $null -ne $dir; $dir = $dir.Parent) {
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked directory refused: $dir" }
}
$path = [IO.Path]::Combine($folder.FullName, 'AGENTS.md')
$utf8 = [Text.UTF8Encoding]::new($false, $true)
function Read-RuleText([string]$File) {
    $item = Get-Item -LiteralPath $File -Force
    if ($item -isnot [IO.FileInfo] -or $item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected an ordinary file, not a directory or link: $File"
    }
    # Decode bytes explicitly so the original BOM survives a round trip.
    $text = $utf8.GetString([IO.File]::ReadAllBytes($File))
    if ($text.Contains([char]0)) { throw "Expected UTF-8 text: $File" }
    return $text
}
function Get-RuleDigest([string]$Body) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $utf8.GetBytes("$origin/$gap/" + $Body.Replace("`r`n", "`n"))
        return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    } finally { $sha.Dispose() }
}

$exists = Test-Path -LiteralPath $path
$original = if ($exists) { Read-RuleText $path } else { '' }
$bom = if ($original.StartsWith([string][char]0xfeff, [StringComparison]::Ordinal)) { [string][char]0xfeff } else { '' }
$text = $original.Substring($bom.Length)
$tag = 'QuietControl:quiet-desktop'
$pattern = "(?ms)^<!-- $tag begin (new|existing) ([01]) ([A-F0-9]{64}) -->\r?\n(.*?)\r?\n<!-- $tag end -->\r?\n"
$block = [regex]::Match($text, $pattern)
$markers = [regex]::Matches($text, "(?i)<!--\s*$tag").Count
$prefix = $text
$suffix = ''
if ($markers) {
    $conflict = "Modified or conflicting $tag markers or content. Review $path manually."
    if ($markers -ne 2 -or !$block.Success) { throw $conflict }
    $origin = $block.Groups[1].Value
    $gap = [int]$block.Groups[2].Value
    if ($block.Groups[3].Value -cne (Get-RuleDigest $block.Groups[4].Value)) { throw $conflict }
    $prefix = $text.Substring(0, $block.Index)
    $suffix = $text.Substring($block.Index + $block.Length)
    if ($gap) {
        if ($prefix -notmatch '\r?\n\z') { throw $conflict }
        # Keep a line break if the user has appended instructions after the block.
        if (!$Remove -or !$suffix.Length) {
            $prefix = $prefix.Substring(0, $prefix.Length - $Matches[0].Length)
        }
    }
} else {
    if ($Remove) { Write-Output "No managed rules in $path"; return }
    $origin = if ($exists) { 'existing' } else { 'new' }
    $gap = [int]($text.Length -gt 0 -and !$text.EndsWith("`n"))
}

$replacement = ''
$action = 'Remove QuietControl rules'
if (!$Remove) {
    $style = if ($block.Success) { $block.Value } else { $text }
    $nl = if (!$style.EndsWith("`r") -and $style -match '\r?\n') { $Matches[0] } else { "`r`n" }
    $skill = Read-RuleText (Join-Path $PSScriptRoot 'skills\quiet-desktop\SKILL.md')
    if ($skill -notmatch '(?s)\A\uFEFF?---\r?\n.*?\r?\n---\r?\n(.+)\z') { throw 'Invalid skill front matter.' }
    # Project rules do not install the optional local skill runtime.
    $body = ($Matches[1] -split '(?m)^<!-- standalone-skill -->\r?$', 2)[0].Trim() -replace '\r?\n', $nl
    if (!$body -or $body -match "(?i)<!--\s*$tag") { throw 'Invalid skill body.' }
    $hash = Get-RuleDigest $body
    $replacement = ($nl * $gap) + "<!-- $tag begin $origin $gap $hash -->$nl$body$nl<!-- $tag end -->$nl"
    $action = 'Install or update QuietControl rules'
}
$result = $bom + $prefix + $replacement + $suffix
if ($original.Equals($result)) { Write-Output "Rules already current in $path"; return }
if (!$PSCmdlet.ShouldProcess($path, $action)) { return }

if ($Remove -and $origin -eq 'new' -and !$result.Length) {
    if (!$original.Equals((Read-RuleText $path))) { throw "Changed during removal: $path" }
    [IO.File]::Delete($path)
} else {
    # Replace atomically in the same directory. Never truncate a file in place.
    $tmp = "$path.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($tmp, $result, $utf8)
        if ($exists) {
            if (!$original.Equals((Read-RuleText $path))) { throw "Changed during update: $path" }
            [IO.File]::Replace($tmp, $path, [NullString]::Value)
        } else {
            [IO.File]::Move($tmp, $path)
        }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}
Write-Output "$action in $path"
