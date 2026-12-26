#requires -Version 5.1
# Read-only sampling of desktop changes. No coordinates, titles, text or
# clipboard contents are saved. Physical input can change the result.
param([switch]$CharacterMap, [ValidateRange(1,120)][int]$WaitForIdle=15)
$ErrorActionPreference='Stop'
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
        [DllImport("user32.dll")] static extern bool GetCursorPos(out long point);
        [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
        long cursor;
        uint sequence;
        IntPtr foreground,focus;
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
$out=Join-Path $PSScriptRoot "desktop-$id.log"
$err=Join-Path $PSScriptRoot "desktop-$id-error.log"
$arguments=@('.\test-interactive.mjs')
if($CharacterMap){ $arguments+='--charmap' }
$measurement=[QuietControl.DesktopObservation]::new()
$measurement.Sample()
$p=Start-Process -FilePath node.exe -ArgumentList $arguments -WorkingDirectory $PSScriptRoot -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
$null=$p.Handle # Windows PowerShell needs the process handle to retain ExitCode.
do {
    $measurement.Sample()
    Start-Sleep -Milliseconds 10
} while (!$p.HasExited)
$p.WaitForExit()
$measurement.Sample()
Get-Content -LiteralPath $out,$err -Encoding UTF8
$measurement | ConvertTo-Json -Compress
if ($p.ExitCode -ne 0) { throw 'Interactive test failed.' }
if (!$measurement.Stable) { throw 'Desktop changed during test. User activity also changes these samples.' }
