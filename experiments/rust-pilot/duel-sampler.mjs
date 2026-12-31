// One hidden, read-only helper per service. It blocks on stdin between readings
// so it never polls a timed interaction or introduces a sleep between samples.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {verifyOwner} from './project-process.mjs';

// Read the counter and its instance-to-PID mapping in the same snapshot.
// Keep only the requested numbers. A localized or unavailable counter set
// can still use the original WMI provider, with the same byte units.
export const privateSamples=String.raw`
function Read-PrivateSamples([int[]]$targets) {
    if(!$targets.Count -or $targets.Count -ne @($targets|Sort-Object -Unique).Count -or
       ($targets|Where-Object {$_ -le 0}|Measure-Object).Count){throw 'Invalid sample targets'}
    $data=$null
    try {
        if(!$script:perf){$script:perf=[System.Diagnostics.PerformanceCounterCategory]::new('Process')}
        $data=$script:perf.ReadCategory()
        if(!$data['ID Process'] -or !$data['Working Set - Private']){$data=$null}
    }catch{$data=$null}
    if($null -eq $data){
        $filter=($targets|ForEach-Object {"IDProcess=$_"}) -join ' OR '
        $values=@(Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter $filter)
    }else{
        $values=@(foreach($id in $data['ID Process'].Values){
            if($id.RawValue -in $targets){
                $bytes=$data['Working Set - Private'][$id.InstanceName].RawValue
                [pscustomobject]@{IDProcess=$id.RawValue;WorkingSetPrivate=$bytes}
            }
        })
    }
    if($values.Count -ne $targets.Count){throw 'Missing or duplicate performance sample'}
    foreach($targetId in $targets){
        $one=@($values|Where-Object IDProcess -eq $targetId)
        if($one.Count -ne 1 -or $one[0].WorkingSetPrivate -le 0){throw 'Invalid private working set'}
    }
    return $values
}
`;
const script=verifyOwner+privateSamples+String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$serviceId=[int]$env:QC_SERVICE_ID
$appId=[int]$env:QC_CHILD_ID
$mode=$env:QC_SAMPLE_MODE
$serviceArgs=if($mode -eq 'rust-view'){'\s--mcp-desktop\s+--interactive\s+--project\s+--watch-bench\s*$'}elseif($mode -eq 'rust-project'){'\s--mcp-desktop\s+--interactive\s+--project\s*$'}else{'\s--mcp-desktop\s+--interactive\s*$'}
$appArgs=if($mode -eq 'fixture'){'\s--child-surface\s*$'}else{'^"'+[regex]::Escape($env:QC_CHILD_EXE)+'"$'}
$audit=$env:QC_AUDIT -eq 'yes'
$sequence=0
while($null -ne ($line=[Console]::In.ReadLine())){
    $sequence++
    $op='active'
    if($audit){
        $request=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
        if($request.sequence -ne $sequence){throw 'Unexpected audit sequence'}
        $op=$request.op
        if($op -notin 'idle','verify','active','automation'){throw 'Unexpected measurement'}
        $appId=[int]$request.app
        $env:QC_CHILD_EXE=$request.file
        $appArgs='^"'+[regex]::Escape($env:QC_CHILD_EXE)+'"$'
    }elseif($line -cne [string]$sequence){ throw 'Unexpected sample request' }
    $filter="ProcessId=$serviceId"
    if($op -ne 'idle'){$filter+=" OR ProcessId=$appId"}
    # Query the already identified worker and its controls in the same
    # snapshot as the app. The first launch still discovers its real parent.
    $joint=$audit -and $mode -eq 'rust-project' -and $op -ne 'idle' -and [int]$request.owner -gt 0
    if($joint){
        $filter+=" OR ProcessId="+[int]$request.owner
        if($op -eq 'automation'){$filter+=" OR ParentProcessId="+[int]$request.owner}
    }
    $rows=Get-CimInstance Win32_Process -Filter $filter
    $service=$rows | Where-Object ProcessId -eq $serviceId
    if(!$service.CreationDate -or $service.ParentProcessId -ne [int]$env:QC_RUNNER_ID -or
       $service.ExecutablePath -ne $env:QC_SERVICE_EXE -or
       ($audit -and !$service.CommandLine.EndsWith($env:QC_ARGS)) -or
       (!$audit -and $service.CommandLine -cnotmatch $serviceArgs)){throw 'Unexpected service'}
    if($sequence -eq 1){$serviceStart=$service.CreationDate}
    if($serviceStart -ne $service.CreationDate){throw 'Service identity changed'}
    if($op -eq 'idle'){
        $stats=Read-PrivateSamples @($serviceId)
        $p=Get-Process -Id $serviceId
        try {
            if(!$stats.WorkingSetPrivate -or $p.Path -ne $env:QC_SERVICE_EXE -or $stats.IDProcess -ne $p.Id){
                throw 'Unexpected idle service'
            }
            $result=[pscustomobject]@{sequence=$sequence;handles=$p.HandleCount;threads=$p.Threads.Count;
                serviceStarted=$p.StartTime.ToUniversalTime().ToString('o');privateMiB=$stats.WorkingSetPrivate/1MB;
                commitMiB=$p.PrivateMemorySize64/1MB;cpuMs=$p.TotalProcessorTime.TotalMilliseconds}
        } finally {$p.Dispose()}
        [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
        continue
    }
    $app=$rows | Where-Object ProcessId -eq $appId
    if($app.ExecutablePath -ne $env:QC_CHILD_EXE -or $app.CreationDate -lt $service.CreationDate -or
       $app.CommandLine -cnotmatch $appArgs){throw 'Unexpected application'}
    $observed=if($joint){$rows}else{$null}
    $owner=Get-VerifiedOwner $service $app ($mode -eq 'rust-project') $observed
    if($joint -and $request.owner -ne $owner.ProcessId){throw 'Unexpected worker'}
    if($op -eq 'verify'){
        $result=[pscustomobject]@{sequence=$sequence;owner=$owner.ProcessId;
            ownerStart=$owner.CreationDate.ToUniversalTime().ToString('o');
            appStart=$app.CreationDate.ToUniversalTime().ToString('o')}
        [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
        continue
    }
    if($audit){
        if($request.owner -ne $owner.ProcessId -or $request.ownerStart -cne $owner.CreationDate.ToUniversalTime().ToString('o') -or
           $request.appStart -cne $app.CreationDate.ToUniversalTime().ToString('o')){throw 'Unexpected process lifetime'}
        if($op -eq 'automation'){
            $ui=Get-VerifiedControlWorker $owner $app $env:QC_SERVICE_EXE $observed
            try {$result=Read-ControlWorker $ui} finally {$ui.Dispose()}
            $result|Add-Member -NotePropertyName sequence -NotePropertyValue $sequence
            [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
            [Console]::Out.Flush()
            continue
        }
    }else{
        if($sequence -eq 1){
            $ownerStart=$owner.CreationDate
            $appStart=$app.CreationDate
        }
        if(!$appStart -or $app.CreationDate -ne $appStart -or $owner.CreationDate -ne $ownerStart){
            throw 'Process identity changed between readings'
        }
    }
    $ids=@($serviceId,$appId)
    if($mode -eq 'rust-project'){$ids+=[int]$owner.ProcessId}
    $statsAll=Read-PrivateSamples $ids
    $stats=$statsAll|Where-Object IDProcess -eq $serviceId
    $p=Get-Process -Id $serviceId
    $task=$null
    $target=Get-Process -Id $appId
    try {
        if(!$stats.WorkingSetPrivate -or $stats.IDProcess -ne $serviceId -or
           $p.Path -ne $env:QC_SERVICE_EXE -or $target.Path -ne $env:QC_CHILD_EXE){throw 'Cannot sample pair'}
        $appStats=$statsAll|Where-Object IDProcess -eq $appId
        if(!$appStats.WorkingSetPrivate -or $appStats.IDProcess -ne $appId){throw 'Cannot sample target'}
        $result=[pscustomobject]@{sequence=$sequence;privateMiB=$stats.WorkingSetPrivate/1MB;
            handles=$p.HandleCount;threads=$p.Threads.Count;serviceCpuMs=$p.TotalProcessorTime.TotalMilliseconds;
            serviceStarted=$p.StartTime.ToUniversalTime().ToString('o');appPrivateMiB=$appStats.WorkingSetPrivate/1MB;
            appHandles=$target.HandleCount;appThreads=$target.Threads.Count;
            commitMiB=$p.PrivateMemorySize64/1MB;cpuMs=$p.TotalProcessorTime.TotalMilliseconds;
            appCpuMs=$target.TotalProcessorTime.TotalMilliseconds;appCommitMiB=$target.PrivateMemorySize64/1MB}
        if($mode -eq 'rust-project'){
            $task=Get-Process -Id $owner.ProcessId
            $extra=$statsAll|Where-Object IDProcess -eq $owner.ProcessId
            if(!$extra.WorkingSetPrivate -or $extra.IDProcess -ne $owner.ProcessId -or $task.Path -ne $env:QC_SERVICE_EXE){throw 'Cannot sample session'}
            # Use exactly the same readings for the breakdown and the total.
            # A later process sample may already have different thread counts.
            $controller=[ordered]@{handles=$result.handles;threads=$result.threads;privateMiB=$result.privateMiB;
                commitMiB=$result.commitMiB;cpuMs=$result.serviceCpuMs}
            $workspace=[ordered]@{handles=$task.HandleCount;threads=$task.Threads.Count;
                privateMiB=$extra.WorkingSetPrivate/1MB;commitMiB=$task.PrivateMemorySize64/1MB;
                cpuMs=$task.TotalProcessorTime.TotalMilliseconds}
            foreach($key in $controller.Keys){$result.$key=$controller[$key]+$workspace[$key]}
            if($audit){
                $result|Add-Member -NotePropertyName controller -NotePropertyValue $controller
                $result|Add-Member -NotePropertyName workspace -NotePropertyValue $workspace
                $result|Add-Member -NotePropertyName workerStarted -NotePropertyValue $request.ownerStart
                $result|Add-Member -NotePropertyName appStarted -NotePropertyValue $request.appStart
                # Diagnostic hint only. Focus coverage still comes from the probe.
                $logon=[bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue|Where-Object {$_.SessionId -eq $p.SessionId})
                $result|Add-Member -NotePropertyName logonUiPresent -NotePropertyValue $logon
            }
        }
    } finally {
        if($task){$task.Dispose()}
        $p.Dispose()
        $target.Dispose()
    }
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}`;

export function createProjectAudit(exe,pid,args,remote){
  assert(isAbsolute(exe) && Number.isSafeInteger(pid) && pid>0 && Array.isArray(args));
  const helper=launchSampler(exe,pid,0,'',remote?'rust-project':'rust-view',args);
  return {
    check:(app,file,owner=0)=>helper.sample({op:'verify',app,file,owner}),
    automation:(app,file,identity)=>helper.sample({op:'automation',app,file,...identity}),
    active:(app,file,identity)=>helper.sample({op:'active',app,file,...identity}),
    idle:()=>helper.sample({op:'idle',app:0,file:''}),close:helper.close
  };
}
export function createSampler(exe,pid,app,appExe,mode='fixture') {
  assert(['fixture','rust-project','cs-project','rust-view'].includes(mode));
  assert(isAbsolute(exe) && isAbsolute(appExe));
  assert([pid,app].every(id=>Number.isSafeInteger(id) && id>0) && pid!==app);
  return launchSampler(exe,pid,app,appExe,mode);
}
function launchSampler(exe,pid,app,appExe,mode,args){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^QC_|^QUIETCONTROL_|^QUIET_TEST_CASE$/i.test(key)));
  Object.assign(env,{QC_SERVICE_ID:String(pid),QC_CHILD_ID:String(app),QC_SERVICE_EXE:exe,
    QC_CHILD_EXE:appExe,QC_RUNNER_ID:String(process.pid),QC_SAMPLE_MODE:mode});
  if(args)Object.assign(env,{QC_AUDIT:'yes',QC_ARGS:args.join(' ')});
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const helper=spawn(shell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,env});
  let sequence=0,pending,failure,reported=false,closing,closed=false,errors='';
  function fail(error) {
    failure??=error;
    if(pending){
      clearTimeout(pending.timer);
      pending.reject(failure);
      reported=true;
      pending=null;
    }
    if(!closed && helper.pid && !helper.killed) helper.kill();
  }
  const finished=new Promise(resolve=>helper.once('close',(code,signal)=>{
    closed=true;
    if(!closing || pending || code!==0) fail(new Error('Sampler exited ('+(signal??code)+'): '+errors.trim()));
    resolve();
  }));
  helper.on('error',fail);
  helper.stdin.on('error',fail);
  helper.stderr.setEncoding('utf8').on('data',chunk=>{errors=(errors+chunk).slice(-4096);});
  const lines=createInterface({input:helper.stdout,crlfDelay:Infinity});
  lines.on('error',fail);
  lines.on('line',line=>{
    try {
      assert(pending,'Unexpected sampler response');
      const {sequence:id,...data}=JSON.parse(line);
      assert.equal(id,sequence,'Unexpected sample number');
      if(pending.op==='verify'){
        assert(Number.isSafeInteger(data.owner)&&data.owner>0&&data.ownerStart&&data.appStart);
      }else if(pending.op==='automation'){
        assert(['pid','threads','handles'].every(k=>Number.isSafeInteger(data[k])&&data[k]>0));
        assert(Number.isFinite(data.commitMiB)&&data.commitMiB>0&&Number.isFinite(data.cpuMs)&&data.cpuMs>=0);
      }else{
        const required=['handles','threads','privateMiB','commitMiB','cpuMs'];
        if(pending.op!=='idle')required.push('appCommitMiB','appCpuMs','appHandles','appThreads','appPrivateMiB','serviceCpuMs');
        for(const key of required)assert(Number.isFinite(data[key])&&data[key]>=0,'Invalid '+key);
        assert(data.privateMiB>0&&data.commitMiB>0&&data.serviceStarted);
        if(pending.op!=='idle')assert(data.appCommitMiB>0);
      }
      clearTimeout(pending.timer);
      pending.resolve(data);
      pending=null;
    } catch(error){fail(error);}
  });

  async function sample(request) {
    if(failure){reported=true;throw failure;}
    assert(!pending && !closing && !closed,'Sampler is busy or closed');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(new Error('Sampler timed out: '+errors.trim())),8000);
      pending={resolve,reject,timer,op:request?.op};
      sequence++;
      const line=request?Buffer.from(JSON.stringify({...request,sequence})).toString('base64'):String(sequence);
      try{helper.stdin.write(line+'\n');}catch(error){fail(error);}
    });
  }
  function close() {
    if(closing) return closing;
    const timer=setTimeout(()=>fail(new Error('Sampler did not exit on EOF')),2000);
    closing=finished.finally(()=>clearTimeout(timer)).then(()=>{
      if(failure && !reported) throw failure;
    });
    if(!closed && !helper.stdin.destroyed) helper.stdin.end();
    return closing;
  }
  return {sample,close};
}
