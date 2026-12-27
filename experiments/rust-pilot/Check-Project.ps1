#requires -Version 5.1
# Run after Run-Dual in a separate 64-bit PowerShell process.
[CmdletBinding(PositionalBinding=$false)]
param(
    [Parameter(Mandatory)][string]$Stage,
    [ValidateSet('Path','Local')][string]$Toolchain='Path',
    [switch]$TimeoutTest,
    [switch]$MeasureView
)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
$dir=Get-Item -LiteralPath $Stage
if(!$dir.PSIsContainer -or $dir.Parent.FullName -ne $lab -or $dir.Name -cnotmatch '^run-[0-9a-f]{32}$' -or
   ![Environment]::Is64BitProcess -or $PSVersionTable.PSEdition -ne 'Desktop'){throw 'Use the fresh Run-Dual stage on Windows PowerShell x64'}
$stage=$dir.FullName
$exe=Join-Path $stage 'quiet-rust.exe'
$target=Join-Path $lab 'dual-build'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
foreach($file in "$root\bin",$lab,$target,$stage,$exe,"$stage\WorkflowHost.exe","$lab\tmp"){
    if((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Unexpected link at $file"}
}
$saved=@{}
foreach($key in 'PATH','CARGO_HOME','RUSTUP_HOME','CARGO_NET_OFFLINE','TMP','TEMP','QC_WORKFLOW_DIGEST',
               'QC_DIRECT_WORKFLOW','QC_VIEWER_TEST','QUIET_TEST_CASE','QC_CAPTURE_TEST','QC_TEST_CONSENT_TIMEOUT'){
    $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
Push-Location -LiteralPath $root
try{
    if($Toolchain -eq 'Local'){
        $tc=Join-Path $lab 'toolchain'
        foreach($where in $tc,"$lab\cargo-home"){
            if((Get-Item -LiteralPath $where).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected local toolchain link'}
        }
        $env:PATH="$tc\bin;$tc\lib\rustlib\x86_64-pc-windows-gnu\bin;$env:PATH"
        $env:CARGO_HOME="$lab\cargo-home"
        $env:RUSTUP_HOME="$lab\rustup-home"
        $env:CARGO_NET_OFFLINE='true'
    }
    $env:TEMP=$env:TMP="$lab\tmp"
    $env:QC_WORKFLOW_DIGEST=(Get-FileHash -LiteralPath "$stage\WorkflowHost.exe").Hash
    $env:QC_DIRECT_WORKFLOW=$env:QC_VIEWER_TEST=$env:QUIET_TEST_CASE=$env:QC_CAPTURE_TEST=$null
    $env:QC_TEST_CONSENT_TIMEOUT=if($TimeoutTest){'1'}else{'0'}
    $opts=@('--release','--locked','--features','direct','--bin','quiet-rust','--jobs','1',
        '--target-dir',$target,'--manifest-path',"$PSScriptRoot\Cargo.toml")
    & cargo.exe build @opts | Out-Host
    if($LASTEXITCODE){throw 'Controller build'}
    if((Get-FileHash -LiteralPath "$target\release\quiet-rust.exe").Hash -ne (Get-FileHash -LiteralPath $exe).Hash){
        throw 'Controller no longer matches the staged build. Start a fresh Run-Dual.'
    }
    $messages=& cargo.exe test @opts --no-run --message-format=json
    if($LASTEXITCODE){throw 'Private test harness compilation'}
    $tests=@($messages | ForEach-Object {$_ | ConvertFrom-Json} | Where-Object {
        $_.executable -and $_.profile.test -and $_.target.name -eq 'quiet-rust'
    } | ForEach-Object executable)
    if($tests.Count -ne 1){throw 'Missing unique test harness'}
    & $node "$PSScriptRoot\check-borrowed.mjs" $tests[0]
    if($LASTEXITCODE){throw 'Existing window test failed'}
    & $node "$PSScriptRoot\check-buttons.mjs" $exe
    if($LASTEXITCODE){throw 'Virtual button test failed'}
    & $node "$PSScriptRoot\check-workspace.mjs" $exe
    if($LASTEXITCODE){throw 'Private viewer test failed'}
    if($MeasureView){
        if(-not ('QuietExperimentLoad' -as [type])){Add-Type -Path "$PSScriptRoot\LoadProbe.cs"}
        $trace=Join-Path $lab ('watch-load-'+[guid]::NewGuid().ToString('N')+'.csv')
        Write-Host "Viewer CPU samples: $trace"
        $meter=[QuietExperimentLoad]::new($trace)
        try{
            $meter.Phase='watch'
            & $node "$PSScriptRoot\measure-view.mjs" $exe
            if($LASTEXITCODE){throw 'Viewer measurement failed'}
        }finally{$meter.Dispose()}
    }
    & $node "$root\test-desktop-consent.mjs" $exe
    if($LASTEXITCODE){throw 'Project consent regression failed'}
} finally {
    foreach($key in $saved.Keys){[Environment]::SetEnvironmentVariable($key,$saved[$key],'Process')}
    Pop-Location
}
