#requires -Version 5.1
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Test-Path -LiteralPath .\Interop.UIA.dll)) { .\Import.ps1 }
    $dir = Join-Path $PSScriptRoot ('bin\guards-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $exe = Join-Path $dir 'DesktopGuardTests.exe'
    $log = Join-Path $dir 'guards.log'
    $dll = Join-Path $dir 'Interop.UIA.dll'
    Copy-Item -LiteralPath .\Interop.UIA.dll -Destination $dll
    & .\tests\build-host.ps1 -Main DesktopGuardTests -Directory $dir
    $proc = Start-Process -FilePath $exe -WorkingDirectory $dir -WindowStyle Hidden -PassThru
    try {
        # Retain the handle so Windows PowerShell can read the exit code after a timed wait.
        $null = $proc.Handle
        if (!$proc.WaitForExit(30000)) {
            $proc.Kill()
            $proc.WaitForExit(3000) | Out-Null
            throw "Desktop guard test timed out. See $dir"
        }
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Encoding UTF8 }
        if ($proc.ExitCode -ne 0) { throw "Desktop guard tests exited with code $($proc.ExitCode). See $dir" }
        if (!(Test-Path -LiteralPath $log)) { throw 'Missing test log' }
    } finally { $proc.Dispose() }
    Remove-Item -LiteralPath $exe,$log,$dll
    [IO.Directory]::Delete($dir)
} finally { Pop-Location }
