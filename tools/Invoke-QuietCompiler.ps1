#requires -Version 5.1
# Local developer entry point only. Trusted compilers and projects retain
# normal access to files, network and the caller's environment.
param(
    [Parameter(Mandatory)][string]$Compiler,
    [AllowEmptyCollection()][string[]]$CompilerArguments = @(),
    [ValidateRange(1,86400)][int]$TimeoutSeconds = 600
)
$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Compiler
if ($file.PSProvider.Name -ne 'FileSystem' -or $file.PSIsContainer -or
    $file.Name -notin @('csc.exe','rustc.exe','cargo.exe') -or
    $file.FullName.StartsWith('\\') -or [IO.DriveInfo]::new($file.Directory.Root.FullName).DriveType -ne 'Fixed') {
    throw 'Specify a local csc.exe, rustc.exe or cargo.exe on a fixed disk.'
}
if ($PWD.Provider.Name -ne 'FileSystem') { throw 'Run from a file system directory.' }
if (-not ('QuietCompiler' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'QuietCompiler.cs')
}
$build = [QuietCompiler]::Start($file.FullName,$CompilerArguments,$PWD.ProviderPath,$TimeoutSeconds)
try {
    Write-Verbose "Compiler PID $($build.Pid)"
    while (-not $build.Poll()) { $build.ReadBatch() }
    if ($build.TimedOut) { Write-Output 'Compiler timed out. Its job was stopped.' }
    $code = $build.ExitCode
} finally {
    $build.Dispose()
}
exit $code
