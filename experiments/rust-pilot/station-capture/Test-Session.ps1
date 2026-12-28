#requires -Version 5.1
# Default: no elevation. Private: only the reviewed, hash-pinned creator
# receives RunAs. The test runner and all applications stay unelevated.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Stage,
    [switch]$Private,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$CreatorSha256
)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
$build=Get-Item -LiteralPath $Stage
$exe=Join-Path $lab 'capture-target\debug\station-capture.exe'
$node=(Get-Command node.exe -CommandType Application).Source
$creator=Join-Path $lab 'station-probe.exe'
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use a non-elevated test runner'}
if(!$build.PSIsContainer -or $build.Parent.FullName -ne $lab -or $build.Name -cnotmatch '^run-[0-9a-f]{32}$'){
    throw 'Expected a Build-Dual stage'
}
foreach($path in "$root\bin",$lab,$build.FullName,"$build\FocusProbe.exe","$lab\capture-target","$lab\capture-target\debug",$exe){
    if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Unexpected link at $path"}
}
if((Get-FileHash -LiteralPath "$lab\capture-target\debug\WebView2Loader.dll").Hash -ne 'AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'){throw 'Loader mismatch'}
$id='desktop'
$handle=$null
$helper=$null
$dir=New-Item -ItemType Directory -Path "$lab\session-$([guid]::NewGuid().ToString('N'))"
$probe=Join-Path $dir.FullName 'FocusProbe.exe'
Copy-Item -LiteralPath "$build\FocusProbe.exe" -Destination $probe
Write-Host "Session results in $dir"
try {
    if($Private){
        if(!$CreatorSha256){throw 'Private tests require an independently reviewed creator digest'}
        if((Get-Item -LiteralPath $creator).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked helper'}
        $handle=[IO.File]::Open($creator,'Open','Read','Read')
        if((Get-FileHash -LiteralPath $creator).Hash -ne $CreatorSha256){throw 'Creator mismatch'}
        $chrome=Join-Path $env:LOCALAPPDATA 'ms-playwright\chromium-1254\chrome-win64\chrome.exe'
        if((Get-FileHash -LiteralPath $chrome).Hash -ne 'DAFAF388C1194EB610FC5706BA986EB38E5EBEDB1FAE44F39569E20940A3BAE2'){throw 'Chrome for Testing mismatch'}
        $id=[guid]::NewGuid().ToString('N')
        $helper=Start-Process -FilePath $creator -ArgumentList @('--create-host',$id) -Verb RunAs -WindowStyle Hidden -PassThru
        Start-Sleep -Milliseconds 800
        if($helper.HasExited){throw "Creator failed with $($helper.ExitCode)"}
    }
    & $node "$PSScriptRoot\check-session.mjs" $exe $id $probe > "$dir\session.log"
    $code=$LASTEXITCODE
    Get-Content -LiteralPath "$dir\session.log" -Tail 4
    if($code){throw "Session checks failed with $code"}
} finally {
    try {
        if($helper){
            if(!$helper.WaitForExit(17000)){throw 'Creator timeout'}
            & $creator --closed $id
            if($LASTEXITCODE -or $helper.ExitCode){throw 'Could not verify station release'}
        }
    } finally {
        if($handle){$handle.Dispose()}
    }
}
