#requires -Version 5.1
# Read-only checks for the Windows x64 client. Never instantiate the RDP control.
# https://learn.microsoft.com/windows/win32/termserv/child-sessions
param([switch]$Json)

$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or ![Environment]::Is64BitProcess) {
    throw '请使用 64 位 Windows PowerShell 运行检测。'
}

$os = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$systemDll = Join-Path ([Environment]::SystemDirectory) 'mstscax.dll'
# CLSID_MsRdpClient10NotSafeForScripting, Windows 10+ desktop.
$key = 'HKEY_CLASSES_ROOT\CLSID\{A0C63C30-F08D-4AB4-907C-34905D770C7D}\InprocServer32'
$registeredDll = [Microsoft.Win32.Registry]::GetValue($key, '', $null)
$blankPolicy = [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Lsa','LimitBlankPasswordUse',$null)
$result = [ordered]@{
    edition = $os.EditionID
    version = $os.DisplayVersion
    build = $os.CurrentBuildNumber
    interactive = [Environment]::UserInteractive
    rdpDllPresent = [IO.File]::Exists($systemDll)
    rdpClient10Registered = $registeredDll -eq $systemDll
    limitBlankPasswordUse = $blankPolicy
    childSessionsEnabled = $null
    currentSessionHasChild = $null
    status = 'unknown'
    summary = '无法确认子会话状态。'
}

try {
    if (!('QuietControl.ChildSessionQuery' -as [type])) {
        Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
namespace QuietControl {
    public static class ChildSessionQuery {
        [DllImport("wtsapi32.dll")]
        public static extern bool WTSIsChildSessionsEnabled(out bool enabled);
        [DllImport("wtsapi32.dll", SetLastError=true)]
        public static extern bool WTSGetChildSessionId(out uint id);
    }
}
'@
    }
    $enabled = $false
    if ([QuietControl.ChildSessionQuery]::WTSIsChildSessionsEnabled([ref]$enabled)) {
        $result.childSessionsEnabled = $enabled
        # Skip the second query when disabled. Null means unchecked or unknown.
        if ($enabled) {
            $child = [uint32]::MaxValue
            if ([QuietControl.ChildSessionQuery]::WTSGetChildSessionId([ref]$child)) {
                $result.currentSessionHasChild = $child -ne [uint32]::MaxValue
            } elseif ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 1168) {
                # On some Windows versions ERROR_NOT_FOUND means no child is assigned yet.
                $result.currentSessionHasChild = $false
            }
        }
    }
} catch {
    $result.summary = '无法调用 Windows 子会话查询接口。'
}

if ($result.childSessionsEnabled -eq $false) {
    $result.status = 'disabled'
    $result.summary = 'Windows 子会话未启用。本次仅检查环境，未修改系统。'
} elseif ($result.currentSessionHasChild -eq $true) {
    $result.status = 'existing'
    $result.summary = '当前会话已有子会话，未连接或修改它。'
} elseif (!$result.interactive -or !$result.rdpDllPresent -or !$result.rdpClient10Registered) {
    $result.status = 'missing_prerequisite'
    $result.summary = '未检测到交互式桌面或预期的 RDP ActiveX 10 组件。'
} elseif ($result.currentSessionHasChild -eq $false) {
    $result.status = 'enabled_unverified'
    $result.summary = '子会话已启用。尚未验证实际连接、输入隔离和应用兼容性。'
}
if ($blankPolicy -eq 1) {
    $result.summary += ' 本机限制空密码登录。如果 Windows 要求身份验证且账户无密码，请取消并使用普通后台模式。'
}

if ($Json) { ConvertTo-Json -InputObject $result -Compress } else { [pscustomobject]$result }
