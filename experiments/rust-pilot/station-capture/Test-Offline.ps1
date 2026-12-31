#requires -Version 5.1
# No elevation unless -Private is explicitly selected with a reviewed creator hash.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Stage,
    [switch]$Private,
    [switch]$ElectronOnly,
    [switch]$HoldOnFailure,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$CreatorSha256
)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
$out=Join-Path $lab 'capture-target\debug'
$exe=Join-Path $out 'station-capture.exe'
$creator=Join-Path $lab 'station-probe.exe'
$zip=Join-Path $lab 'electron-tools\electron-v38.8.6-win32-x64.zip'
$chrome=Join-Path $env:LOCALAPPDATA 'ms-playwright\chromium-1254\chrome-win64\chrome.exe'
$node=(Get-Command node.exe -CommandType Application).Source
$build=Get-Item -LiteralPath $Stage
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Use an ordinary account'}
if(!$build.PSIsContainer -or $build.Parent.FullName -ne $lab -or $build.Name -cnotmatch '^run-[0-9a-f]{32}$'){throw 'Unexpected probe stage'}
foreach($path in "$root\bin",$lab,"$lab\capture-target",$out,$exe,$creator,$zip,$build.FullName,"$build\FocusProbe.exe"){
    if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Unexpected link $path"}
}
if((Get-FileHash -LiteralPath "$out\WebView2Loader.dll").Hash -ne 'AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'){throw 'Loader mismatch'}
if(!$ElectronOnly -and (Get-FileHash -LiteralPath $chrome).Hash -ne 'DAFAF388C1194EB610FC5706BA986EB38E5EBEDB1FAE44F39569E20940A3BAE2'){throw 'Browser mismatch'}
if((Get-FileHash -LiteralPath $zip).Hash -ne '366AE2B4AA9E6BC89B98C8B5831D46303E45CD49B2970C2B3921DE5F2FCFC2E1'){throw 'Fixture mismatch'}
& $node --check "$PSScriptRoot\check-offline.mjs"
if($LASTEXITCODE){throw 'Invalid test driver'}
& $node --check "$PSScriptRoot\offline-electron.cjs"
if($LASTEXITCODE){throw 'Invalid fixture'}
if(!$Private){Write-Host 'Preflight only. No launch, no UAC.';return}
if(!$CreatorSha256){throw 'Missing reviewed creator digest'}
$key=[guid]::NewGuid().ToString('N')
$id=[guid]::NewGuid().ToString('N')
$dir=New-Item -ItemType Directory -Path "$lab\form-$key"
Copy-Item -LiteralPath "$build\FocusProbe.exe" -Destination "$dir\FocusProbe.exe"
Write-Host "Evidence $dir"
$helper=$null
$holder=$null
$locked=$null
$assets=New-Item -ItemType Directory -Path "$out\electron-$key"
try {
    & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $assets.FullName
    if($LASTEXITCODE){throw 'Extraction failed'}
    if((Get-FileHash -LiteralPath "$assets\electron.exe").Hash -ne '62C62D170A95AA4A3EB3DF05F0D56A3654AB4344F7452E21DEA1334AFED7100F'){throw 'Electron mismatch'}
    $locked=[IO.File]::Open($creator,'Open','Read','Read')
    if((Get-FileHash -LiteralPath $creator).Hash -ne $CreatorSha256){throw 'Creator mismatch'}
    $helper=Start-Process -FilePath $creator -ArgumentList @('--create-host',$id) -Verb RunAs -WindowStyle Hidden -PassThru
    Start-Sleep -Milliseconds 800
    if($helper.HasExited){throw "Creator exited with $($helper.ExitCode)"}
    if($HoldOnFailure -and $ElectronOnly){
        Copy-Item -LiteralPath $exe -Destination "$dir\hold.exe"
        Copy-Item -LiteralPath "$out\WebView2Loader.dll" -Destination $dir.FullName
        $holder=Start-Process -FilePath "$dir\hold.exe" -ArgumentList @('--hold-form',$id) -WindowStyle Hidden -PassThru
    }
    $mode=if($ElectronOnly){'electron'}else{'both'}
    & $node "$PSScriptRoot\check-offline.mjs" $id $key $mode
    if($LASTEXITCODE){
        if($holder){
            Write-Host "Waiting for diagnostics on $id (maximum 145s)"
            $null=$holder.WaitForExit(146000)
        }
        throw 'Form checks incomplete'
    }
} finally {
    try {
        if($holder -and !$holder.HasExited){
            New-Item -ItemType File -Path "$dir\release-$id" | Out-Null
            if(!$holder.WaitForExit(2500)){throw 'Holder timeout'}
        }
        if($helper){
            if(!$helper.WaitForExit(17000)){throw 'Creator timeout'}
            & $creator --closed $id
            if($LASTEXITCODE -or $helper.ExitCode){throw 'Cannot verify station release'}
        }
    } finally {
        if($locked){$locked.Dispose()}
        if($holder -and $holder.HasExited){
            foreach($name in 'hold.exe','WebView2Loader.dll',"release-$id"){
                $file=Join-Path $dir.FullName $name
                if(Test-Path -LiteralPath $file -PathType Leaf){Remove-Item -LiteralPath $file -Force}
            }
        }
        $actual=Get-Item -LiteralPath $assets.FullName
        if($actual.Parent.FullName -ne $out -or $actual.Name -cne "electron-$key" -or ($actual.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unverified fixture path'}
        Remove-Item -LiteralPath $actual.FullName -Recurse -Force
    }
}
