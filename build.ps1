param([ValidateNotNullOrEmpty()][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$out = $PSScriptRoot
if ($OutputDirectory) {
    $out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
    if (Test-Path -LiteralPath $out) { throw 'Choose a new build output directory.' }
    [IO.Directory]::CreateDirectory($out) | Out-Null
}
Push-Location $PSScriptRoot
try {
    $framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
    $refs = 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' | ForEach-Object { "/reference:$framework\WPF\$_.dll" }
    if (!(Test-Path .\Interop.UIA.dll)) { .\Import.ps1 }
    $compilerArgs = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/utf8output',
        '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',
        '/reference:System.Xaml.dll') + $refs
    # A distinct entry point protects desktop clients even if they omit args
    # or rename the executable. Keep the older UIA server's image name separate.
    foreach ($image in 'QuietControl','QuietDesktop') {
        $options = $compilerArgs + @("/out:$out\$image.exe",'*.cs')
        # Embed the used COM interfaces so portable users can move just the EXE.
        if ($image -eq 'QuietDesktop') { $options += @('/define:DESKTOP_SERVER','/link:Interop.UIA.dll') }
        else { $options += '/reference:Interop.UIA.dll' }
        & .\tools\Invoke-QuietCompiler.ps1 -Compiler "$framework\csc.exe" -CompilerArguments $options
        if ($LASTEXITCODE) { throw "Build failed for $image" }
    }
    if ($OutputDirectory) {
        Copy-Item -LiteralPath .\Interop.UIA.dll -Destination $out
        return
    }
    # Keep existing local preferences when updating a checkout.
    $configPath = Join-Path $PSScriptRoot 'mcp.json'
    if (!(Test-Path -LiteralPath $configPath)) {
        $config = Get-Content -Raw -Encoding UTF8 -LiteralPath .\mcp.example.json | ConvertFrom-Json
        $config.mcpServers.'quiet-control'.command = Join-Path $PSScriptRoot 'QuietControl.exe'
        $json = $config | ConvertTo-Json -Depth 6
        [IO.File]::WriteAllText($configPath, $json, [Text.UTF8Encoding]::new($false))
    }
    $childPath = Join-Path $PSScriptRoot 'mcp.child.json'
    if (!(Test-Path -LiteralPath $childPath)) {
        $config = Get-Content -Raw -Encoding UTF8 -LiteralPath .\mcp.child.example.json | ConvertFrom-Json
        $config.mcpServers.'quiet-child'.command = Join-Path $PSScriptRoot 'QuietControl.exe'
        [IO.File]::WriteAllText($childPath, ($config | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    }
    $desktopPath = Join-Path $PSScriptRoot 'mcp.desktop.json'
    if (!(Test-Path -LiteralPath $desktopPath)) {
        $config = Get-Content -Raw -Encoding UTF8 -LiteralPath .\mcp.desktop.example.json | ConvertFrom-Json
        $config.mcpServers.'quiet-desktop'.command = Join-Path $PSScriptRoot 'QuietDesktop.exe'
        [IO.File]::WriteAllText($desktopPath, ($config | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    }
} finally { Pop-Location }
