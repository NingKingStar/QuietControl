#requires -Version 5.1
# Read-only sampling of desktop changes. No coordinates, titles, text or
# clipboard contents are saved. Physical input can change the result.
param([switch]$CharacterMap, [ValidateRange(1,120)][int]$WaitForIdle=15,
    [switch]$Workflows, [ValidateRange(1,25)][int]$Rounds=5)
$ErrorActionPreference='Stop'
$runDir=$PSScriptRoot
$arguments=@('.\test-interactive.mjs')
if ($Workflows) {
    $runDir=Join-Path $PSScriptRoot ('bin\workflows-'+[Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($runDir) | Out-Null
    Push-Location -LiteralPath $PSScriptRoot
    try {
        if (!(Test-Path -LiteralPath .\Interop.UIA.dll)) { .\Import.ps1 }
        Copy-Item -LiteralPath .\Interop.UIA.dll,.\tests\workflows.mjs -Destination $runDir
        if ($CharacterMap) { Copy-Item -LiteralPath .\QuietDesktop.exe -Destination $runDir }
        $framework="$env:windir\Microsoft.NET\Framework64\v4.0.30319"
        $refs='WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes' |
            ForEach-Object { "/reference:$framework\WPF\$_.dll" }
        & "$framework\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /main:WorkflowHost `
            /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll `
            /reference:System.Xaml.dll /reference:Interop.UIA.dll @refs "/out:$runDir\WorkflowHost.exe" `
            *.cs .\tests\WorkflowHost.cs .\tests\OrderForm.cs
        if ($LASTEXITCODE) { throw 'Workflow host compilation failed.' }
    } finally { Pop-Location }
    $arguments=@('.\workflows.mjs',"$Rounds")
    Write-Output "Workflow logs and test data in $runDir"
}
if($CharacterMap){ $arguments+='--charmap' }
if (!('QuietControl.DesktopObservation' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace QuietControl {
    public class DesktopObservation {
        [StructLayout(LayoutKind.Sequential)] struct Gui {
            public int size,flags;
            public IntPtr active,focus,capture,menu,move,caret;
            public int left,top,right,bottom;
        }
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int id,ref Gui info);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out long point);
        [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
        long cursor;
        uint sequence;
        IntPtr foreground,focus;
        // Keep IDs only in memory. Report matches for our test processes only.
        readonly System.Collections.Generic.HashSet<int> seen=new System.Collections.Generic.HashSet<int>();
        public bool Seen(int pid) { return pid>0 && seen.Contains(pid); }
        void Observe(IntPtr h) {
            int pid;
            if(h!=IntPtr.Zero && GetWindowThreadProcessId(h,out pid)!=0) seen.Add(pid);
        }
        public int samples, unavailable, pointerChanges, foregroundChanges, focusChanges, clipboardChanges;
        public bool Stable { get { return samples>0 && unavailable+pointerChanges+foregroundChanges+focusChanges+clipboardChanges==0; } }
        public void Sample() {
            var state=new Gui { size=Marshal.SizeOf(typeof(Gui)) };
            long point;
            var fg=GetForegroundWindow();
            uint seq=GetClipboardSequenceNumber();
            if(fg==IntPtr.Zero || !GetCursorPos(out point) || !GetGUIThreadInfo(0,ref state)) { unavailable++; return; }
            if(samples++>0) {
                if(fg!=foreground) foregroundChanges++;
                if(focus!=state.focus) focusChanges++;
                if(cursor!=point) pointerChanges++;
                if(sequence!=seq) clipboardChanges++;
            }
            Observe(fg);
            if(state.focus!=fg) Observe(state.focus);
            cursor=point; foreground=fg; sequence=seq; focus=state.focus;
        }
    }
}
'@
}
$clock=[Diagnostics.Stopwatch]::StartNew()
do {
    $observer=[QuietControl.DesktopObservation]::new()
    for ($i=0;$i -lt 75;$i++) {
        $observer.Sample()
        Start-Sleep -Milliseconds 10
    }
} while (!$observer.Stable -and $clock.Elapsed.TotalSeconds -lt $WaitForIdle)
if (!$observer.Stable) { throw 'No idle baseline. Test not started.' }
$id=[Guid]::NewGuid().ToString('N')
$out=Join-Path $runDir "desktop-$id.log"
$err=Join-Path $runDir "desktop-$id-error.log"
$measurement=[QuietControl.DesktopObservation]::new()
$measurement.Sample()
$p=Start-Process -FilePath node.exe -ArgumentList $arguments -WorkingDirectory $runDir -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
$null=$p.Handle # Windows PowerShell needs the process handle to retain ExitCode.
do {
    $measurement.Sample()
    Start-Sleep -Milliseconds 10
} while (!$p.HasExited)
$p.WaitForExit()
$measurement.Sample()
Get-Content -LiteralPath $out,$err -Encoding UTF8
if ($Workflows) {
    $matchesFound=0
    $checked=0
    $exact=0
    $expected=$Rounds * (3 + [int]$CharacterMap.IsPresent)
    foreach ($line in (Get-Content -LiteralPath $out -Encoding UTF8)) {
        $entry=$line | ConvertFrom-Json
        if ($entry.exact -and !$entry.error) { $exact++ }
        foreach ($processId in $entry.pids) {
            $checked++
            if ($measurement.Seen($processId)) { $matchesFound++ }
        }
    }
    Write-Output "Foreground or focus matched $matchesFound of $checked test process IDs"
    Write-Output "Exact user task results: $exact of $expected"
    if ($checked -ne (2 * $expected)) { throw 'Missing test processes or results.' }
    if ($matchesFound -gt 0) { throw 'Foreground or focus matched a test process.' }
}
$measurement | ConvertTo-Json -Compress
if ($p.ExitCode -ne 0) { throw 'Interactive test failed.' }
if (!$measurement.Stable) { throw 'Desktop changed during test. User activity also changes these samples.' }
if ($Workflows -and $exact -ne $expected) { throw 'Final values differ from requested values. Check the log for exact=false.' }
