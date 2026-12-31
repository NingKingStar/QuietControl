#requires -Version 5.1
[CmdletBinding()]
param([string]$Client,[string]$Mode,[string]$Skills,[string]$Archive,[switch]$Register)
$ErrorActionPreference='Stop'
$pin='0FCE59FEB47D253961C35007341DE9EC5FBA5E9B546357B808B5CE166401B94D'
$url='https://github.com/NingKingStar/QuietControl/releases/download/rust-v0.1.0-preview.6/QuietControl-Rust-win-x64-preview.6.zip'
if($env:LOCALAPPDATA -notmatch '^[a-z]:[\\/]'){throw 'Expected local app data.'}
$root=[IO.Path]::GetFullPath("$env:LOCALAPPDATA\QuietControl\rust")
# Keep previously trusted archives available for explicit rollback.
$onlinePin=$pin
$preview1Pin='98FE60D0F72EFDF5B7F410B0BF8BD4B7C1575C5123DEB490BAC20DC2154F75A2'
$priorPin='0351CE8946C8FCD83F9DFA00EB77D70B09B4B906100441C089A1351817DC62AB'
$preview3Pin='4702989955700A39A74B372C66D84839658A7C3C924DC4553B8B5E19AF4DFF8B'
$offlinePin='FB2870052306D493AA62AE747737629DE9841CF27736508671B3DF2E1C4F3FD2'
$trustedPins=@($onlinePin,$preview1Pin,$priorPin,$preview3Pin,$offlinePin)
if($Client -eq 'TraeCN' -and $root -match '\s'){throw 'TRAE CN requires a path without spaces.'}
$live="$root\current"
$ownsWork=$false
$id=[guid]::NewGuid().ToString('N')
$work="$root\stage-$id"
$names='quiet-desktop','quiet-web'
$plans=[Collections.ArrayList]::new()
$skillFiles=@{}
$utf8=[Text.UTF8Encoding]::new($false)
if($Mode -eq 'Skill' -and ($Client -in 'Json','Toml' -or !$Skills)){
    throw 'Skill installation requires a local client skill directory.'
}

function Get-PlainFiles([string]$dir){
    # Never enter a junction to enumerate or lock the user's files.
    Assert-PlainPath $dir
    $stack=[Collections.Generic.Stack[string]]::new()
    $stack.Push($dir)
    while($stack.Count){
        $folder=$stack.Pop()
        if([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint){
            throw "Unexpected link in $dir"
        }
        foreach($f in Get-ChildItem -LiteralPath $folder -Force){
            if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Unexpected link in $dir"}
            if($f.PSIsContainer){$stack.Push($f.FullName)}else{$f}
        }
    }
}
function Get-TreeDigest($dir){
    $lines=foreach($f in Get-PlainFiles $dir){
        $f.FullName.Substring($dir.Length)+' '+(Get-FileHash -LiteralPath $f.FullName).Hash
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes((($lines|Sort-Object) -join "|")))) }
    finally { $sha.Dispose() }
}
. "$PSScriptRoot\install-state.ps1"
function Get-PendingServers($entries,$cli){
    $pending=@()
    $known=$null
    $project=$null
    if($Client -eq 'Codex'){
        $json=& $cli.Source mcp list --json
        if($LASTEXITCODE -or ($json -join '') -notmatch '^\s*\['){throw 'Cannot inspect Codex MCP entries.'}
        try { $known=($json -join [Environment]::NewLine)|ConvertFrom-Json }
        catch { throw 'Cannot parse Codex MCP entries.' }
    }else{
        $config=if($env:CLAUDE_CONFIG_DIR){"$env:CLAUDE_CONFIG_DIR\.claude.json"}else{"$env:USERPROFILE\.claude.json"}
        try {
            if(Test-Path -LiteralPath $config){$known=Get-Content -LiteralPath $config -Raw -Encoding UTF8|ConvertFrom-Json}
            if(Test-Path -LiteralPath '.mcp.json'){$project=Get-Content -LiteralPath '.mcp.json' -Raw -Encoding UTF8|ConvertFrom-Json}
        } catch { throw 'Cannot inspect Claude MCP entries.' }
    }
    foreach($name in $names){
        $entry=$entries.$name
        if(!$entry){continue}
        if($Client -eq 'Codex'){
            $matchesByName=@($known|Where-Object {$_.name -eq $name})
            if($matchesByName.Count -gt 1){throw "Duplicate entries preserved: $name"}
            $found=$matchesByName[0]
            if($found -and ($found.enabled -isnot [bool] -or !$found.enabled)){throw "Disabled entry preserved: $name"}
            $existing=$found.transport
            if($found -and !$existing){throw "Unknown entry preserved: $name"}
        }else{
            $existing=$known.mcpServers.$name
            if($project.mcpServers.$name){throw "Project entry preserved: $name"}
            foreach($path in $PWD.Path,$PWD.Path.Replace('\','/')){
                $scope=$known.projects.$path
                if($scope.mcpServers.$name){throw "Project entry preserved: $name"}
                if($scope.disabledMcpServers -contains $name){throw "Disabled entry preserved: $name"}
            }
            if($existing.disabled -or $existing.enabled -eq $false -or $known.disabledMcpServers -contains $name){
                throw "Disabled entry preserved: $name"
            }
        }
        if($existing){
            if(($existing.type -and $existing.type -ne 'stdio') -or $existing.command -ne $entry.command -or
               $existing.args -isnot [array] -or $existing.args.Count -ne $entry.args.Count){
                throw "Different MCP entry preserved: $name"
            }
            for($i=0;$i -lt $entry.args.Count;$i++){
                if($existing.args[$i] -cne $entry.args[$i]){throw "Different MCP entry preserved: $name"}
            }
            continue
        }
        $pending+=$name
    }
    return $pending
}
function Register-LocalServers($entries,[switch]$CheckOnly){
    $cli=Get-Command -Name $Client.ToLowerInvariant() -CommandType Application,ExternalScript -All |
        Where-Object {$_.Source -match '\.(exe|ps1)$' -and [IO.Path]::GetDirectoryName($_.Source) -ne $PWD.Path} |
        Select-Object -First 1
    if(!$cli){throw 'Client CLI unavailable. Export with -Mode MCP instead.'}
    $pending=@(Get-PendingServers $entries $cli)
    if($CheckOnly){return}
    # Reread after every add, including nonzero exits. A CLI can write before it
    # fails. Never undo someone else's edits or re-add a server on an ambiguous result.
    foreach($name in $names){
        if($name -notin $pending){continue}
        $entry=$entries.$name
        $argv=@('mcp','add')
        if($Client -eq 'Claude'){$argv+=@('--transport','stdio','--scope','user')}
        $argv+=@($name,'--',$entry.command)+$entry.args
        $failed=$true
        try {
            & $cli.Source @argv
            $failed=$LASTEXITCODE -ne 0
        } catch { $failed=$true }
        $remaining=@(Get-PendingServers $entries $cli)
        foreach($missing in $remaining){
            if($missing -notin $pending){throw "MCP entry removed during installation: $missing. Check client settings."}
        }
        if($failed -or $name -in $remaining){
            $status=if($remaining.Count){"Missing: $($remaining -join ', ')."}else{'All entries are present.'}
            throw "Registration incomplete for $name. $status Inspect client settings. Re-run to verify and add only missing entries."
        }
        $pending=$remaining
    }
}
Assert-PlainPath $root
[void][IO.Directory]::CreateDirectory($root)
Assert-PlainPath "$root\install.lock"
$lock=[IO.File]::Open("$root\install.lock",'OpenOrCreate','ReadWrite','None')
try {
    Assert-PlainPath $work
    if(Test-Path -LiteralPath $work){throw 'Staging path occupied.'}
    [void][IO.Directory]::CreateDirectory($work)
    $ownsWork=$true
    Restore-Pending
    $selected=Read-Marker $selection
    if($null -ne $selected -and $selected -notin $trustedPins){throw 'Unknown release selection preserved.'}
    $zip="$work\release.zip"
    if($Archive){
        Copy-Item -LiteralPath $Archive -Destination $zip
        $pin=(Get-FileHash -LiteralPath $zip).Hash
        if($pin -notin $trustedPins){throw 'Release SHA256 mismatch. Installation stopped.'}
    }elseif($selected){$pin=$selected}
    elseif([IO.File]::Exists("$root\$offlinePin.zip")){$pin=$offlinePin}
    elseif([IO.File]::Exists("$root\$preview3Pin.zip")){$pin=$preview3Pin}
    elseif([IO.File]::Exists("$root\$priorPin.zip")){$pin=$priorPin}
    $cache="$root\$pin.zip"
    Assert-PlainPath $cache
    if(!$Archive){
        if([IO.File]::Exists($cache)){[IO.File]::Copy($cache,$zip)}
        elseif($pin -ne $onlinePin){throw 'Missing selected offline release. Supply the trusted ZIP with -Archive.'}
        else{
            [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 90
        }
    }
    if((Get-FileHash -LiteralPath $zip).Hash -ne $pin){throw 'Release SHA256 mismatch. Installation stopped.'}
    if(![IO.File]::Exists($cache) -or (Get-FileHash -LiteralPath $cache).Hash -ne $pin){
        $fresh="$work\verified.zip"
        [IO.File]::Copy($zip,$fresh)
        if((Get-FileHash -LiteralPath $fresh).Hash -ne $pin){throw 'Cache verification failed.'}
        if([IO.File]::Exists($cache)){[IO.File]::Replace($fresh,$cache,"$root\cache-$id.bad")}
        else{[IO.File]::Move($fresh,$cache)}
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $src="$work\package"
    [IO.Compression.ZipFile]::ExtractToDirectory($zip,$src)
    $preview=((& "$src\Setup.ps1" -Client Json) -join [Environment]::NewLine|ConvertFrom-Json).mcpServers
    $autoRegister=$Register -or ($Mode -eq 'Full' -and $Client -in 'Codex','Claude')
    if($autoRegister){
        foreach($e in $preview.PSObject.Properties){$e.Value.command=Join-Path $live (Split-Path $e.Value.command -Leaf)}
        Register-LocalServers $preview -CheckOnly
    }
    if($Mode -ne 'MCP' -and $Client -notin 'Json','Toml'){
        foreach($name in $names){
            $target="$Skills\$name"
            $shared="$env:USERPROFILE\.agents\skills\$name"
            if($target -ne $shared -and (Test-Path -LiteralPath $shared)){
                if(Test-Path -LiteralPath $target){throw "Duplicate skill: $name"}
                $target=$shared
            }
            Add-InstallPlan "$src\skills\$name" $target
            $skillFiles["$target\SKILL.md"]=(Get-FileHash -LiteralPath "$src\skills\$name\SKILL.md").Hash
        }
    }
    if($Mode -ne 'Skill'){Add-InstallPlan $src $live}
    Install-Plans
    foreach($file in $skillFiles.Keys){
        if((Get-FileHash -LiteralPath $file).Hash -ne $skillFiles[$file]){throw "Skill file verification failed: $file"}
    }
    if($Mode -eq 'Skill'){
        if($skillFiles.Count -ne $names.Count){throw 'Missing Skill files.'}
        Write-Output 'Skill files verified. MCP servers must be configured separately.'
        return
    }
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
    if($ownsWork -and [IO.Directory]::Exists($work) -and [IO.Path]::GetFullPath($work) -eq "$root\stage-$id"){
        Assert-PlainPath $work
        Remove-Item -LiteralPath $work -Force -Recurse
    }
}
