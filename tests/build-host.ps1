#requires -Version 5.1
param(
    [Parameter(Mandatory)][ValidateSet('WorkflowHost','DesktopGuardTests')][string]$Main,
    [Parameter(Mandatory)][string]$Directory
)
$ErrorActionPreference='Stop'
$output=Join-Path (Get-Item -LiteralPath $Directory).FullName "$Main.exe"
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $framework="$env:windir\Microsoft.NET\Framework64\v4.0.30319"
    $refs='WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' |
        ForEach-Object { "/reference:$framework\WPF\$_.dll" }
    $options=@('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/utf8output',
        "/main:$Main",'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
        '/reference:System.Web.Extensions.dll','/reference:System.Xaml.dll','/reference:Interop.UIA.dll') +
        $refs + @("/out:$output",'*.cs',".\tests\$Main.cs")
    if($Main -eq 'WorkflowHost') { $options+=@('.\tests\OrderForm.cs','.\tests\GridForm.cs','.\tests\WpfTask.cs','.\tests\DocumentForm.cs') }
    & .\tools\Invoke-QuietCompiler.ps1 -Compiler "$framework\csc.exe" -CompilerArguments $options
    if($LASTEXITCODE) { throw "Failed to compile $Main" }
} finally { Pop-Location }
