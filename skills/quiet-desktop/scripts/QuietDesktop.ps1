#requires -Version 5.1
# One private stdio connection per invocation. No client config or listener.
[CmdletBinding(DefaultParameterSetName='Check', PositionalBinding=$false)]
param(
    [Parameter(ParameterSetName='Check')][switch]$Check,
    [Parameter(ParameterSetName='Demo',Mandatory)][switch]$Demo,
    [Parameter(ParameterSetName='Viewer',Mandatory)][switch]$Viewer,
    [Parameter(ParameterSetName='Session',Mandatory)][switch]$Session,
    [Parameter(ParameterSetName='Run',Mandatory)][scriptblock]$Run,
    [Parameter(ParameterSetName='Session')][Parameter(ParameterSetName='Run')]
    [switch]$AllowPickerAndClose
)
$ErrorActionPreference = 'Stop'
$expectedHash = '679713AF8E456A5728CB5EDE73BAFD32192C89452F408CF8E222932876BB61DF'
$exe = [IO.Path]::Combine($PSScriptRoot, 'QuietDesktop.exe')
if (![Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Platform -ne 'Win32NT') {
    throw 'This skill requires a local Windows x64 desktop.'
}
if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or
    (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash -cne $expectedHash) {
    throw 'Missing or mismatched QuietDesktop.exe. Restore the complete skill from a trusted source.'
}

if ($Viewer) {
    $info = [Diagnostics.ProcessStartInfo]::new($exe, '--viewer')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $viewerProcess = [Diagnostics.Process]::Start($info)
    $viewerProcess.Dispose()
    return
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$connection = @{ sequence = 0; active = $false; failed = $false }
function Send-QuietRpc([string]$Method, [hashtable]$Params, [switch]$Notify) {
    if ($connection.failed) { throw 'Disconnected. Do not retry input.' }
    $request = @{ jsonrpc='2.0'; method=$Method; params=$Params }
    if (!$Notify) { $connection.sequence++; $request.id = $connection.sequence }
    $wire = $utf8.GetBytes((ConvertTo-Json -InputObject $request -Depth 24 -Compress) + "`n")
    if ($wire.Length -gt 65536) { throw 'Request exceeds 64 KiB.' }
    # A transport failure can leave an input in flight. Never replay a request.
    $connection.failed = $true
    $server.StandardInput.BaseStream.Write($wire, 0, $wire.Length)
    $server.StandardInput.BaseStream.Flush()
    if (!$Notify) {
        $line = $server.StandardOutput.ReadLineAsync()
        if (!$line.Wait(20000) -or !$line.Result) { throw 'Timeout or disconnect. Input may have been sent. Do not repeat.' }
        $reply = ConvertFrom-Json -InputObject $line.Result
        if ($reply.id -ne $request.id -or $reply.error -or !$reply.result) {
            throw 'Invalid reply. Input may have been sent. Do not repeat.'
        }
        $reply.result
    }
    $connection.failed = $false
}

function Invoke-QuietTool([string]$Tool, $Arguments = @{}, [string]$Png) {
    if ($Tool -cnotin $toolNames) { throw 'Unknown quiet-desktop tool.' }
    if ($Tool -ceq 'desktop_start') {
        # Do not pass extra properties, program paths or approval flags.
        $mode = $Arguments.mode
        $keys = if ($Arguments -is [Collections.IDictionary]) { $Arguments.Keys } else { $Arguments.PSObject.Properties.Name }
        if (@($keys).Count -ne 1 -or $mode -isnot [string] -or $mode -cnotin 'demo','charmap','pick') {
            throw 'Use only mode=demo, charmap or pick.'
        }
        if ($mode -ceq 'pick' -and !$AllowPickerAndClose) {
            throw 'Get consent for the local picker and closing the test app first. Requires -AllowPickerAndClose.'
        }
        $Arguments = @{mode=$mode}
    }
    if ($Tool -ceq 'desktop_screenshot') {
        if ($Png -notmatch '^[a-z]:[\\/][^:]+\.png$') { throw 'Provide a new absolute local .png path.' }
        $Png = [IO.Path]::GetFullPath($Png)
        if ([IO.File]::Exists($Png)) { throw 'Screenshot destination exists.' }
    } elseif ($Png) { throw 'Only desktop_screenshot accepts a PNG path.' }

    $reply = Send-QuietRpc 'tools/call' @{name=$Tool; arguments=$Arguments}
    $item = $reply.content[0]
    if ($reply.isError) { throw $item.text }
    if ($Tool -ceq 'desktop_screenshot' -and $item.type -eq 'image' -and $item.mimeType -eq 'image/png') {
        $bytes = [Convert]::FromBase64String($item.data)
        $file = [IO.File]::Open($Png, 'CreateNew', 'Write', 'None')
        try { $file.Write($bytes, 0, $bytes.Length) } finally { $file.Dispose() }
        return [pscustomobject]@{imageAvailable=$true; png=$Png; bytes=$bytes.Length}
    }
    if ($item.type -ne 'text') { throw 'Unexpected response type.' }
    # Wrap arrays to preserve [] and single-window lists in Windows PowerShell.
    $data = (ConvertFrom-Json -InputObject ('{"value":' + $item.text + '}')).value
    if ($Tool -ceq 'desktop_start') { $connection.active = $true }
    if ($Tool -ceq 'desktop_stop') { $connection.active = $false }
    return ,$data
}

function Get-QuietIdle {
    $state = Invoke-QuietTool desktop_status
    if ($state.mode -ne 'idle' -or $state.pid -ne 0 -or $state.ready -or $state.isolated) {
        throw 'Expected an idle desktop.'
    }
    $state
}

function Start-QuietTask([ValidateSet('demo','charmap','pick')][string]$Mode) {
    $state = Invoke-QuietTool desktop_start @{mode=$Mode}
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($Mode -eq 'pick' -and $state.mode -eq 'pick' -and !$state.ready -and !$state.paused -and
           $state.pid -eq 0 -and $state.status -eq '等待用户在本机选择并批准程序。' -and $wait.Elapsed.TotalSeconds -lt 120) {
        Start-Sleep -Milliseconds 500
        $state = Invoke-QuietTool desktop_status
    }
    if ($state.mode -cne $Mode -or !$state.ready -or !$state.isolated -or $state.paused -or $state.pid -le 0) {
        throw "Desktop unavailable: $($state.status)"
    }
    for ($i = 0; $i -lt 50; $i++) {
        $windows = Invoke-QuietTool list_windows
        if ($windows.Count -and $windows.enabled -contains $true) {
            if (@($windows | Where-Object { $_.pid -ne $state.pid }).Count) { throw 'Unexpected window owner.' }
            return [pscustomobject]@{state=$state; windows=$windows}
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'No enabled window in the isolated process.'
}

function Test-QuietDemo {
    $task = Start-QuietTask demo
    if ($task.windows.Count -ne 1) { throw 'Unexpected demo windows.' }
    $window = $task.windows[0].window
    $page = Invoke-QuietTool inspect_window @{window=$window}
    $edit = @($page.items | Where-Object id -eq 'input')
    $button = @($page.items | Where-Object id -eq 'counter')
    if ($edit.Count -ne 1 -or $button.Count -ne 1 -or !$edit[0].xy -or !$button[0].xy) { throw 'Demo controls missing.' }
    # Fixed drag track belongs only to the built-in ChildSurface fixture.
    $steps = @(
        @{action='type'; x=$edit[0].xy[0]; y=$edit[0].xy[1]; text='QuietControl 42'}
        @{action='click'; x=$button[0].xy[0]; y=$button[0].xy[1]; expectName='已点击 1 次'}
        @{action='drag'; x=120; y=285; endX=475; endY=285; expectName='PASS'}
    )
    $result = Invoke-QuietTool desktop_plan @{window=$window; view=$page.view; steps=$steps; readback=$true; resultsOnly=$true}
    if (!$result.ok -or $result.completed -ne 3) { throw 'Demo plan incomplete. Do not repeat.' }
    $final = Invoke-QuietTool inspect_window @{window=$window}
    if ($final.items.name -cnotcontains 'PASS' -or $final.items.state -cnotcontains 'QuietControl 42' -or
        $final.items.name -cnotcontains '已点击 1 次') { throw 'Demo readback failed.' }
    @{mode='demo'; pid=$task.state.pid; isolated=$true; completed=$result.completed; readback='PASS'}
}

function Write-QuietLine($Value) {
    $writer.WriteLine((ConvertTo-Json -Depth 24 -Compress -InputObject $Value))
}

$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = $exe
$info.WorkingDirectory = $PSScriptRoot
$info.Arguments = '--mcp-desktop --interactive'
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardInput = $true
$info.RedirectStandardOutput = $true
$info.StandardOutputEncoding = $utf8
$server = [Diagnostics.Process]::Start($info)
try {
    $init = Send-QuietRpc initialize @{
        protocolVersion='2025-06-18'; capabilities=@{}; clientInfo=@{name='quiet-desktop-skill';version='1'}
    }
    if ($init.serverInfo.name -cne 'quiet-desktop') { throw 'Unexpected server.' }
    Send-QuietRpc notifications/initialized @{} -Notify
    $toolNames = (Send-QuietRpc tools/list @{}).tools.name
    if ($toolNames.Count -ne 10 -or 'desktop_start' -cnotin $toolNames -or 'desktop_stop' -cnotin $toolNames) {
        throw 'Interactive desktop tools unavailable.'
    }
    $hello = @{ok=$true; server=$init.serverInfo; tools=$toolNames; state=(Get-QuietIdle)}
    if ($Run) { & $Run }
    else {
        # ConPTY and redirected pipes can have different encodings. Use the
        # console's own reader/writer without changing any shared code page.
        if ([Console]::IsOutputRedirected) {
            $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
            $writer.AutoFlush = $true
        } else { $writer = [Console]::Out }
        if ($Demo) {
            $hello.demo = Test-QuietDemo
            $null = Invoke-QuietTool desktop_stop
            $hello.state = Get-QuietIdle
        }
        Write-QuietLine $hello
        if ($Session) {
            $reader = if ([Console]::IsInputRedirected) {
                [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
            } else { [Console]::In }
            while ($null -ne ($line = $reader.ReadLine())) {
                if ($line -ceq 'exit') { break }
                try {
                    $request = ConvertFrom-Json -InputObject $line
                    if ($request.tool -isnot [string]) { throw 'Expected a JSON object with a tool name.' }
                    $parameters = if ($null -eq $request.args) { @{} } else { $request.args }
                    if ($parameters -isnot [Collections.IDictionary] -and $parameters -isnot [pscustomobject]) {
                        throw 'Expected an args object.'
                    }
                    $result = Invoke-QuietTool $request.tool $parameters $request.png
                    Write-QuietLine @{ok=$true;result=$result}
                } catch {
                    Write-QuietLine @{ok=$false;error=$_.Exception.Message}
                    if ($connection.failed) { throw }
                }
            }
        }
    }
} finally {
    try {
        if ($connection.active -and !$connection.failed -and !$server.HasExited) {
            $null = Invoke-QuietTool desktop_stop
            $null = Get-QuietIdle
        }
    } finally {
        try {
            $server.StandardInput.Close()
            if (!$server.WaitForExit(4500)) {
                $server.Kill()
                throw 'Desktop service did not exit cleanly. Check results before further input.'
            }
            if ($server.ExitCode -ne 0) { throw "Desktop service exited with code $($server.ExitCode)." }
        } finally { $server.Dispose() }
    }
}
