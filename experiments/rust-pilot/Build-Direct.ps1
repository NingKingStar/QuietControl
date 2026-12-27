#requires -Version 5.1
param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
$dir=Get-Item -LiteralPath $Stage
if($dir.Parent.FullName -ne $lab -or $dir.Name -cnotmatch '^run-[0-9a-f]{32}$' -or
   ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected stage'}
$old=$env:QC_WORKFLOW_DIGEST
try {
    $env:QC_WORKFLOW_DIGEST=(Get-FileHash -LiteralPath "$Stage\WorkflowHost.exe").Hash
    $target=Join-Path $lab 'dual-build'
    $opts=@('--release','--locked','--features','direct','--bin','quiet-rust','--jobs','2',
        '--target-dir',$target,'--manifest-path',"$PSScriptRoot\Cargo.toml")
    & cargo.exe build @opts | Out-Host
    if($LASTEXITCODE){throw 'Rust build failed'}
    & cargo.exe test @opts | Out-Host
    if($LASTEXITCODE){throw 'Rust unit tests failed'}
    Copy-Item -LiteralPath "$target\release\quiet-rust.exe" -Destination $Stage
} finally { $env:QC_WORKFLOW_DIGEST=$old }
