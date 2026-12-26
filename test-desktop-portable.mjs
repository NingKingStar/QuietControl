// Exercise the real archive, but register only with CLI doubles in a private PATH.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';

const root=fileURLToPath(new URL('.',import.meta.url));
const bin=realpathSync(join(root,'bin'));
const version=JSON.parse(readFileSync(join(root,'packaging','plugin.json'),'utf8')).version;
assert.equal(process.argv.length,3,'usage: node test-desktop-portable.mjs <fresh package output folder under bin>');
const output=realpathSync(process.argv[2]);
assert(output.startsWith(bin+'\\'));
const zip=join(output,'QuietControl-Portable-'+version+'-win-x64.zip');
const temp=mkdtempSync(join(bin,'portable 用户 [A&B] '));
const path=join(temp,'test files');
const exe=join(path,'QuietDesktop.exe');
const installed=join(temp,'registration.json');
const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,
  USERPROFILE:temp,HOME:temp,CODEX_HOME:temp,CLAUDE_CONFIG_DIR:temp,APPDATA:temp,LOCALAPPDATA:temp,
  PATH:temp,TEMP:temp,TMP:temp,PATHEXT:'.EXE;.PS1',QC_LOG:installed,QC_ZIP:zip,QC_TARGET:path};
const ps=join(env.WINDIR,'System32','WindowsPowerShell','v1.0','powershell.exe');
function run(app,args,code=0,input='') {
  const r=spawnSync(app,args,{cwd:temp,env,windowsHide:true,encoding:'utf8',timeout:15000,input});
  if(r.error)throw r.error;
  assert.equal(r.status,code,r.stdout+'\n'+r.stderr);
  return r.stdout.trim();
}
const opts=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass'];
const setup=(client,register=false,code=0)=>run(ps,[...opts,'-File',join(path,'Setup.ps1'),
  '-Client',client,...(register?['-Register']:[])],code);
const ms='quiet-desktop';
const flags=['--mcp-desktop','--interactive'];
try {
  const files=['Setup.cmd','Setup.ps1','QuietDesktop.exe','README.md',
    'Set-QuietDesktopRules.ps1','skills/quiet-desktop/SKILL.md'];
  // Read only the files we expect. Never execute arbitrary archive contents.
  env.QC_FILES=files.join(';');
  run(ps,[...opts,'-Command',String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z=[IO.Compression.ZipFile]::OpenRead($env:QC_ZIP)
    try {
      $files=$env:QC_FILES -split ';'
      if ($files.Count -ne $z.Entries.Count) {throw 'unexpected archive items'}
      foreach ($f in $files) {
        $items=@($z.Entries | Where-Object {$_.FullName.Replace('\','/') -ceq $f})
        if ($items.Count -ne 1 -or $items[0].Length -gt 4MB) {throw "unexpected entry $f"}
        $dst=Join-Path $env:QC_TARGET $f
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dst)) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($items[0],$dst)
      }
    }finally{$z.Dispose()}`]);
  for(const f of files){
    const source=f.endsWith('.exe')?join(output,'build'):
      ['Setup.cmd','Setup.ps1','README.md'].includes(f)?join(root,'packaging','portable'):root;
    assert(readFileSync(join(source,f)).equals(readFileSync(join(path,f))),f+' does not match local build');
  }
  assert(setup('Check').includes(ms+' '+version));
  for(const opt of ['--typo','--interactive','--mcp','--fixture','--child-surface']){
    run(exe,[opt],2);
  }
  console.log('PASS packaged files, self-check and invalid launch switches');
  for (const profile of ['VSCode','Cursor','Json','ClaudeCode']){
    const entry={command:exe,args:flags};
    if(profile==='VSCode')entry.type='stdio';
    assert.deepEqual(JSON.parse(setup(profile)),{[profile==='VSCode'?'servers':'mcpServers']:{[ms]:entry}});
  }
  assert.deepEqual(JSON.parse(setup('OpenCode')),{mcp:{servers:{[ms]:{type:'local',command:[exe,...flags]}}}});
  const toml=setup('Toml').split(/\r?\n/);
  assert.equal(toml[0],'[mcp_servers.quiet-desktop]');
  assert.equal(JSON.parse(toml[1].split(' = ')[1]),exe);
  assert.deepEqual(JSON.parse(toml[2].split(' = ')[1]),flags);
  assert(!existsSync(installed));
  console.log('PASS JSON, VS Code and TOML with special characters and spaces');

  const stub=`
if ($args[0] -ne 'mcp') {exit 9}
if ($args[1] -eq 'get') {
    if ($env:QC_FAIL) { Write-Output 'config invalid'; exit 1 }
    if (Test-Path -LiteralPath $env:QC_LOG) {Write-Output 'disabled';exit 0}
    Write-Output "Error: No MCP server named 'quiet-desktop' found."
    exit 1
}
if ($args[1] -ne 'add') {exit 8}
[IO.File]::WriteAllText($env:QC_LOG, (ConvertTo-Json -InputObject $args -Compress))
exit 0`;
  for(const name of ['codex','claude'])writeFileSync(join(temp,name+'.ps1'),stub);
  // Exercise the menu's cancellation path before any registration.
  const menu=['-NoProfile','-ExecutionPolicy','Bypass','-File',join(path,'Setup.ps1'),'-Client','Menu'];
  assert(run(ps,menu,0,'1\r\nN\r\n').includes('Codex'));
  assert(!existsSync(installed));
  env.QC_FAIL='1';
  setup('Codex',true,1);
  assert(!existsSync(installed));
  delete env.QC_FAIL;
  setup('Codex',true);
  assert.deepEqual(JSON.parse(readFileSync(installed)),['mcp','add',ms,'--',exe,...flags]);
  writeFileSync(installed,'keep disabled');
  setup('Codex',true,1);
  assert.equal(readFileSync(installed,'utf8'),'keep disabled');
  rmSync(installed);
  run(ps,menu,0,'2\r\nY\r\n');
  assert.deepEqual(JSON.parse(readFileSync(installed)),
    ['mcp','add','--transport','stdio','--scope','user',ms,'--',exe,...flags]);
  rmSync(installed);
  rmSync(exe);
  setup('Codex',true,1);
  assert(!existsSync(installed));
  console.log('PASS registration arguments, no overwrite on duplicate, probe failure or missing EXE');
}finally{
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),bin);
  rmSync(temp,{recursive:true,force:true});
}
