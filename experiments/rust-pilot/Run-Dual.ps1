#requires -Version 5.1
# Run in a fresh 64-bit Windows PowerShell process. Never accept an existing stage.
[CmdletBinding(PositionalBinding=$false)]
param([ValidateSet('Auto','Path','Local')][string]$Toolchain='Auto',
      [ValidateRange(1,5)][int]$WorkflowRounds=3,[switch]$MeasureLoad,[switch]$ExistingGrant,
      [switch]$DialogTests,[switch]$Smoke)
$ErrorActionPreference='Stop'
if($Smoke -and ($DialogTests -or $ExistingGrant -or $PSBoundParameters.ContainsKey('WorkflowRounds'))){
    throw 'Run the smoke check separately from dialog tests, user grants and workflow rounds.'
}
if($DialogTests -and ($ExistingGrant -or $PSBoundParameters.ContainsKey('WorkflowRounds'))){
    throw 'Run dialog tests separately from project grants and workflow benchmarks.'
}
if($PSVersionTable.PSEdition -ne 'Desktop' -or ![Environment]::Is64BitProcess){
    throw 'Use 64-bit Windows PowerShell 5.1 (powershell.exe) for the UIA fixture build.'
}
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
$pathRust=(Get-Command cargo.exe -CommandType Application -ErrorAction SilentlyContinue) -and
          (Get-Command rustc.exe -CommandType Application -ErrorAction SilentlyContinue)
if($Toolchain -eq 'Auto'){ $Toolchain=if($pathRust){'Path'}else{'Local'} }
if($Toolchain -eq 'Path' -and !$pathRust){ throw 'PATH must contain cargo.exe and rustc.exe.' }

$saved=@{}
$meter=$null
foreach($key in 'PATH','CARGO_HOME','RUSTUP_HOME','CARGO_NET_OFFLINE','TMP','TEMP',
                'QC_DIRECT_WORKFLOW','QC_VIEWER_TEST','QUIET_TEST_CASE','QC_CAPTURE_TEST'){
    $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
Push-Location -LiteralPath $PSScriptRoot
try {
    foreach($path in "$root\bin",$lab,"$lab\dual-build","$lab\toolchain","$lab\cargo-home","$lab\tmp"){
        if((Test-Path -LiteralPath $path) -and
           ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)){
            throw "Unexpected link at $path"
        }
    }
    # Check-Project also needs a private temp directory on a new PATH build.
    if(!(Test-Path -LiteralPath "$lab\tmp")){ New-Item -ItemType Directory -Path "$lab\tmp" -Force | Out-Null }
    $env:TEMP=$env:TMP="$lab\tmp"
    if($Toolchain -eq 'Local'){
        $tc="$lab\toolchain"
        $gnu="$tc\lib\rustlib\x86_64-pc-windows-gnu\bin"
        foreach($file in "$tc\bin\cargo.exe","$tc\bin\rustc.exe",$gnu,"$lab\cargo-home"){
            if(!(Test-Path -LiteralPath $file)){ throw "Missing local Rust dependency: $file" }
        }
        $env:PATH="$tc\bin;$gnu;$env:PATH"
        $env:CARGO_HOME="$lab\cargo-home"
        $env:RUSTUP_HOME="$lab\rustup-home"
        $env:CARGO_NET_OFFLINE='true'
    }
    $env:QC_DIRECT_WORKFLOW=$env:QC_VIEWER_TEST=$env:QUIET_TEST_CASE=$env:QC_CAPTURE_TEST=$null
    $prior=@(if(Test-Path -LiteralPath $lab){
        Get-ChildItem -LiteralPath $lab -Directory -Force -Filter 'run-*' | ForEach-Object { $_.FullName }
    })
    Write-Host "Building fresh fixtures and direct Rust host ($Toolchain toolchain)"
    if($MeasureLoad){
        if(!(Test-Path -LiteralPath $lab)){ New-Item -Path $lab -ItemType Directory -Force | Out-Null }
        if(-not ('QuietExperimentLoad' -as [type])){ Add-Type -Path "$PSScriptRoot\LoadProbe.cs" }
        $trace=Join-Path $lab ('load-'+[guid]::NewGuid().ToString('N')+'.csv')
        Write-Host "CPU samples: $trace"
        $meter=[QuietExperimentLoad]::new($trace)
    }
    $stage=& "$PSScriptRoot\Build-Dual.ps1" -DelayDialog:$DialogTests
    if($LASTEXITCODE -ne 0 -or $stage -isnot [string]){ throw 'Build-Dual failed or returned no unique stage.' }
    $dir=Get-Item -LiteralPath $stage
    if(!$dir.PSIsContainer -or $dir.Parent.FullName -ne $lab -or $dir.Name -cnotmatch '^run-[0-9a-f]{32}$' -or
       ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $prior -contains $dir.FullName){
        throw 'Refusing a reused or unexpected stage.'
    }
    $stage=$dir.FullName
    foreach($name in 'QuietDesktop.exe','WorkflowHost.exe','FocusProbe.exe','quiet-rust.exe'){
        $exe=Get-Item -LiteralPath "$stage\$name"
        if($exe.PSIsContainer -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)){
            throw "Invalid staged binary: $name"
        }
    }
    Write-Host "Stage: $stage"
    if($Smoke){
        $report=[ordered]@{controller=(Get-FileHash -LiteralPath "$stage\quiet-rust.exe").Hash;checks=@()}
        foreach($script in "$PSScriptRoot\check-workspace.mjs","$root\test-desktop-consent.mjs"){
            $label=Split-Path -Leaf $script
            if($meter){ $meter.Phase=$label }
            $timer=[Diagnostics.Stopwatch]::StartNew()
            & $node $script "$stage\quiet-rust.exe" | Tee-Object -Variable lines | Out-Host
            if($LASTEXITCODE){throw "$label failed. See $stage"}
            $sample=@($lines | Where-Object { $_ -match '^focus \{' })
            if($sample.Count -ne 1){throw "Missing focus report for $label"}
            $report.checks+=[ordered]@{
                test=$label
                elapsedMs=$timer.ElapsedMilliseconds
                passed=@($lines | Where-Object { $_ -match '^PASS ' })
                focus=($sample[0].Substring(6) | ConvertFrom-Json)
            }
        }
        $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$stage\smoke.json" -Encoding UTF8
        Write-Host "PASS $stage\smoke.json"
        return
    }
    if($DialogTests){
        foreach($variant in 'slow','loading','hung','disabled'){
            if($meter){ $meter.Phase="dialog-$variant" }
            & $node "$PSScriptRoot\duel-workflows.mjs" $stage both --round=3 "--dialog=$variant" files
            if($LASTEXITCODE -ne 0){ throw "Dialog test $variant failed. See $stage" }
        }
        return
    }
    foreach($script in 'duel-guards.mjs','project-check.mjs','duel-workflows.mjs','duel.mjs','summarize-dual.mjs'){
        Write-Host "Running $script"
        $arguments=@("$PSScriptRoot\$script",$stage)
        $repeat=1
        if($script -in 'duel-guards.mjs','duel-workflows.mjs'){ $arguments+='both' }
        if($script -eq 'duel-workflows.mjs'){ $repeat=$WorkflowRounds }
        if($script -eq 'project-check.mjs'){ $repeat=if($ExistingGrant){3}else{2} }
        if($script -eq 'duel.mjs'){ $repeat=3 }
        for($i=1;$i -le $repeat;$i++){
            if($meter){ $meter.Phase="$script-$i" }
            $paramsForRun=$arguments
            if($script -eq 'duel-workflows.mjs'){
                $paramsForRun=$arguments+@("--round=$i")
                if($i%2 -eq 0){
                    $paramsForRun+=@('files','modal','font','color','guards','note','grid','wpf','twins','order')
                }
            } elseif($script -eq 'project-check.mjs'){
                if($i -eq 2){ $paramsForRun=$arguments+@('--benchmark') }
                if($i -eq 3){ $paramsForRun=$arguments+@('--existing-grant') }
            } elseif($script -eq 'duel.mjs' -and $i -eq 3){
                $paramsForRun=$arguments+@('--known')
            } elseif($i%2 -eq 0 -and $script -eq 'duel.mjs'){
                $paramsForRun=$arguments+@('--reverse')
            }
            & $node @paramsForRun
            if($LASTEXITCODE -ne 0){ throw "$script failed (exit $LASTEXITCODE). See $stage" }
        }
    }
    $guards=Get-ChildItem -LiteralPath $stage -Directory -Filter 'guards-*'
    $flows=Get-ChildItem -LiteralPath $stage -Directory -Filter 'flows-*'
    $reports=@(Get-ChildItem -LiteralPath $guards.FullName -Directory | ForEach-Object { "$($_.FullName)\result.json" })
    $reports+=@($flows | ForEach-Object { "$($_.FullName)\workflows.json" })
    $reports+=@(Get-ChildItem -LiteralPath $stage -Directory |
        Where-Object { $_.Name -match '^(project|app-bench|live-project)-' } |
        ForEach-Object { "$($_.FullName)\results.json" })
    $reports+=@("$stage\duel.json","$stage\duel-reverse.json","$stage\focus-duel.json",
                "$stage\focus-duel-reverse.json","$stage\known.json","$stage\focus-known.json","$stage\comparison.json")
    Write-Host 'Reports'
    Get-Item -LiteralPath $reports | ForEach-Object { $_.FullName }
} finally {
    try { if($meter){ $meter.Dispose() } }
    finally {
        foreach($key in $saved.Keys){ [Environment]::SetEnvironmentVariable($key,$saved[$key],'Process') }
        Pop-Location
    }
}
