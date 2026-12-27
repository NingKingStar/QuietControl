#requires -Version 5.1
param(
    [Parameter(Mandatory)][ValidateSet('desktop','rust','direct','ps')][string]$Mode,
    [Parameter(Mandatory)][string]$Stage,
    [switch]$Throughput
)
$ErrorActionPreference='Stop'
$root=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$bin=Join-Path $root 'bin\rust-lab'
$folder=Get-Item -LiteralPath $Stage
if($folder.Name -cnotmatch '^run-[a-f0-9]{32}$' -or $folder.Parent.FullName -ne $bin -or
   ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'unknown test stage'}
$runtime=Join-Path $Stage 'QuietDesktop.exe'
if((Get-FileHash -LiteralPath $runtime).Hash -cne '998FCF3544D7283A9DB2A1812DF8816F7D78ED864FE0C435669E7EC35BC7212A'){throw 'unexpected build'}
if(Test-Path -LiteralPath "$Stage\profile\QuietControl\auto-launch.txt"){throw 'expected an empty profile'}
$info=New-Object System.Diagnostics.ProcessStartInfo
$info.WorkingDirectory=$Stage
$info.EnvironmentVariables['LOCALAPPDATA']=Join-Path $Stage 'profile'
switch($Mode){
 'desktop' { $info.FileName=Join-Path $Stage 'desktop-probe.exe' }
 'rust'    { $info.FileName=Join-Path $Stage 'qc-pilot.exe' }
 'direct'  { $info.FileName=$runtime; $info.Arguments='--mcp-desktop --interactive' }
 'ps'      {
    $info.FileName="$PSHOME\powershell.exe"
    $info.Arguments='-NoProfile -NonInteractive -File "'+(Join-Path $Stage 'QuietDesktop.ps1')+'" -Session'
 }
}
$info.RedirectStandardInput=$true
$info.RedirectStandardOutput=$true
$info.StandardOutputEncoding=[Text.Encoding]::UTF8
$info.UseShellExecute=$false
$info.CreateNoWindow=$true
$info.EnvironmentVariables['QUIETCONTROL_WATCH_TEST']=[guid]::NewGuid().ToString('N')
$startup=[Diagnostics.Stopwatch]::StartNew()
$bridge=[Diagnostics.Process]::Start($info)
function Read-QcMeasureLine {
 $line=$bridge.StandardOutput.ReadLineAsync()
 if(!$line.Wait(15000) -or !$line.Result){throw 'Missing skill response'}
 $answer=$line.Result | ConvertFrom-Json
 if(!$answer.ok){throw $answer.error}
 return $answer
}
$script:sequence=0
function Invoke-QcMeasureRpc([string]$method,[hashtable]$parameters=@{},[switch]$notifyOnly){
 $message=@{jsonrpc='2.0';method=$method;params=$parameters}
 if(!$notifyOnly){$script:sequence++;$message.id=$script:sequence}
 $payload=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -Depth 14 -InputObject $message)+"`n")
 $bridge.StandardInput.BaseStream.Write($payload,0,$payload.Length)
 $bridge.StandardInput.BaseStream.Flush()
 if($notifyOnly){return}
 $line=$bridge.StandardOutput.ReadLineAsync()
 if(!$line.Wait(15000) -or !$line.Result){throw 'Missing MCP response'}
 $answer=$line.Result | ConvertFrom-Json
 if($answer.id -ne $script:sequence -or $answer.error){throw 'unexpected reply'}
 return $answer.result
}
function Invoke-QcMeasureTool([string]$name, [hashtable]$arguments=@{}){
 if($Mode -eq 'direct'){
   $reply=Invoke-QcMeasureRpc 'tools/call' @{name=$name;arguments=$arguments}
   if($reply.isError){throw $reply.content[0].text}
   $out=(ConvertFrom-Json -InputObject ('{"value":'+$reply.content[0].text+'}')).value
   return ,$out
 }
 $payload=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -Depth 10 -InputObject @{tool=$name;args=$arguments})+"`n")
 $bridge.StandardInput.BaseStream.Write($payload,0,$payload.Length)
 $bridge.StandardInput.BaseStream.Flush()
 $answer=Read-QcMeasureLine
 return ,$answer.result
}
function Measure-QcWindow([string]$label,[scriptblock]$actions){
 $initial=@{}
 foreach ($p in $agents.Values){$p.Refresh();$initial[$p.Id]=$p.TotalProcessorTime.TotalMilliseconds}
 $elapsed=[Diagnostics.Stopwatch]::StartNew()
 & $actions
 $elapsed.Stop()
 $cpus=@{}
 foreach($p in $agents.Values){$p.Refresh();$cpus[$p.Id]=$p.TotalProcessorTime.TotalMilliseconds-$initial[$p.Id]}
 $query=($agents.Values | ForEach-Object {"IDProcess="+$_.Id}) -join ' OR '
 $perf=@(Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter $query)
 foreach ($key in $agents.Keys){
  $p=$agents[$key]
  $privateWs=($perf | Where-Object IDProcess -eq $p.Id).WorkingSetPrivate
  if($null -eq $privateWs){throw 'no private working set'}
  $cpu=$cpus[$p.Id]
  [pscustomobject]@{mode=$Mode;startupMs=$startup.ElapsedMilliseconds;label=$label;name=$key;id=$p.Id;wall=$elapsed.ElapsedMilliseconds;cpuMs=$cpu;cpuPct=[Math]::Round($cpu/$elapsed.Elapsed.TotalMilliseconds*100/[Environment]::ProcessorCount,3);wsMiB=[Math]::Round($p.WorkingSet64/1MB,1);privateWsMiB=[Math]::Round($privateWs/1MB,1);committed=[Math]::Round($p.PrivateMemorySize64/1MB,1)} | ConvertTo-Json -Compress
 }
}

function Test-DesktopState([string]$Command,[bool]$Open,[int]$Counter){
 if($Command){$bridge.StandardInput.WriteLine($Command)}
 $state=Read-QcMeasureLine
 $expected=$Command -ne 'exit'
 if($state.pid -ne $bridge.Id -or $state.isolated -ne $expected -or $state.ready -ne $expected -or
    $state.paused -ne $false -or $state.open -ne $Open -or $state.count -ne $Counter){
     throw "invalid desktop after $Command"
 }
 if(!$Command){
    $script:background=$state.background
    $script:desktopId=$state.desktopId
    if(!$background -or $desktopId -cnotmatch '^[a-f0-9]{32}$'){throw 'invalid background'}
 }
 if($state.desktopId -cne $desktopId -or ($state.window -ne 0) -ne $Open -or
    ($expected -and ($state.background -ne $background -or $state.width -le 0 -or $state.height -le 0)) -or
    (!$expected -and $state.background -ne 0)){throw 'unexpected desktop change'}
}
try{
 if($Mode -eq 'desktop'){
    $agents=[ordered]@{desktop=$bridge}
    Test-DesktopState '' $false 0
    $startup.Stop()
    Measure-QcWindow 'empty' {Start-Sleep -Seconds 3}
    Test-DesktopState 'open' $true 0
    Measure-QcWindow 'button' {Start-Sleep -Seconds 3}
    for($i=1;$i -le 10;$i++){ Test-DesktopState 'click' $true $i }
    Test-DesktopState 'close' $false 0
    Measure-QcWindow 'closed' {Start-Sleep -Seconds 3}
    Test-DesktopState 'status' $false 0
    Test-DesktopState 'open' $true 0
    Test-DesktopState 'click' $true 1
    Test-DesktopState 'close' $false 0
    Test-DesktopState 'exit' $false 0
    Write-Output 'PASS private desktop reopened and 11 clicks verified'
    return
 }
 if($Mode -eq 'direct'){
   $init=Invoke-QcMeasureRpc 'initialize' @{protocolVersion='2025-06-18';capabilities=@{};clientInfo=@{name='MeasureControl';version='1'}}
   if($init.serverInfo.name -cne 'quiet-desktop' -or $init.serverInfo.version -cne '0.10.0-preview'){throw 'wrong binary'}
   Invoke-QcMeasureRpc 'notifications/initialized' @{} -notifyOnly
   if((Invoke-QcMeasureRpc 'tools/list').tools.Count -ne 10){throw 'incomplete tools'}
   $idle=Invoke-QcMeasureTool desktop_status
   $startup.Stop()
   if($idle.autoLaunch.enabled -ne $false -or $idle.mode -cne 'idle' -or $idle.pid -ne 0){throw 'not idle'}
   $svc=@{ExecutablePath=$info.FileName}
   $agents=[ordered]@{service=$bridge}
 }else{
   $hello=Read-QcMeasureLine
   $startup.Stop()
   if($hello.state.autoLaunch.enabled -ne $false -or $hello.state.mode -ne 'idle' -or $hello.state.pid -ne 0 -or $hello.server.version -ne '0.10.0-preview'){throw 'unexpected skill'}
   $svc=Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$bridge.Id+" AND Name='QuietDesktop.exe'")
   if(@($svc).Count -ne 1 -or $svc.ExecutablePath -ne $runtime){throw 'unexpected host'}
   $agents=[ordered]@{bridge=$bridge;service=(Get-Process -Id $svc.ProcessId)}
   if($Mode -eq 'rust' -and $hello.servicePid -ne $svc.ProcessId){throw 'wrong service PID'}
 }
 if(!$Throughput){Measure-QcWindow 'idle' {Start-Sleep -Seconds 3}}
 $s=Invoke-QcMeasureTool desktop_start @{mode='demo'}
 $s2=Invoke-QcMeasureTool desktop_status
 if($s.pid -ne $s2.pid -or $s2.mode -ne 'demo' -or !$s2.ready -or !$s2.isolated -or $s2.paused -or $s2.pid -le 0){throw 'test desktop unavailable'}
 $fixture=Get-Process -Id $s2.pid
 $parent=(Get-CimInstance Win32_Process -Filter ("ProcessId="+$fixture.Id)).ParentProcessId
 if($parent -ne $agents.service.Id -or $fixture.Path -ne $svc.ExecutablePath){throw 'unknown application'}
 $agents['app']=$fixture
 for($n=0;$n -lt 50;$n++){ $w=Invoke-QcMeasureTool list_windows; if($w.Count -gt 0){break};Start-Sleep -Milliseconds 100 }
 if($w.Count -ne 1 -or $w[0].pid -ne $s2.pid -or !$w[0].enabled -or $w[0].title -notlike 'QuietControl*'){throw 'unexpected window'}
 $win=$w[0].window
 function Test-QcClickPair([int]$i){
  $page=Invoke-QcMeasureTool inspect_window @{window=$win}
  $edit=($page.items | Where-Object id -eq 'input').xy
  $btn=($page.items | Where-Object id -eq 'counter').xy
  if($edit.Count -ne 2 -or $btn.Count -ne 2 -or !$page.view){throw 'cannot identify controls'}
  $label='QC-'+$i
  $expect='已点击 '+$i+' 次'
  $steps=@(@{action='type';x=$edit[0];y=$edit[1];text=$label},@{action='click';x=$btn[0];y=$btn[1];expectName=$expect})
  $done=Invoke-QcMeasureTool desktop_plan @{window=$win;view=$page.view;steps=$steps;readback=$true;resultsOnly=$true}
  if(!$done.ok -or $done.completed -ne 2){throw 'action failed'}
  $endPage=Invoke-QcMeasureTool inspect_window @{window=$win}
  if($endPage.items.name -cnotcontains $expect -or $endPage.items.state -cnotcontains $label){throw 'verification failed'}
 }
 Test-QcClickPair 1
 if($Throughput){
    for($j=2;$j -le 11;$j++){Test-QcClickPair $j}
 }else{
    Measure-QcWindow 'static' {Start-Sleep -Seconds 3}
    Measure-QcWindow 'paced' {for($j=2;$j -le 11;$j++){Test-QcClickPair $j; Start-Sleep -Milliseconds 700}}
 }
 Measure-QcWindow 'continuous' {for($j=12;$j -le 41;$j++){Test-QcClickPair $j}}
 if(!$Throughput){Measure-QcWindow 'after' {Start-Sleep -Seconds 3}}
 $r=Invoke-QcMeasureTool desktop_stop
 $closed=Invoke-QcMeasureTool desktop_status
 if(!$r.stopped -or $closed.mode -ne 'idle' -or $closed.pid -ne 0){throw 'not idle after cleanup'}
 Write-Output 'PASS all 41 type+click pairs verified in isolated demo, stopped and idle'
} finally {
 $bridge.StandardInput.Close()
 if(!$bridge.WaitForExit(10000)){throw 'skill did not close'}
 $exitCode=$bridge.ExitCode
 $bridge.Dispose()
 if($exitCode){throw "child exit $exitCode"}
}
