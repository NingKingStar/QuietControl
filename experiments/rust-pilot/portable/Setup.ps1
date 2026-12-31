#requires -Version 5.1
[CmdletBinding()]
param([ValidateSet('Check','Menu','Json','Toml')][string]$Client='Check')
$ErrorActionPreference='Stop'
if($PSVersionTable.PSEdition -eq 'Desktop'){
    # Keep the inbox hash command even under a PowerShell 7 parent process.
    Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1" -Scope Local
}
$utf8=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=$utf8
if(![Environment]::Is64BitOperatingSystem){throw '需要 Windows x64。'}
$entries=[ordered]@{
    'quiet-desktop'=[ordered]@{command=(Join-Path $PSScriptRoot 'quiet-rust.exe');args=@('--mcp-desktop','--interactive','--project')}
    'quiet-web'=[ordered]@{command=(Join-Path $PSScriptRoot 'quiet-web.exe');args=@('--mcp-web')}
}
$hashes=Get-Content -LiteralPath "$PSScriptRoot\checksums.json" -Raw -Encoding UTF8 | ConvertFrom-Json
function Find-WebRuntime {
    $key='Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach($prefix in 'HKLM:\SOFTWARE\WOW6432Node','HKCU:\Software'){
        $v=Get-ItemPropertyValue -LiteralPath "$prefix\$key" -Name pv -ErrorAction SilentlyContinue
        $version=$null
        if([version]::TryParse([string]$v,[ref]$version) -and $version -gt [version]'0.0.0.0'){return $version.ToString()}
    }
}
foreach($file in 'quiet-view.exe','WebView2Loader.dll','MicrosoftEdgeWebview2Setup.exe'){
    if((Get-FileHash -LiteralPath "$PSScriptRoot\$file").Hash -ne $hashes.$file){throw "$file 校验失败。"}
}
$entriesToRemove=$false
foreach($name in $entries.Keys){
    $entry=$entries[$name]
    if((Get-FileHash -LiteralPath $entry.command -Algorithm SHA256).Hash -ne $hashes.$name){throw "$name 文件损坏或版本不一致。"}
    $proc=[Diagnostics.Process]::new()
    $proc.StartInfo=[Diagnostics.ProcessStartInfo]::new($entry.command,($entry.args -join ' '))
    $proc.StartInfo.UseShellExecute=$false
    $proc.StartInfo.CreateNoWindow=$true
    $proc.StartInfo.RedirectStandardInput=$true
    $proc.StartInfo.RedirectStandardOutput=$true
    $proc.StartInfo.StandardOutputEncoding=$utf8
    $started=$false
    try{
        $started=$proc.Start()
        $out=$proc.StandardOutput.ReadToEndAsync()
        $proc.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}')
        $proc.StandardInput.WriteLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')
        $proc.StandardInput.WriteLine('{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}')
        $status=if($name -eq 'quiet-desktop'){'desktop_status'}else{'web_status'}
        $proc.StandardInput.WriteLine('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"'+$status+'","arguments":{}}}')
        $proc.StandardInput.Close()
        if(!$proc.WaitForExit(10000) -or !$out.Wait(1000) -or $proc.ExitCode){throw "$name 未正常退出。"}
        $rows=@($out.Result.Trim() -split '\r?\n' | ForEach-Object {$_ | ConvertFrom-Json})
        if(($rows.id -join ',') -ne '1,2,3' -or $rows[0].result.serverInfo.name -ne $name -or $rows[2].result.isError){throw "$name 握手失败。"}
        $state=$rows[2].result.content[0].text | ConvertFrom-Json
        if($name -eq 'quiet-desktop'){
            if($state.mode -ne 'idle' -or $state.pid -ne 0 -or ($rows[1].result.tools | Where-Object { $_.name -ne 'desktop_scroll' } | Measure-Object).Count -ne 10 -or $rows[1].result.tools.Count -gt 11){throw '桌面自检失败。'}
        }else{
            if($state.active -or $state.privateStation -or $rows[1].result.tools.Count -ne 7){throw '浏览器自检失败。'}
            if(!$state.engine){$entriesToRemove=$true}
        }
        if($Client -in 'Menu','Check'){Write-Output "$name  $($rows[0].result.serverInfo.version)  就绪"}
    }finally{
        if($started -and !$proc.HasExited){$proc.Kill()}
        $proc.Dispose()
    }
}
$runtime=Find-WebRuntime
if(!$runtime -and $Client -eq 'Menu'){
    if((Read-Host '缺少 WebView2。现在联网运行微软安装程序吗？输入 Y 同意，回车跳过') -eq 'Y'){
        if($PSVersionTable.PSEdition -eq 'Desktop'){
            Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1" -Scope Local
        }
        $setup="$PSScriptRoot\MicrosoftEdgeWebview2Setup.exe"
        $sig=Get-AuthenticodeSignature -LiteralPath $setup
        if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*'){throw '无法验证微软签名。'}
        $install=Start-Process -FilePath $setup -ArgumentList '/install' -PassThru -Wait
        if($install.ExitCode){Write-Warning "安装程序返回 $($install.ExitCode)。"}
        $runtime=Find-WebRuntime
    }
}
if($entriesToRemove -or !$runtime){
    $entries.Remove('quiet-web')
    [Console]::Error.WriteLine('未检测到 WebView2 或渲染组件。仅启用桌面功能。')
}elseif($Client -in 'Menu','Check'){Write-Output "WebView2 $runtime 已找到。首次网页任务会请求 UAC。"}
if($Client -eq 'Check'){return}
if($Client -eq 'Menu'){
    Write-Output '自检完成。只显示配置，不会修改现有客户端。'
    Write-Output '1 通用 MCP JSON    2 Codex TOML    0 退出'
    $selection=Read-Host '选择格式'
    if($selection -eq '0'){return}
    if($selection -notin '1','2'){throw '无效选项'}
    $Client=if($selection -eq '1'){'Json'}else{'Toml'}
    Write-Output '请合并所需条目。已有同名服务时请保留原设置，不要重复注册。'
}
if($Client -eq 'Json'){@{mcpServers=$entries}|ConvertTo-Json -Depth 6}
else{
    foreach($name in $entries.Keys){
        Write-Output "[mcp_servers.$name]"
        Write-Output ('command = '+(ConvertTo-Json -InputObject $entries[$name].command -Compress))
        Write-Output ('args = '+(ConvertTo-Json -InputObject $entries[$name].args -Compress))
    }
}
