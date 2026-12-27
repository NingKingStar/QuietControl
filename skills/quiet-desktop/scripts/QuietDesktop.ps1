#requires -Version 5.1
# One private stdio connection per invocation. No client config or listener.
[CmdletBinding(DefaultParameterSetName='Check', PositionalBinding=$false)]
param(
    [Parameter(ParameterSetName='Check')][switch]$Check,
    [Parameter(ParameterSetName='Demo',Mandatory)][switch]$Demo,
    [Parameter(ParameterSetName='Viewer',Mandatory)][switch]$Viewer,
    [Parameter(ParameterSetName='AllowProject',Mandatory)][ValidateNotNullOrEmpty()][string]$AllowProject,
    [Parameter(ParameterSetName='TrustFolder',Mandatory)][ValidateNotNullOrEmpty()][string]$TrustFolder,
    [Parameter(ParameterSetName='TrustLocal',Mandatory)][switch]$TrustLocalApps,
    [Parameter(ParameterSetName='Revoke',Mandatory)][switch]$RevokeTrust,
    [Parameter(ParameterSetName='Session',Mandatory)][switch]$Session,
    [Parameter(ParameterSetName='Run',Mandatory)][scriptblock]$Run,
    [Parameter(ParameterSetName='Session')][Parameter(ParameterSetName='Run')]
    [switch]$AllowPickerAndClose
)
$ErrorActionPreference = 'Stop'
$expectedHash = '998FCF3544D7283A9DB2A1812DF8816F7D78ED864FE0C435669E7EC35BC7212A'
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
function Resolve-QuietLocalPath($Value, [switch]$Folder) {
    # Reject UNC, device paths, streams, quotes, command lines and path traversal.
    # The service also checks the grant and actual filesystem objects at launch.
    if ($Value -isnot [string] -or $Value.Length -gt 259 -or
        $Value -cnotmatch '\A[A-Za-z]:[\\/][^:<>"|?*\x00-\x1f]*\z') {
        throw 'Use a full path on a fixed local drive, without arguments.'
    }
    $local = $Value.Replace('/', '\')
    if ($local -match '\\\\|[. ](\\|$)') { throw 'Path contains an empty or invalid component.' }
    if ($Folder -and $local.Length -gt 3 -and $local.EndsWith('\')) {
        $local = $local.Substring(0, $local.Length - 1)
    }
    if ((!$Folder -and $local -notmatch '\.exe\z') -or [IO.Path]::GetFullPath($local) -cne $local -or
        [IO.DriveInfo]::new($local.Substring(0,3)).DriveType -ne [IO.DriveType]::Fixed) {
        throw 'Expected a local directory for trust or an absolute local .exe path for app or existing.'
    }
    $local
}

function New-QuietOutput {
    # Keep redirected JSON lines in UTF-8 without changing any shared code page.
    if (![Console]::IsOutputRedirected) { return [Console]::Out }
    $stream = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
    $stream.AutoFlush = $true
    $stream
}

# Only a separate, explicit invocation can configure trust. Never expose these
# commands through the JSON session or turn a failed desktop_start into a grant.
if ($AllowProject -or $TrustFolder -or $TrustLocalApps -or $RevokeTrust) {
    $folder = $null
    if ($AllowProject -or $TrustFolder) {
        $scope = 'folder'
        if ($AllowProject) {
            $flag = '--allow-project'
            $folder = Resolve-QuietLocalPath $AllowProject -Folder
            if ($folder.Length -eq 3) { throw 'A drive root cannot be a project.' }
            # Older local launch grants stay local. Never turn a project grant
            # into a machine-wide launch grant, or infer control of live windows.
            $before = & $PSCommandPath -Run { $hello.state }
            if ($before.existingProjects -isnot [array]) { throw 'A project-aware service is required.' }
            if ($before.autoLaunch.scope -ceq 'local') { $scope = 'local' }
        } else {
            $flag = '--trust-folder'
            $folder = Resolve-QuietLocalPath $TrustFolder -Folder
        }
        # No embedded quotes are allowed. Double the trailing slash of a drive
        # root before its closing quote, per Windows argv parsing rules.
        $quoted = if ($folder.EndsWith('\')) { $folder + '\' } else { $folder }
        $command = $flag + ' "' + $quoted + '"'
    } elseif ($TrustLocalApps) {
        $scope = 'local'
        $command = '--trust-local'
    } else {
        $scope = 'none'
        $command = '--revoke-trust'
    }
    $info = [Diagnostics.ProcessStartInfo]::new($exe, $command)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WorkingDirectory = $PSScriptRoot
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $process = [Diagnostics.Process]::Start($info)
    try {
        $out = $process.StandardOutput.ReadToEndAsync()
        $err = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(20000)) {
            $process.Kill()
            throw 'Trust command timed out. Verify the current scope with -Check before proceeding.'
        }
        if ($process.ExitCode -ne 0) { throw "Trust command failed ($($process.ExitCode)). $($err.Result)" }
        $line = $out.Result.TrimEnd("`r","`n")
        if ($line -notmatch '\A\{[^\r\n]*\}\z') { throw 'Expected a single trust result.' }
        $result = ConvertFrom-Json -InputObject $line
        if ($result.scope -isnot [string] -or $result.scope -cne $scope -or
            $result.enabled -isnot [bool] -or $result.enabled -ne ($scope -ne 'none')) {
            throw 'Trust command returned an unexpected scope. Verify with -Check.'
        }
        if ($AllowProject) {
            # The command returns launch policy only. Read the independent
            # existing-window permission from a fresh idle status.
            $after = & $PSCommandPath -Run { $hello.state }
            if ($after.existingProjects -isnot [array] -or $after.existingProjects -notcontains $folder -or
                $after.autoLaunch.scope -cne $scope -or !$true.Equals($after.autoLaunch.enabled)) {
                throw 'Unexpected project permissions. Verify with -Check.'
            }
            if ($scope -ceq 'folder') {
                $projects = $result.projects
                if ($projects -isnot [array] -or !$projects.Count -or $result.folder -isnot [string] -or
                    $projects[0] -cne $result.folder -or $projects -notcontains $folder -or
                    @($projects | Where-Object { $_ -isnot [string] }).Count) {
                    throw 'Unexpected project list. Verify with -Check.'
                }
            }
        } elseif ($result.folder -cne $folder) {
            throw 'Trust command returned an unexpected folder. Verify with -Check.'
        }
        (New-QuietOutput).WriteLine($line)
    } finally { $process.Dispose() }
    return
}

$connection = @{ sequence = 0; active = $false; failed = $false; existingPid = $null }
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
    if ($null -ne $connection.existingPid -and $Tool -cnotin 'desktop_status','desktop_stop') {
        if ($connection.existingPid -le 0 -or $Tool -cnotin 'list_windows','inspect_window','desktop_plan') {
            throw 'Existing windows allow only verified control actions. No screenshots or coordinate input.'
        }
        if ($Tool -ceq 'desktop_plan') {
            $steps = $Arguments.steps
            if ($Arguments.window -isnot [string] -or !$Arguments.window -or
                $Arguments.view -isnot [string] -or !$Arguments.view -or
                $steps -isnot [Collections.IList] -or $steps.Count -lt 1 -or $steps.Count -gt 8) {
                throw 'Existing windows require window, view and 1 to 8 control steps.'
            }
            foreach ($step in $steps) {
                $fields = if ($step -is [Collections.IDictionary]) { $step.Keys } else { $step.PSObject.Properties.Name }
                $count = if ($step.action -ceq '选中') { 2 } else { 3 }
                if ($step.token -isnot [string] -or !$step.token -or $step.action -isnot [string] -or
                    $step.action -cnotin '点击','写入','选中','切换' -or @($fields).Count -ne $count -or
                    ($step.action -ceq '点击' -and ($step.expectName -isnot [string] -or [string]::IsNullOrWhiteSpace($step.expectName))) -or
                    ($step.action -ceq '写入' -and $step.text -isnot [string]) -or
                    ($step.action -ceq '切换' -and ($step.expectState -isnot [string] -or $step.expectState -cnotin 'ToggleState_On','ToggleState_Off'))) {
                    throw 'Use a token and its matching control action from the latest inspect_window page.'
                }
            }
        }
    }
    if ($Tool -ceq 'desktop_start') {
        # No mode accepts argv, cwd or approval flags. Only existing takes a PID.
        $mode = $Arguments.mode
        $keys = if ($Arguments -is [Collections.IDictionary]) { $Arguments.Keys } else { $Arguments.PSObject.Properties.Name }
        if ($mode -isnot [string] -or $mode -cnotin 'demo','charmap','pick','app','existing' -or 'mode' -cnotin $keys) {
            throw 'Use mode=demo, charmap, pick, app or existing.'
        }
        if ($mode -ceq 'existing') {
            $targetId = $Arguments.pid
            if (@($keys).Count -ne 3 -or 'path' -cnotin $keys -or 'pid' -cnotin $keys -or
                ($targetId -isnot [int] -and $targetId -isnot [long]) -or $targetId -lt 1 -or $targetId -gt [int]::MaxValue) {
                throw 'existing requires exactly mode, path and a positive integer pid.'
            }
            $Arguments = @{mode=$mode; path=(Resolve-QuietLocalPath $Arguments.path); pid=[int]$targetId}
        } elseif ($mode -ceq 'app') {
            if (@($keys).Count -ne 2 -or 'path' -cnotin $keys) { throw 'app requires exactly mode and path.' }
            $Arguments = @{mode=$mode; path=(Resolve-QuietLocalPath $Arguments.path)}
        } else {
            if (@($keys).Count -ne 1) { throw 'This mode accepts only mode.' }
            if ($mode -ceq 'pick' -and !$AllowPickerAndClose) {
                throw 'Get consent for the local picker and closing the test app first. Requires -AllowPickerAndClose.'
            }
            $Arguments = @{mode=$mode}
        }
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
    if ($Tool -ceq 'desktop_start') {
        $connection.active = $true
        if ($mode -ceq 'existing') { $connection.existingPid = 0 }
        if ($mode -cin 'app','existing' -and ($data.mode -cne $mode -or
            ![string]::Equals($data.path, $Arguments.path, [StringComparison]::OrdinalIgnoreCase))) {
            throw 'Unexpected application path. Check desktop_status before taking further action.'
        }
        if ($mode -ceq 'existing') {
            if (!$true.Equals($data.ready) -or !$false.Equals($data.isolated) -or !$false.Equals($data.paused) -or
                ($data.pid -isnot [int] -and $data.pid -isnot [long]) -or $data.pid -ne $Arguments.pid) {
                throw 'Could not verify the specified background process. Check desktop_status.'
            }
            $connection.existingPid = $Arguments.pid
        }
    }
    if ($Tool -ceq 'desktop_stop') {
        $connection.active = $false
        $connection.existingPid = $null
    }
    if ($Tool -ceq 'list_windows' -and $connection.existingPid) {
        if (@($data | Where-Object { $_.pid -ne $connection.existingPid }).Count) {
            $connection.existingPid = 0
            throw 'Unexpected window owner. Detach from the existing process.'
        }
    }
    return ,$data
}

function Get-QuietIdle {
    $state = Invoke-QuietTool desktop_status
    if ($state.mode -ne 'idle' -or $state.pid -ne 0 -or $state.ready -or $state.isolated) {
        throw 'Expected an idle desktop.'
    }
    $state
}

function Start-QuietTask {
    [CmdletBinding(PositionalBinding=$false)]
    param([Parameter(Position=0)]$Mode, $Path, $ProcessId)
    $launch = @{mode=$Mode}
    if ($PSBoundParameters.ContainsKey('Path')) { $launch.path = $Path }
    if ($PSBoundParameters.ContainsKey('ProcessId')) { $launch.pid = $ProcessId }
    $state = Invoke-QuietTool desktop_start $launch
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($Mode -eq 'pick' -and $state.mode -eq 'pick' -and !$state.ready -and !$state.paused -and
           $state.pid -eq 0 -and $state.status -eq '等待用户在本机选择并批准程序。' -and $wait.Elapsed.TotalSeconds -lt 120) {
        Start-Sleep -Milliseconds 500
        $state = Invoke-QuietTool desktop_status
    }
    $expectIsolation = $Mode -cne 'existing'
    if ($state.mode -cne $Mode -or !$true.Equals($state.ready) -or !$expectIsolation.Equals($state.isolated) -or
        !$false.Equals($state.paused) -or $state.pid -le 0) {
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
    throw 'No enabled window in the requested process.'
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
    # -Run normally returns PowerShell objects. Opt into UTF-8 output for a pipe.
    if ($Run) { $writer = New-QuietOutput }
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
        $writer = New-QuietOutput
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
                    if ($line -notmatch '^\s*\{') { throw 'Expected a JSON request object.' }
                    $request = ConvertFrom-Json -InputObject $line
                    if ($request.tool -isnot [string]) { throw 'Expected a JSON object with a tool name.' }
                    if ($request.tool -ceq 'desktop_start' -and
                        @($request.PSObject.Properties.Name | Where-Object { $_ -cnotin 'tool','args' }).Count) {
                        throw 'desktop_start expects only tool and args.'
                    }
                    $parameters = $request.args
                    if ($null -eq $parameters) { $parameters = @{} }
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
