#requires -Version 5.1
# Only builds unprivileged experiments. This script never requests elevation.
[CmdletBinding()]
param([string]$Loader,[switch]$Local)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
if(!$Loader){$Loader=Join-Path $lab 'sdk\WebView2Loader.dll'}
if((Get-FileHash -LiteralPath $Loader).Hash -ne 'AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'){
    throw 'Use the pinned x64 Microsoft.Web.WebView2 1.0.4402.50 loader.'
}
$old=@{}
foreach($name in 'PATH','CARGO_HOME','CARGO_TARGET_DIR'){
    $old[$name]=[Environment]::GetEnvironmentVariable($name,'Process')
}
try {
    if($Local){
        $env:CARGO_HOME="$lab\cargo-home"
        $env:PATH="$lab\llvm-tools;$lab\toolchain\bin;$lab\toolchain\lib\rustlib\x86_64-pc-windows-gnu\bin;$env:PATH"
    }
    $env:CARGO_TARGET_DIR="$lab\capture-target"
    $out="$env:CARGO_TARGET_DIR\debug"
    & cargo rustc --locked --manifest-path "$PSScriptRoot\Cargo.toml" --bin station-capture -- -C linker-flavor=ld.lld -C linker=rust-lld.exe
    if($LASTEXITCODE){throw 'Cargo build failed'}
    Copy-Item -LiteralPath $Loader -Destination "$out\WebView2Loader.dll"
    & rustc --edition 2021 -D warnings -C target-feature=+crt-static "$PSScriptRoot\..\station-probe.rs" -o "$lab\station-probe.exe"
    if($LASTEXITCODE){throw 'Helper build failed'}
    & "$out\station-capture.exe" --native desktop
    if($LASTEXITCODE){throw 'Native baseline failed'}
} finally {
    foreach($name in $old.Keys){[Environment]::SetEnvironmentVariable($name,$old[$name],'Process')}
}
