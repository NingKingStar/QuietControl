$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
    $refs = 'WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' | ForEach-Object { "/reference:$framework\WPF\$_.dll" }
    if (!(Test-Path .\Interop.UIA.dll)) { .\Import.ps1 }
    & "$framework\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /reference:System.Xaml.dll /reference:Interop.UIA.dll @refs /out:QuietControl.exe *.cs
    if ($LASTEXITCODE) { throw 'Build failed' }
    # Different image name so older --app QuietControl servers cannot see
    # the interactive desktop's local approval panel.
    Copy-Item -LiteralPath .\QuietControl.exe -Destination .\QuietDesktop.exe -Force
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
