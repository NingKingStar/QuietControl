#requires -Version 5.1
# Only this small helper requires an elevated Windows PowerShell process.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidateSet('Enable','Disable')][string]$Action)
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this helper from an Administrator Windows PowerShell prompt.'
}
if (!('QuietControl.ChildSwitch' -as [type])) {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
namespace QuietControl {
    public static class ChildSwitch {
        [DllImport("wtsapi32.dll", SetLastError=true)]
        public static extern bool WTSEnableChildSessions(bool enable);
        [DllImport("wtsapi32.dll", SetLastError=true)]
        public static extern bool WTSIsChildSessionsEnabled(out bool enabled);
        [DllImport("wtsapi32.dll", SetLastError=true)]
        public static extern bool WTSGetChildSessionId(out uint session);
    }
}
'@
}
$enabled = $false
if (![QuietControl.ChildSwitch]::WTSIsChildSessionsEnabled([ref]$enabled)) { throw 'Cannot query the Windows child session feature.' }
$desired = $Action -eq 'Enable'
if ($enabled -ne $desired) {
    if (!$desired) {
        $child = [uint32]::MaxValue
        $known = [QuietControl.ChildSwitch]::WTSGetChildSessionId([ref]$child)
        if ((!$known -and [Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 1168) -or $child -ne [uint32]::MaxValue) {
            throw 'Sign out of the existing child session first.'
        }
    }
    if (![QuietControl.ChildSwitch]::WTSEnableChildSessions($desired)) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
    if (![QuietControl.ChildSwitch]::WTSIsChildSessionsEnabled([ref]$enabled) -or $enabled -ne $desired) {
        throw 'Windows did not confirm the child session setting.'
    }
}
Write-Output "Child sessions enabled: $enabled"
