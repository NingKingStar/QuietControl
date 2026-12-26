#requires -Version 5.1
# Use a 640x400 PNG captured from the isolated built-in demo, never a desktop image.
param([Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$ImagePath)
$ErrorActionPreference = 'Stop'
$sample = Get-Item -LiteralPath $ImagePath
if ($sample -isnot [IO.FileInfo] -or $sample.Extension -ne '.png' -or $sample.Length -gt 5MB) {
    throw 'Expected a demo client PNG of at most 5 MiB.'
}
Push-Location -LiteralPath $PSScriptRoot
try {
    $dir = Join-Path $PSScriptRoot ('bin\viewer-render-' + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    Write-Output "Viewer test output: $dir"
    [IO.File]::Copy($sample.FullName, "$dir\demo.png")
    if (!(Test-Path -LiteralPath .\Interop.UIA.dll)) { .\Import.ps1 }
    $exe = Join-Path $dir 'ViewerRender.exe'
    $framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
    $refs = 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' |
        ForEach-Object { "/reference:$framework\WPF\$_.dll" }
    $options = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/utf8output',
        '/main:ViewerRender','/define:DESKTOP_SERVER','/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',
        '/reference:System.Xaml.dll','/link:Interop.UIA.dll') + $refs +
        @("/out:$exe",'*.cs','.\tests\ViewerRender.cs')
    & .\tools\Invoke-QuietCompiler.ps1 -Compiler "$framework\csc.exe" -CompilerArguments $options
    if ($LASTEXITCODE) { throw 'Failed to compile the isolated viewer render test.' }

    $hostProcess = Start-Process -FilePath $exe -WorkingDirectory $dir -WindowStyle Hidden -PassThru
    try {
        $null = $hostProcess.Handle
        if (!$hostProcess.WaitForExit(20000)) {
            $hostProcess.Kill()
            throw 'Viewer render test timed out.'
        }
        Get-Content -LiteralPath "$dir\viewer.log" -Encoding UTF8
        if ($hostProcess.ExitCode) { throw "Viewer render test failed ($($hostProcess.ExitCode))." }
        foreach ($name in 'empty','click','history','latest') {
            if (!(Test-Path -LiteralPath "$dir\$name.png" -PathType Leaf)) { throw "Missing $name.png" }
        }
    } finally { $hostProcess.Dispose() }
} finally { Pop-Location }
