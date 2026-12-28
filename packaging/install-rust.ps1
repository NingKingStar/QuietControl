#requires -Version 5.1
[CmdletBinding()]
param([string]$Client,[string]$Mode,[string]$Skills,[string]$Archive,[switch]$Register)
$ErrorActionPreference='Stop'
$pin='98FE60D0F72EFDF5B7F410B0BF8BD4B7C1575C5123DEB490BAC20DC2154F75A2'
$url='https://github.com/NingKingStar/QuietControl/releases/download/rust-v0.1.0-preview.1/QuietControl-Rust-win-x64-preview.zip'
if($env:LOCALAPPDATA -notmatch '^[a-z]:[\\/]'){throw 'Expected local app data.'}
$root=[IO.Path]::GetFullPath("$env:LOCALAPPDATA\QuietControl\rust")
if($Client -eq 'TraeCN' -and $root -match '\s'){throw 'TRAE CN requires a path without spaces.'}
$live="$root\current"
$cache="$root\$pin.zip"
$id=[guid]::NewGuid().ToString('N')
$work="$root\stage-$id"
$names='quiet-desktop','quiet-web'
$plans=[Collections.ArrayList]::new()
$utf8=[Text.UTF8Encoding]::new($false)

function Get-TreeDigest($dir){
    $lines=foreach($f in Get-ChildItem -LiteralPath $dir -Force -Recurse){
        if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Unexpected link in $dir"}
        if(!$f.PSIsContainer){$f.FullName.Substring($dir.Length)+' '+(Get-FileHash -LiteralPath $f.FullName).Hash}
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes((($lines|Sort-Object) -join "|")))) }
    finally { $sha.Dispose() }
}
function Add-InstallPlan($from,$to){
    $legacyMatch=$false
    $stamp="$to.quietcontrol.sha256"
    $hash=Get-TreeDigest $from
    if(Test-Path -LiteralPath $to){
        $item=Get-Item -LiteralPath $to -Force
        if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Conflict: $to"}
        $current=Get-TreeDigest $to
        if($hash -eq $current){return}
        $legacyDir=[IO.Path]::GetFullPath("$PSScriptRoot\..\skills\quiet-desktop")
        $legacyMatch=($Mode -eq 'Full' -and $from -eq "$src\skills\quiet-desktop" -and
            ![IO.File]::Exists($stamp) -and (Test-Path -LiteralPath $legacyDir) -and
            $current -eq (Get-TreeDigest $legacyDir))
        if(!$legacyMatch -and (![IO.File]::Exists($stamp) -or [IO.File]::ReadAllText($stamp) -cne $current)){
            throw "Existing or customized installation preserved: $to"
        }
    }
    $backup=Join-Path (Split-Path (Split-Path $to)) ".qc-backup-$id-$(Split-Path $to -Leaf)"
    [void]$plans.Add(@{from=$from;to=$to;hash=$hash;stamp=$stamp;old=$backup;new="$backup.new";previous=$current})
}
function Install-Plans {
    try {
        foreach($plan in $plans){
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($plan.to))
            Copy-Item -LiteralPath $plan.from -Destination $plan.new -Recurse
            if((Get-TreeDigest $plan.new) -ne $plan.hash){throw 'Staging failed.'}
            if([IO.Directory]::Exists($plan.to)){
                if((Get-TreeDigest $plan.to) -ne $plan.previous){throw 'Installation changed.'}
                [IO.Directory]::Move($plan.to,$plan.old)
                $plan.saved=$true
            }
            [IO.Directory]::Move($plan.new,$plan.to)
            $plan.moved=$true
        }
        foreach($plan in $plans){
            [IO.File]::WriteAllText("$($plan.stamp).$id",$plan.hash,$utf8)
            if([IO.File]::Exists($plan.stamp)){[IO.File]::Replace("$($plan.stamp).$id",$plan.stamp,"$($plan.old).sha256")}
            else{[IO.File]::Move("$($plan.stamp).$id",$plan.stamp)}
            $plan.stamped=$true
        }
    } catch {
        foreach($plan in $plans){
            if($plan.stamped){
                [IO.File]::Delete($plan.stamp)
                if([IO.File]::Exists("$($plan.old).sha256")){[IO.File]::Move("$($plan.old).sha256",$plan.stamp)}
            }
            if($plan.moved){[IO.Directory]::Move($plan.to,$plan.new)}
            if($plan.saved){[IO.Directory]::Move($plan.old,$plan.to)}
        }
        throw
    }
}
function Register-LocalServers($entries,[switch]$CheckOnly){
    $cli=Get-Command -Name $Client.ToLowerInvariant() -CommandType Application,ExternalScript -All |
        Where-Object {$_.Source -match '\.(exe|ps1)$' -and [IO.Path]::GetDirectoryName($_.Source) -ne $PWD.Path} |
        Select-Object -First 1
    if(!$cli){throw 'Client CLI unavailable. Export with -Mode MCP instead.'}
    $pending=@()
    if($Client -eq 'Codex'){
        $json=& $cli.Source mcp list --json
        if($LASTEXITCODE -or ($json -join '') -notmatch '^\s*\['){throw 'Cannot inspect Codex MCP entries.'}
        $known=($json -join [Environment]::NewLine)|ConvertFrom-Json
    }else{
        $config=if($env:CLAUDE_CONFIG_DIR){"$env:CLAUDE_CONFIG_DIR\.claude.json"}else{"$env:USERPROFILE\.claude.json"}
        if(Test-Path -LiteralPath $config){$known=Get-Content -LiteralPath $config -Raw -Encoding UTF8|ConvertFrom-Json}
        if(Test-Path -LiteralPath '.mcp.json'){$project=Get-Content -LiteralPath '.mcp.json' -Raw -Encoding UTF8|ConvertFrom-Json}
    }
    foreach($name in $names){
        $entry=$entries.$name
        if(!$entry){continue}
        if($Client -eq 'Codex'){
            $found=$known|Where-Object {$_.name -eq $name}
            if($found -and $found.enabled -ne $true){throw "Disabled entry preserved: $name"}
            $existing=$found.transport
            if($found -and !$existing){throw "Unknown entry preserved: $name"}
        }else{
            $existing=$known.mcpServers.$name
            if($project.mcpServers.$name -or $known.projects.$($PWD.Path).mcpServers.$name){throw "Project entry preserved: $name"}
        }
        if($existing){
            if($existing.command -ne $entry.command -or ($existing.args -join '|') -cne ($entry.args -join '|')){
                throw "Different MCP entry preserved: $name"
            }
            continue
        }
        $pending+=$name
    }
    if($CheckOnly){return}
    foreach($name in $pending){
        $entry=$entries.$name
        $argv=@('mcp','add')
        if($Client -eq 'Claude'){$argv+=@('--transport','stdio','--scope','user')}
        $argv+=@($name,'--',$entry.command)+$entry.args
        & $cli.Source @argv
        if($LASTEXITCODE){throw "Registration failed for $name. Inspect existing settings before retrying."}
    }
}
[void][IO.Directory]::CreateDirectory($root)
$lock=[IO.File]::Open("$root\install.lock",'OpenOrCreate','ReadWrite','None')
try {
    [void][IO.Directory]::CreateDirectory($work)
    $zip="$work\release.zip"
    if($Archive){Copy-Item -LiteralPath $Archive -Destination $zip}
    elseif([IO.File]::Exists($cache)){[IO.File]::Copy($cache,$zip)}
    else{
        [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 90
    }
    if((Get-FileHash -LiteralPath $zip).Hash -ne $pin){throw 'Release SHA256 mismatch. Installation stopped.'}
    if(![IO.File]::Exists($cache)){[IO.File]::Copy($zip,$cache)}
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $src="$work\package"
    [IO.Compression.ZipFile]::ExtractToDirectory($zip,$src)
    $preview=((& "$src\Setup.ps1" -Client Json) -join [Environment]::NewLine|ConvertFrom-Json).mcpServers
    $autoRegister=$Register -or ($Mode -eq 'Full' -and $Client -in 'Codex','Claude')
    if($autoRegister){
        foreach($e in $preview.PSObject.Properties){$e.Value.command=Join-Path $live (Split-Path $e.Value.command -Leaf)}
        Register-LocalServers $preview -CheckOnly
    }
    if($Mode -ne 'MCP' -and $Client -notin 'Json','Toml','VSCode','Cursor'){
        foreach($name in $names){
            $target="$Skills\$name"
            $shared="$env:USERPROFILE\.agents\skills\$name"
            if($target -ne $shared -and (Test-Path -LiteralPath $shared)){
                if(Test-Path -LiteralPath $target){throw "Duplicate skill: $name"}
                $target=$shared
            }
            Add-InstallPlan "$src\skills\$name" $target
        }
    }
    if($Mode -ne 'Skill'){Add-InstallPlan $src $live}
    Install-Plans
    if($Mode -eq 'Skill'){Write-Output 'Skills verified. MCP servers must be configured separately.';return}
    $data=(& "$live\Setup.ps1" -Client Json) -join [Environment]::NewLine
    $entries=($data|ConvertFrom-Json).mcpServers
    if($autoRegister){
        Register-LocalServers $entries
        Write-Output "Verified local tools. Refresh $Client and check enabled servers: $($entries.PSObject.Properties.Name -join ', ')"
    }elseif($Client -in 'Codex','Toml'){& "$live\Setup.ps1" -Client Toml}
    elseif($Client -eq 'OpenCode'){
        $servers=@{}
        foreach($e in $entries.PSObject.Properties){$servers[$e.Name]=@{type='local';command=@($e.Value.command)+$e.Value.args}}
        @{mcp=@{servers=$servers}}|ConvertTo-Json -Depth 8
    }elseif($Client -in 'VSCode','CodeBuddy'){
        foreach($e in $entries.PSObject.Properties){$e.Value|Add-Member -NotePropertyName type -NotePropertyValue stdio}
        if($Client -eq 'VSCode'){@{servers=$entries}|ConvertTo-Json -Depth 8}
        else{@{mcpServers=$entries}|ConvertTo-Json -Depth 8}
    }else{Write-Output $data}
} finally {
    $lock.Dispose()
    if([IO.Directory]::Exists($work) -and [IO.Path]::GetFullPath($work) -eq "$root\stage-$id"){
        Remove-Item -LiteralPath $work -Force -Recurse
    }
}
