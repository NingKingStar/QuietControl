#requires -Version 5.1
# Output the unique staging directory for measure.mjs. No install step.
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$lab = Join-Path $root 'bin\rust-lab'
foreach ($dir in @((Join-Path $root 'bin'), $lab)) {
    if (!(Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Unexpected link at $dir"
    }
}
$target = Join-Path $lab 'build'
$manifest = Join-Path $PSScriptRoot 'Cargo.toml'
$opts = @('--release','--locked','--jobs','2','--target-dir',$target,'--manifest-path',$manifest)
& cargo.exe build @opts
if ($LASTEXITCODE) { throw 'Rust build failed' }
& cargo.exe test @opts | Out-Host
if ($LASTEXITCODE) { throw 'Rust tests failed' }

$stage = Join-Path $lab ('run-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /platform:x64 /optimize+ /reference:System.Web.Extensions.dll "/out:$stage\FocusProbe.exe" "$root\tests\FocusProbe.cs" | Out-Host
if ($LASTEXITCODE) { throw 'Focus probe build failed' }
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$stage\desktop-cs.exe" "$PSScriptRoot\DesktopProbe.cs" | Out-Host
if ($LASTEXITCODE) { throw 'C# desktop probe build failed' }
foreach ($file in 'qc-pilot.exe','desktop-probe.exe','core-rust.exe') {
    Copy-Item -LiteralPath "$target\release\$file" -Destination $stage
}
foreach ($file in 'QuietDesktop.exe','QuietDesktop.ps1') {
    Copy-Item -LiteralPath "$root\skills\quiet-desktop\scripts\$file" -Destination $stage
}
if ((Get-FileHash -LiteralPath "$stage\QuietDesktop.exe").Hash -cne '998FCF3544D7283A9DB2A1812DF8816F7D78ED864FE0C435669E7EC35BC7212A') {
    throw 'Unexpected demo build'
}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/resource:$stage\QuietDesktop.exe,demo" "/out:$stage\core-cs.exe" "$PSScriptRoot\CsCore.cs" | Out-Host
if ($LASTEXITCODE) { throw 'C# core build failed' }
New-Item -ItemType Directory -Path "$stage\profile" | Out-Null
# Build the live test in the same disposable stage. Keep generated COM types here.
Copy-Item -LiteralPath "$root\Import.ps1" -Destination $stage
Push-Location -LiteralPath $stage
try {
    & "$stage\Import.ps1"
    $framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
    $refs = 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' |
        ForEach-Object { "/reference:$framework\WPF\$_.dll" }
    $sources = @(Get-ChildItem -LiteralPath $root -File -Filter '*.cs' | ForEach-Object { $_.FullName })
    $options = @('/nologo','/target:exe','/platform:x64','/optimize+','/codepage:65001','/utf8output',
        '/main:PilotViewer','/define:DESKTOP_SERVER','/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',
        '/reference:System.Xaml.dll',"/link:$stage\Interop.UIA.dll","/out:$stage\PilotViewer.exe") +
        $refs + $sources + @("$PSScriptRoot\PilotViewer.cs")
    & "$root\tools\Invoke-QuietCompiler.ps1" -Compiler "$framework\csc.exe" -CompilerArguments $options | Out-Host
    if ($LASTEXITCODE) { throw 'Failed to compile the live test.' }
} finally { Pop-Location }
$stage
