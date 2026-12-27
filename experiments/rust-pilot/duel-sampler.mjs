// One hidden, read-only helper per service. It blocks on stdin between readings
// so it never polls a timed interaction or introduces a sleep between samples.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';

const script=String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$serviceId=[int]$env:QC_SERVICE_ID
$appId=[int]$env:QC_CHILD_ID
$mode=$env:QC_SAMPLE_MODE
$serviceArgs=if($mode -eq 'rust-view'){'\s--mcp-desktop\s+--interactive\s+--project\s+--watch-bench\s*$'}elseif($mode -eq 'rust-project'){'\s--mcp-desktop\s+--interactive\s+--project\s*$'}else{'\s--mcp-desktop\s+--interactive\s*$'}
$appArgs=if($mode -eq 'fixture'){'\s--child-surface\s*$'}else{'^"'+[regex]::Escape($env:QC_CHILD_EXE)+'"$'}
$sequence=0
while($null -ne ($line=[Console]::In.ReadLine())){
    $sequence++
    if($line -cne [string]$sequence){ throw 'Unexpected sample request' }
    $rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$serviceId OR ProcessId=$appId")
    $service=$rows | Where-Object ProcessId -eq $serviceId
    $app=$rows | Where-Object ProcessId -eq $appId
    if($service.ParentProcessId -ne [int]$env:QC_RUNNER_ID -or $service.ExecutablePath -ne $env:QC_SERVICE_EXE -or
       $service.CommandLine -cnotmatch $serviceArgs -or
       $app.ParentProcessId -ne $serviceId -or $app.ExecutablePath -ne $env:QC_CHILD_EXE -or
       $app.CreationDate -lt $service.CreationDate -or $app.CommandLine -cnotmatch $appArgs){
        throw 'Unexpected service or child'
    }
    if($sequence -eq 1){
        $serviceStart=$service.CreationDate
        $appStart=$app.CreationDate
    }
    if(!$serviceStart -or !$appStart -or $service.CreationDate -ne $serviceStart -or $app.CreationDate -ne $appStart){
        throw 'Process identity changed between readings'
    }
    $stats=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter ("IDProcess=$serviceId")
    $p=Get-Process -Id $serviceId
    $target=Get-Process -Id $appId
    try {
        if(!$stats.WorkingSetPrivate -or $stats.IDProcess -ne $serviceId -or
           $p.Path -ne $env:QC_SERVICE_EXE -or $target.Path -ne $env:QC_CHILD_EXE){throw 'Cannot sample pair'}
        $result=[pscustomobject]@{sequence=$sequence;privateMiB=$stats.WorkingSetPrivate/1MB;
            commitMiB=$p.PrivateMemorySize64/1MB;cpuMs=$p.TotalProcessorTime.TotalMilliseconds;
            appCpuMs=$target.TotalProcessorTime.TotalMilliseconds;appCommitMiB=$target.PrivateMemorySize64/1MB}
    } finally {
        $p.Dispose()
        $target.Dispose()
    }
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}`;

export function createSampler(exe,pid,app,appExe,mode='fixture') {
  assert(['fixture','rust-project','cs-project','rust-view'].includes(mode));
  assert(isAbsolute(exe) && isAbsolute(appExe));
  assert([pid,app].every(id=>Number.isSafeInteger(id) && id>0) && pid!==app);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^QC_|^QUIETCONTROL_|^QUIET_TEST_CASE$/i.test(key)));
  Object.assign(env,{QC_SERVICE_ID:String(pid),QC_CHILD_ID:String(app),QC_SERVICE_EXE:exe,
    QC_CHILD_EXE:appExe,QC_RUNNER_ID:String(process.pid),QC_SAMPLE_MODE:mode});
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
      for(const key of ['privateMiB','commitMiB','appCommitMiB','cpuMs','appCpuMs']){
        assert(Number.isFinite(data[key]) && data[key]>=0,'Invalid '+key);
      }
      assert(data.privateMiB>0 && data.commitMiB>0 && data.appCommitMiB>0);
      clearTimeout(pending.timer);
      pending.resolve(data);
      pending=null;
    } catch(error){fail(error);}
  });

  async function sample() {
    if(failure){reported=true;throw failure;}
    assert(!pending && !closing && !closed,'Sampler is busy or closed');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(new Error('Sampler timed out: '+errors.trim())),8000);
      pending={resolve,reject,timer};
      try {helper.stdin.write(String(++sequence)+'\n');} catch(error){fail(error);}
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
