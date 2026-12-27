// Only operate in the generated sandbox. Use a copy of the script and fake skill.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

const parent = realpathSync(tmpdir());
const root = mkdtempSync(join(parent, 'quiet-rules-'));
const script = join(root, 'Set-QuietDesktopRules.ps1');
const project = join(root, '示例 [project]');
const file = join(project, 'AGENTS.md');
const dir = join(root, 'skills', 'quiet-desktop');
const skill = join(dir, 'SKILL.md');
function run(args = [], failure = false, target = project) {
  const proc = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy',
    'Bypass', '-File', script, ...(target ? ['-Project', target] : []), ...args],
  {cwd:root, windowsHide:true, encoding:'utf8', timeout:10000});
  if (proc.error) throw proc.error;
  assert.equal(proc.status, failure ? 1 : 0, JSON.stringify({args, target, out:proc.stdout, err:proc.stderr}));
}
const version = v => writeFileSync(skill, '\uFEFF---\nname: quiet-desktop\n---\n\n# Windows 后台界面验证\n\n检查 desktop_status '+v+'\n');
const read = () => readFileSync(file, 'utf8');
const remove = ['-Remove'];
try {
  mkdirSync(dir, {recursive:true});
  mkdirSync(project);
  copyFileSync(new URL('./Set-QuietDesktopRules.ps1',import.meta.url), script);
  version('v1');
  run([], true, null);
  run([], true, join(root, 'missing'));
  run([], true, script);
  run(remove);
  run(['-WhatIf']);
  assert.deepEqual(readdirSync(project), []);
  assert(!existsSync(join(root, 'AGENTS.md')));
  run();
  const created = read();
  assert(created.includes('# Windows 后台界面验证\r\n'));
  assert(!created.includes('name: quiet-desktop'));
  run(['-Remove', '-WhatIf']);
  assert.equal(read(), created);
  run(remove);
  assert(!existsSync(file));
  console.log('PASS explicit directory, dry run, create and undo');

  for (const original of ['', 'No newline', '中文\n', '\uFEFF用户\r\n末尾', '\uFEFF', 'mixed\nCR\r']) {
    writeFileSync(file, original);
    run();
    const installed = read();
    assert(installed.startsWith(original));
    if (original.endsWith('\n')) assert(!installed.includes('\r'));
    const mtime = statSync(file).mtimeMs;
    run();
    assert.equal(statSync(file).mtimeMs, mtime);
    assert.equal(read(), installed);
    run(remove);
    assert.deepEqual(readFileSync(file), Buffer.from(original));
  }
  console.log('PASS existing empty file, LF, CRLF, missing final newline, UTF-8 BOM and idempotence');

  writeFileSync(file, 'Original without a newline');
  run();
  writeFileSync(file, read()+'Next instruction');
  run(remove);
  assert.equal(read(), 'Original without a newline\r\nNext instruction');

  const outside = '项目前文\n'+created+'末尾';
  writeFileSync(file, outside);
  run();
  assert.equal(read(), outside);
  version('v2');
  run();
  assert.equal(read().replace('v2','v1').replace(/[A-F0-9]{64}/, 'HASH'),
    outside.replace(/[A-F0-9]{64}/, 'HASH'));
  assert.match(read(), /desktop_status v2/);
  unlinkSync(skill);
  run(remove);
  assert.equal(read(), '项目前文\n末尾');
  version('v2');
  console.log('PASS upgrade keeps surrounding edits and removal works without the skill');

  for (const invalid of [created+created, created.replace('v1','edited'),
    created.slice(0,-15), Buffer.from([0xc0,0xff]), Buffer.from('test','utf16le')]) {
    writeFileSync(file, invalid);
    run([], true);
    run(remove, true);
    assert.deepEqual(readFileSync(file), Buffer.from(invalid));
  }
  unlinkSync(file);
  const other = join(root, 'other.md');
  writeFileSync(other, 'unrelated');
  linkSync(other, file);
  run([], true);
  assert.equal(read(), 'unrelated');
  unlinkSync(file);
  const alias = join(root, 'junction');
  symlinkSync(project, alias, 'junction');
  try { run([], true, alias) } finally { unlinkSync(alias) }
  assert.deepEqual(readdirSync(project), []);
  console.log('PASS custom edits, broken markers, non-UTF-8, hard links and junctions refused');

  copyFileSync(new URL('./skills/quiet-desktop/SKILL.md',import.meta.url), skill);
  run();
  const rules = read();
  const bundled = readFileSync(skill, 'utf8');
  const usage = readFileSync(new URL('./skills/quiet-desktop/references/usage.md',import.meta.url), 'utf8');
  for (const doc of [rules, usage]) {
    for (const field of ['desktop_status','autoLaunch.folder','autoLaunch.projects','scope=folder','scope=local','desktop_start','mode="app"',
      'path','pick','consent=granted','consent=form','consent=chat','consent=blocked','不再主动提示',
      'projectConsent=form','projectConsent=chat','projectConsent=blocked','pending','保留已有项目','已匹配直接启动，忽略 `projectConsent`',
      'mode="existing"','existingProjects','v1/v2','isolated=false','禁止截图、坐标输入和前台操作',
      'desktop_plan','token','expectName','ToggleState_On','ToggleState_Off','只解除关联，不关闭程序',
      '项目根目录','真实文件和网络','新增或替换','只提供「同意」「暂不允许」','回读','旧版'])
      assert(doc.includes(field), 'missing app guidance: '+field);
  }
  assert.match(bundled, /--allow-project/);
  assert(usage.includes(String.raw`-AllowProject 'D:\项目\示例'`));
  assert.match(usage, /Start-QuietTask existing -Path .* -ProcessId 1234/);
  assert.match(usage, /"mode":"existing","path":".*","pid":1234/);
  assert.deepEqual([...usage.matchAll(/^> - (.+)$/gm)].map(m=>m[1]), ['同意','暂不允许']);
  assert.doesNotMatch(bundled+usage, /--trust-local|-TrustLocalApps|同意本机固定磁盘|授权本机程序/i);
  assert(!rules.includes('description:'));
  assert.match(rules,/无禁用或待审核工具且实例空闲.*只读 .*list_windows.*desktop_status/);
  assert.match(rules,/获得同意且客户端允许本机执行.*核实.*QuietDesktop\.exe.*--allow-project/);
  assert.doesNotMatch(rules, /standalone-skill|scripts\/|references\/usage|-AllowProject|-TrustFolder|-RevokeTrust|--trust-|--revoke-trust/);
  run(remove);
  assert.deepEqual(readdirSync(project), []);
  console.log('PASS project consent and read-only discovery recovery, no installer or global trust commands');

  // Load only pure function declarations. The executable, live windows and user settings are never touched.
  const entry = new URL('./skills/quiet-desktop/scripts/QuietDesktop.ps1',import.meta.url);
  copyFileSync(entry,join(root,'QuietDesktop.ps1'));
  const mock = String.raw`
    $ErrorActionPreference='Stop'
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PWD 'QuietDesktop.ps1'),[ref]$null,[ref]$null)
    foreach($name in 'Resolve-QuietLocalPath','Invoke-QuietTool','Start-QuietTask'){
      $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
      . ([scriptblock]::Create($fn.Extent.Text))
    }
    $connection=@{}
    $image=Join-Path $PWD 'Fixture.exe'
    $toolNames='desktop_start','list_windows','desktop_plan','desktop_stop','desktop_screenshot','desktop_click'
    $calls=[Collections.ArrayList]::new()
    function Send-QuietRpc($method,$params){
      $null=$calls.Add($params)
      $json=switch($params.name){
        'desktop_start' { @{mode='existing';path=$image;pid=1234;ready=$true;isolated=$false;paused=$false}|ConvertTo-Json -Compress }
        'list_windows' { '[{"pid":1234,"window":"W","enabled":true}]' }
        default { '{"ok":true}' }
      }
      @{content=@(@{type='text';text=$json})}
    }
    function Assert-Refused([scriptblock]$request){
      $n=$calls.Count
      try { & $request } catch { if ($calls.Count -eq $n) { return }; throw }
      throw 'invalid request accepted'
    }
    foreach ($bad in $null,0,-1,1.2,'1234',$true,2147483648){
      Assert-Refused { Start-QuietTask existing -Path $image -ProcessId $bad }
    }
    Assert-Refused { Start-QuietTask Existing -Path $image -ProcessId 1234 }
    Assert-Refused { Start-QuietTask existing -ProcessId 1234 }
    Assert-Refused { Start-QuietTask app -Path $image -ProcessId 1234 }
    Assert-Refused { Invoke-QuietTool desktop_start @{mode='existing';pid=1234;path=$image;extra=1} }
    $task=Start-QuietTask existing -Path $image -ProcessId 1234
    if($task.state.isolated -or $task.windows[0].window -ne 'W' -or $calls[0].arguments.pid -ne 1234){throw 'wrong attach'}
    Assert-Refused { Invoke-QuietTool desktop_screenshot @{window='W'} -Png (Join-Path $PWD 'shot.png') }
    Assert-Refused { Invoke-QuietTool desktop_click @{window='W';x=3;y=7} }
    Assert-Refused { Invoke-QuietTool desktop_plan @{window='W';view='V';steps=@(@{action='click';x=3;y=7})} }
    foreach($badStep in @{action='点击';token='T'},@{action='写入';token='T'},@{action='选中';token='T';x=3},@{action='切换';token='T';expectState='On'}){
      Assert-Refused { Invoke-QuietTool desktop_plan @{window='W';view='V';steps=@($badStep)} }
    }
    $steps=@(@{action='点击';token='T';expectName='1'},@{action='选中';token='S'},@{action='写入';token='W';text='A'},@{action='切换';token='B';expectState='ToggleState_On'})
    Assert-Refused { Invoke-QuietTool desktop_plan @{window='W';steps=$steps} }
    Assert-Refused { Invoke-QuietTool desktop_plan @{window='W';view='V';steps=($steps*3)} }
    $null=Invoke-QuietTool desktop_plan @{window='W';view='V';steps=$steps}
    $null=Invoke-QuietTool desktop_stop
    $argsObject='{"mode":"existing","pid":1234,"path":"x"}'|ConvertFrom-Json
    $argsObject.path=$image
    $null=Invoke-QuietTool desktop_start $argsObject
    if($calls.Count -ne 5 -or $calls[4].arguments.path -cne $image){throw 'wrong JSON dispatch'}
  `;
  const r = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(mock,'utf16le').toString('base64')],{cwd:root,windowsHide:true,encoding:'utf8',timeout:10000});
  if(r.error) throw r.error;
  assert.equal(r.status,0,r.stderr);
  console.log('PASS mocked existing-window dispatch, strict PID/mode and no screenshot or coordinate input');
} finally {
  assert.equal(realpathSync(root), root);
  assert.equal(dirname(root), parent);
  rmSync(root, {recursive:true, force:true});
}
