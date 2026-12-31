#requires -Version 5.1
# This check creates two independent installer processes in one disposable
# profile. The real client's MCP and Skill directories are never selected.
[CmdletBinding()]
param([switch]$SaveReport,[switch]$DesktopTest)
$surfacePin='IN_KIT_ONLY'
$ErrorActionPreference='Stop'
if($PSVersionTable.PSEdition -eq 'Desktop'){
    Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -Scope Local
}
$utf8=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$utf8
if([Environment]::OSVersion.Platform -ne 'Win32NT' -or ![Environment]::Is64BitProcess -or
   $env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or $PSVersionTable.PSEdition -ne 'Desktop'){
    throw 'Run in Windows PowerShell 5.1 x64.'
}
$who=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if($who.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Run without elevation.'}
$base=if(Test-Path -LiteralPath "$PSScriptRoot\install.ps1" -PathType Leaf){$PSScriptRoot}
    else{[IO.Path]::GetFullPath("$PSScriptRoot\..\..")}
$archive=Join-Path $base 'bin\QuietControl-Rust-win-x64-preview.4.zip'
$manifest=Get-Content -LiteralPath "$base\packaging\install-rust.ps1" -Raw -Encoding UTF8
$pin=[regex]::Match($manifest,'(?m)^\$offlinePin=''([A-F0-9]{64})''').Groups[1].Value
if($pin.Length -ne 64 -or (Get-FileHash -LiteralPath $archive).Hash -cne $pin){throw 'Unverified archive.'}
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
if($temp -notmatch '^[a-z]:\\' -or ![IO.Directory]::Exists($temp)){throw 'Local temporary folder required.'}
$leaf='QC-FirstUse-'+[Guid]::NewGuid().ToString('N')
$work=[IO.Path]::GetFullPath((Join-Path $temp $leaf))
$account=Join-Path $work '临时账户 01'
$local=Join-Path $account 'Local'
$system=Join-Path $env:SystemRoot 'System32'
$live=Join-Path $local 'QuietControl\rust\current'
$state=Split-Path -Parent $live
$skills=Join-Path $account '.agents\skills'

function Assert-CheckFolder {
    if([IO.Path]::GetDirectoryName($work) -cne $temp -or [IO.Path]::GetFileName($work) -cne $leaf -or
       $leaf -cnotmatch '^QC-FirstUse-[a-f0-9]{32}$'){throw 'Temporary folder changed.'}
    for($p=$work;$p;$p=[IO.Path]::GetDirectoryName($p)){
        if((Test-Path -LiteralPath $p) -and ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint)){
            throw 'Unexpected link in temporary path.'
        }
    }
}
function Assert-CheckTree([string]$dir){
    foreach($f in Get-ChildItem -LiteralPath $dir -Force){
        if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link, retained for review.'}
        if($f.PSIsContainer){Assert-CheckTree $f.FullName}
    }
}
function Set-DisposableEnvironment([Diagnostics.ProcessStartInfo]$opts){
    $opts.WorkingDirectory=$work
    $opts.UseShellExecute=$false
    $opts.CreateNoWindow=$true
    $opts.RedirectStandardOutput=$true
    $opts.RedirectStandardError=$true
    $opts.StandardOutputEncoding=$utf8
    $opts.EnvironmentVariables.Clear()
    foreach($k in 'SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramFiles(x86)','CommonProgramFiles',
            'CommonProgramFiles(x86)','ProgramW6432','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','OS','COMSPEC','PATHEXT'){
        $v=[Environment]::GetEnvironmentVariable($k)
        if($v){$opts.EnvironmentVariables[$k]=$v}
    }
    $vars=@{USERPROFILE=$account;HOME=$account;LOCALAPPDATA=$local;APPDATA="$account\Roaming";
        TEMP="$account\Temp";TMP="$account\Temp";PATH=$system}
    foreach($k in $vars.Keys){$opts.EnvironmentVariables[$k]=$vars[$k]}
}
function Invoke-DisposableInstall([bool]$First){
    $opts=[Diagnostics.ProcessStartInfo]::new()
    $opts.FileName=Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'
    $opts.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$base+'\install.ps1" -Client Kettu'
    if($First){$opts.Arguments+=' -Archive "'+$archive+'"'}
    Set-DisposableEnvironment $opts
    $child=[Diagnostics.Process]::new()
    $child.StartInfo=$opts
    $started=$false
    try{
        $started=$child.Start()
        $out=$child.StandardOutput.ReadToEndAsync()
        $err=$child.StandardError.ReadToEndAsync()
        if(!$child.WaitForExit(90000) -or !$out.Wait(2000) -or !$err.Wait(2000) -or $child.ExitCode){
            throw 'The disposable installer or MCP idle check failed. Check the archive, permissions and runtime.'
        }
        $data=$out.Result|ConvertFrom-Json
        $entries=$data.mcpServers
        if($entries.'quiet-desktop'.command -cne "$live\quiet-rust.exe" -or
           ($entries.'quiet-desktop'.args -join ' ') -cne '--mcp-desktop --interactive --project'){
            throw 'Unexpected desktop configuration.'
        }
        $web=$null -ne $entries.'quiet-web'
        if($web -and ($entries.'quiet-web'.command -cne "$live\quiet-web.exe" -or
            ($entries.'quiet-web'.args -join ' ') -cne '--mcp-web')){throw 'Unexpected web configuration.'}
        if(@($entries.PSObject.Properties).Count -ne (1+[int]$web)){throw 'Unexpected service.'}
        return $web
    } finally {
        if($started -and !$child.HasExited){$child.Kill();[void]$child.WaitForExit(3000)}
        $child.Dispose()
    }
}
function Confirm-DisposableInstall {
    Assert-CheckFolder
    Assert-CheckTree $work
    if([IO.File]::ReadAllText("$state\selected-release.sha256") -cne $pin -or
       (Get-FileHash -LiteralPath "$state\$pin.zip").Hash -cne $pin -or
       (Test-Path -LiteralPath "$state\pending-install.json") -or
       (Test-Path -LiteralPath "$local\QuietControl\auto-launch.txt")){
        throw 'Unexpected cache, install journal, or desktop grant.'
    }
    $package=[IO.Compression.ZipFile]::OpenRead($archive)
    try{
        $count=0
        foreach($entry in $package.Entries){
            if(!$entry.Name){continue}
            $name=$entry.FullName.Replace('/','\')
            $stream=$entry.Open()
            try{$expected=(Get-FileHash -Algorithm SHA256 -InputStream $stream).Hash}finally{$stream.Dispose()}
            if((Get-FileHash -LiteralPath "$live\$name").Hash -cne $expected){throw 'Package file mismatch.'}
            if($name -in 'skills\quiet-desktop\SKILL.md','skills\quiet-web\SKILL.md'){
                if((Get-FileHash -LiteralPath (Join-Path $skills $name.Substring(7))).Hash -cne $expected){
                    throw 'Installed Skill mismatch.'
                }
                $count++
            }
        }
        if($count -ne 2){throw 'Expected two verified Skills.'}
    } finally {$package.Dispose()}
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
Assert-CheckFolder
if(Test-Path -LiteralPath $work){throw 'Unexpected folder collision.'}
[void](New-Item -Path $work -ItemType Directory -ErrorAction Stop)
try{
    foreach($path in $local,"$account\Roaming","$account\Temp"){[void][IO.Directory]::CreateDirectory($path)}
    $enabled=Invoke-DisposableInstall $true
    Confirm-DisposableInstall
    if($enabled -ne (Invoke-DisposableInstall $false)){throw 'Repeat configuration differs.'}
    Confirm-DisposableInstall
    if($DesktopTest){
        if($surfacePin -cnotmatch '^[A-F0-9]{64}$'){throw 'Use the complete first-use kit for the desktop exercise.'}
        . (Join-Path $PSScriptRoot 'Check-Desktop.ps1')
        Invoke-PrivateSurface
        Confirm-DisposableInstall
    }
    if((Get-FileHash -LiteralPath $archive).Hash -cne $pin){throw 'Archive changed.'}
} finally {
    Assert-CheckFolder
    Assert-CheckTree $work
    Remove-Item -LiteralPath $work -Recurse -Force
    if(Test-Path -LiteralPath $work){throw 'Disposable profile cleanup failed.'}
}
$report=[ordered]@{
    check='first-use';scope='temporary profile only';result='PASS';archiveSha256=$pin
    windowsBuild=(Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber)
    shell=$PSVersionTable.PSVersion.ToString();architecture='x64';elevated=$false
    installation='verified';cachedRestart='verified';skills=2;desktopConfigured=$true
    webConfigured=$enabled;profileRemoved=$true;runtimeInstallation=$false
    clientRegistered=$false;applicationLaunched=[bool]$DesktopTest;webTaskLaunched=$false
    privateSurface=[bool]$DesktopTest;clientPixelsVerified=[bool]$DesktopTest
    singleReceiptVerified=[bool]$DesktopTest;focusMeasured=$false
    finishedUtc=[DateTime]::UtcNow.ToString('o')
}|ConvertTo-Json
if($SaveReport){
    $name='first-use-'+[guid]::NewGuid().ToString('N')+'.json'
    $stream=[IO.File]::Open((Join-Path $PSScriptRoot $name),'CreateNew','Write','None')
    try{
        $data=$utf8.GetBytes($report)
        $stream.Write($data,0,$data.Length)
    }finally{$stream.Dispose()}
    Write-Output "Saved $name"
}
Write-Output $report
