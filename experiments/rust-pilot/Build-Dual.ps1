#requires -Version 5.1
# Only builds local binaries. No installer, profile edits, service registration or shell startup.
param([switch]$FixturesOnly,[switch]$DelayDialog)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$lab=Join-Path $root 'bin\rust-lab'
foreach($dir in @("$root\bin",$lab)){
    if(!(Test-Path -LiteralPath $dir)){ New-Item -ItemType Directory -Path $dir | Out-Null }
    if((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint){ throw "Link at $dir" }
}
$stage=Join-Path $lab ('run-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path "$stage\profile" | Out-Null
$fx="$env:windir\Microsoft.NET\Framework64\v4.0.30319"
Copy-Item -LiteralPath "$root\skills\quiet-desktop\scripts\QuietDesktop.exe","$root\Import.ps1" -Destination $stage
if((Get-FileHash -LiteralPath "$stage\QuietDesktop.exe").Hash -cne '998FCF3544D7283A9DB2A1812DF8816F7D78ED864FE0C435669E7EC35BC7212A'){throw 'Unrecognized C# build'}
& "$fx\csc.exe" /nologo /target:exe /platform:x64 /optimize+ /reference:System.Web.Extensions.dll "/out:$stage\FocusProbe.exe" "$root\tests\FocusProbe.cs" | Out-Host
if($LASTEXITCODE){throw 'Observer build failed'}
& "$fx\csc.exe" /nologo /target:exe /platform:x64 /optimize+ /main:ObserverTests /reference:System.Web.Extensions.dll "/out:$stage\ObserverTests.exe" "$root\tests\FocusProbe.cs" "$PSScriptRoot\ObserverTests.cs" | Out-Host
if($LASTEXITCODE){throw 'Observer checks build failed'}
& "$stage\ObserverTests.exe" | Out-Host
if($LASTEXITCODE){throw 'Observer checks failed'}
Push-Location -LiteralPath $stage
try {
    & "$stage\Import.ps1"
    $refs='WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' |
        ForEach-Object { "/reference:$fx\WPF\$_.dll" }
    $sources=@(Get-ChildItem -LiteralPath $root -File -Filter '*.cs' | ForEach-Object { $_.FullName })
    $cases='WorkflowHost','OrderForm','GridForm','WpfTask','DocumentForm' | ForEach-Object { "$root\tests\$_.cs" }
    $opt=@('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/utf8output',
        '/main:WorkflowHost','/define:DESKTOP_SERVER','/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll','/reference:System.Xaml.dll',
        "/link:$stage\Interop.UIA.dll","/out:$stage\WorkflowHost.exe") + $refs + $sources + $cases
    if($DelayDialog){$opt=@('/define:QUIET_DELAY_DIALOG')+$opt}
    & "$root\tools\Invoke-QuietCompiler.ps1" -Compiler "$fx\csc.exe" -CompilerArguments $opt | Out-Host
    if($LASTEXITCODE){throw 'Fixture build failed'}
    if($DelayDialog){
        [IO.File]::WriteAllText("$stage\delayed.sha256",(Get-FileHash -LiteralPath "$stage\WorkflowHost.exe").Hash)
    }
} finally { Pop-Location }
if(!$FixturesOnly){
    & "$PSScriptRoot\Build-Direct.ps1" -Stage $stage
}
$stage
