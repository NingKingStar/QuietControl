#requires -Version 5.1
# Only the menu's confirmed action or an explicit -Register writes client settings.
[CmdletBinding(PositionalBinding=$false)]
param(
    [ValidateSet('Check','Menu','Codex','ClaudeCode','VSCode','Cursor','OpenCode','CodeBuddy','Json','Toml')]
    [string]$Client='Check',
    [switch]$Register
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if ($Register -and $Client -notin 'Codex','ClaudeCode') { throw '仅可为 Codex 或 ClaudeCode 注册。' }
$exe = Join-Path $PSScriptRoot 'QuietDesktop.exe'
$flags = @('--mcp-desktop','--interactive')
$name = 'quiet-desktop'
$utf8 = [Text.UTF8Encoding]::new($false)

function Test-DesktopServer {
    if (![IO.File]::Exists($exe)) { throw "缺少文件，请完整解压安装包。$exe" }
    $p = [Diagnostics.Process]::new()
    $p.StartInfo = [Diagnostics.ProcessStartInfo]::new($exe, ($flags -join ' '))
    $p.StartInfo.UseShellExecute = $false
    $p.StartInfo.CreateNoWindow = $true
    $p.StartInfo.RedirectStandardInput = $true
    $p.StartInfo.RedirectStandardOutput = $true
    $p.StartInfo.StandardOutputEncoding = $utf8
    $started = $false
    try {
        $started = $p.Start()
        $output = $p.StandardOutput.ReadToEndAsync()
        $p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"quiet-setup","version":"1"}}}')
        $p.StandardInput.WriteLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')
        $p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}')
        $p.StandardInput.WriteLine('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"desktop_status","arguments":{}}}')
        $p.StandardInput.Close()
        if (!$p.WaitForExit(10000) -or !$output.Wait(2000)) { throw '本地服务启动超时。' }
        if ($p.ExitCode -ne 0) { throw "本地服务退出码 $($p.ExitCode)" }
        $replies = @($output.Result.Trim() -split '\r?\n' | ForEach-Object { $_ | ConvertFrom-Json })
        if (($replies.id -join ',') -ne '1,2,3') { throw 'MCP 服务响应异常。' }
        $info = $replies[0].result.serverInfo
        $tools = @($replies[1].result.tools.name)
        $expected = @('desktop_status','desktop_start','desktop_stop','list_windows','inspect_window',
            'desktop_screenshot','desktop_click','desktop_type','desktop_drag','desktop_plan')
        if ($info.name -ne $name -or !$info.version -or (Compare-Object $expected $tools)) {
            throw '未发现预期的后台工具，请检查版本和启动参数。'
        }
        $s = $replies[2].result.content[0].text | ConvertFrom-Json
        $launch = $replies[1].result.tools | Where-Object name -eq 'desktop_start'
        if ($launch.inputSchema.properties.mode.enum -notcontains 'app' -or
            $launch.inputSchema.properties.mode.enum -notcontains 'existing' -or
            $s.existingProjects -isnot [array] -or !$s.consent) {
            throw '服务缺少项目授权或已有窗口支持，请核实 QuietDesktop.exe 版本。'
        }
        if ($replies[2].result.isError -or $s.mode -ne 'idle' -or $s.pid -ne 0 -or
            $s.ready -ne $false -or $s.isolated -ne $false -or $s.paused -ne $false) {
            throw '服务未正常进入空闲状态。'
        }
        return $info.version
    } finally {
        if ($started -and !$p.HasExited) { $p.Kill(); $p.WaitForExit(2000) | Out-Null }
        $p.Dispose()
    }
}

function Register-DesktopClient {
    $tool = if ($Client -eq 'Codex') { 'codex' } else { 'claude' }
    # Resolve a native CLI or its npm PowerShell shim. Avoid cmd.exe string expansion.
    $cli = Get-Command -Name $tool -CommandType Application,ExternalScript -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -match '\.(exe|ps1)$' -and [IO.Path]::GetDirectoryName($_.Source) -ne $PSScriptRoot } |
        Select-Object -First 1
    if (!$cli) { throw "找不到 $tool.exe 或 $tool.ps1。请先安装客户端命令行，或使用手动配置。" }
    if ($Client -eq 'Codex') {
        # Repeated codex mcp add replaces disabled flags and user settings.
        $saved = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $existing = (& $cli.Source mcp get $name --json 2>&1 | Out-String).Trim()
            $code = $LASTEXITCODE
        } finally { $ErrorActionPreference = $saved }
        if ($code -eq 0) { throw 'Codex 已有 quiet-desktop 配置，已保留原设置。' }
        if ($code -ne 1 -or $existing -notmatch "No MCP server named 'quiet-desktop' found\.") {
            throw '无法确认 Codex 中是否有同名配置，已停止。'
        }
        $arguments = @('mcp','add',$name,'--',$exe) + $flags
    } else {
        # Claude Code refuses an existing user-scoped entry. "get" would start it.
        $arguments = @('mcp','add','--transport','stdio','--scope','user',$name,'--',$exe) + $flags
    }
    # Splat the separator too, so npm's PowerShell shims receive a literal "--".
    & $cli.Source @arguments
    if ($LASTEXITCODE -ne 0) { throw '注册未完成，请在客户端检查同名配置或管理策略。' }
    Write-Output '已注册。请在新对话检查 quiet-desktop 的工具权限，首次启动时只需在对话里确认自动识别的项目。'
}

$version = Test-DesktopServer
if ($Client -in 'Check','Menu') {
    Write-Output "本机自检通过  $name $version  |  10 个工具  |  idle"
    Write-Output '检查未启动目标应用。请在固定目录使用，注册后不要移动或删除。'
    if ($Client -eq 'Check') { return }
    Write-Output '1 Codex CLI    2 Claude Code    3 VS Code    4 Cursor    5 通用 MCP JSON    6 Codex TOML    7 OpenCode v2'
    Write-Output '8 观看直播    0 退出'
    $choice = Read-Host '请选择'
    if ($choice -eq '0') { return }
    if ($choice -eq '8') {
        $info = [Diagnostics.ProcessStartInfo]::new($exe, '--viewer')
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $viewerProcess = [Diagnostics.Process]::Start($info)
        $viewerProcess.Dispose()
        return
    }
    if ($choice -notmatch '^[1-7]$') { throw '选择无效。' }
    $Client = @('Codex','ClaudeCode','VSCode','Cursor','Json','Toml','OpenCode')[[int]$choice - 1]
    if ($Client -in 'Codex','ClaudeCode') {
        Write-Output "将用 $Client 的命令行注册当前用户的本地服务 $exe"
        Write-Output '服务以当前用户身份运行，窗口内容和截图可能传给模型。'
        if ((Read-Host '输入 Y 确认注册，其他输入取消') -ne 'Y') { return }
        $Register = $true
    } else {
        Write-Output '将以下条目合并到客户端配置，保留原有配置。'
    }
}
if ($Register) { Register-DesktopClient; return }
if ($Client -in 'Codex','Toml') {
    Write-Output "[mcp_servers.$name]"
    Write-Output ('command = ' + (ConvertTo-Json -InputObject $exe -Compress))
    Write-Output 'args = ["--mcp-desktop", "--interactive"]'
} elseif ($Client -eq 'OpenCode') {
    # OpenCode v2 nests local servers under mcp.servers.
    $entry = [ordered]@{type='local'; command=(@($exe) + $flags)}
    @{mcp=@{servers=@{$name=$entry}}} | ConvertTo-Json -Depth 6
} else {
    $entry = [ordered]@{command=$exe; args=$flags}
    if ($Client -eq 'VSCode') {
        $entry.type = 'stdio'
        $config = @{servers=@{$name=$entry}}
    } else {
        if ($Client -eq 'CodeBuddy') { $entry.type = 'stdio' }
        $config = @{mcpServers=@{$name=$entry}}
    }
    $config | ConvertTo-Json -Depth 5
}
