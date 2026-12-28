// Install from a minimal checkout into a different throwaway profile per case.
// No real client configuration, application launch or picker is needed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,
  readdirSync,realpathSync,renameSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,parse,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=realpathSync(fileURLToPath(new URL('.',import.meta.url)));
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
assert.equal(realpathSync(bin),bin,'refusing a linked bin directory');
const temp=mkdtempSync(join(bin,'install 用户 [A&B] '));
const repo=join(temp,'checkout');
const source=join(repo,'skills','quiet-desktop');
const files=['SKILL.md','references/usage.md','scripts/QuietDesktop.exe','scripts/QuietDesktop.ps1','Viewer.cmd'];
const system=process.env.SystemRoot;
const ps=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');

function checkManifests() {
  const json=path=>JSON.parse(readFileSync(join(root,path),'utf8'));
  const version=json('packaging/plugin.json').version;
  const example=json('mcp.example.json');
  assert.deepEqual(example,json('mcp.desktop.example.json'));
  assert.deepEqual(example,{mcpServers:{'quiet-desktop':{
    command:'C:\\dev\\QuietControl\\QuietDesktop.exe',args:['--mcp-desktop','--interactive']
  }}});
  for (const [catalog,dir] of [['.agents/plugins','.codex-plugin'],['.claude-plugin','.claude-plugin']]) {
    const market=json(catalog+'/marketplace.json');
    assert.equal(market.name,'quietcontrol');
    assert.equal(market.plugins.length,1);
    const [entry]=market.plugins;
    const base=entry.source.path??entry.source;
    assert.equal(base,'./skills');
    const manifest=json(base+'/'+dir+'/plugin.json');
    assert.equal(entry.name,manifest.name);
    assert.equal(manifest.name,'quiet-control');
    assert.equal(manifest.version,version);
    assert.equal(manifest.skills,'./quiet-desktop');
    assert(!manifest.mcpServers,'a plugin must not start a second MCP service');
    for(const file of files) assert(existsSync(join(root,base,manifest.skills,file)));
  }
  const extension=json('gemini-extension.json');
  assert.equal(extension.version,version);
  assert.deepEqual(extension.mcpServers,{'quiet-desktop':{
    command:'${extensionPath}/skills/quiet-desktop/scripts/QuietDesktop.exe',
    args:['--mcp-desktop','--interactive']
  }});
  console.log('PASS single service in MCP examples, native plugin paths and Gemini extension configuration');
}

function checkFreshState(state) {
  assert.deepEqual([state.mode,state.pid,state.ready,state.isolated,state.paused],
    ['idle',0,false,false,false]);
  assert.deepEqual(state.autoLaunch,{enabled:false,scope:'none',folder:null});
  assert.deepEqual(state.existingProjects,[]);
  assert.equal(state.consent,'chat');
  assert.equal(state.projectConsent,'chat');
}

function profile(name) {
  const home=join(temp,name);
  const cwd=join(home,'work');
  const appData=join(home,'roaming');
  const local=join(home,'local');
  const scratch=join(home,'tmp');
  for(const dir of [cwd,appData,local,scratch]) mkdirSync(dir,{recursive:true});
  const drive=parse(home).root.slice(0,2);
  const env={SystemRoot:system,WINDIR:system,OS:'Windows_NT',
    PATH:join(system,'System32')+';'+dirname(ps),PATHEXT:'.EXE;.PS1',
    HOME:home,USERPROFILE:home,HOMEDRIVE:drive,HOMEPATH:home.slice(drive.length),
    APPDATA:appData,LOCALAPPDATA:local,TEMP:scratch,TMP:scratch};
  function verifyNoSettings() {
    assert.deepEqual(readdirSync(cwd),[],'installer or self-check wrote to the working project');
    const settings=readdirSync(home,{recursive:true}).filter(p=>
      ['auto-launch.txt','mcp.json','.mcp.json','settings.json','config.toml'].includes(basename(p).toLowerCase()));
    assert.deepEqual(settings,[],name+' unexpectedly created a grant or client settings');
  }
  function run(args=[],fail=false) {
    const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-File',join(repo,'install.ps1'),'-Legacy',...args],{cwd,env,windowsHide:true,encoding:'utf8',timeout:25000});
    if(r.error) throw r.error;
    assert(Number.isInteger(r.status) && (r.status!==0)===fail,
      JSON.stringify({name,args,fail,status:r.status,stdout:r.stdout,stderr:r.stderr}));
    verifyNoSettings();
    return r.stdout.trim();
  }
  function selfCheck(dir) {
    const launcher=join(dir,'scripts','QuietDesktop.ps1');
    const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',launcher,'-Check'],
      {cwd,env,windowsHide:true,encoding:'utf8',timeout:25000});
    if(r.error) throw r.error;
    assert.equal(r.status,0,r.stderr);
    const hello=JSON.parse(r.stdout);
    assert.equal(hello.ok,true);
    assert.equal(hello.server.name,'quiet-desktop');
    checkFreshState(hello.state);
    verifyNoSettings();
  }
  function verify(dir) {
    const found=readdirSync(home,{recursive:true}).filter(p=>files.some(f=>basename(f)===basename(p)));
    const expected=dir ? files.map(f=>relative(home,join(dir,f))) : [];
    assert.deepEqual(found.sort(),expected.sort(),name+' installed in unexpected locations');
    if(dir) for(const f of files)
      assert.deepEqual(readFileSync(join(dir,f)),readFileSync(join(source,f)),name+' '+f);
  }
  return {home,env,run,verify,selfCheck,verifyNoSettings};
}

try {
  checkManifests();
  for(const file of ['install.ps1',...files.map(f=>'skills/quiet-desktop/'+f)]) {
    const target=join(repo,file);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(join(root,file),target);
  }

  const plain=profile('generic');
  const dest=join(plain.home,'.agents','skills','quiet-desktop');
  plain.run();
  plain.verify(dest);
  plain.selfCheck(dest);
  console.log('PASS clean installed skill self-check, idle and no project grants or client settings');
  const installed=files.map(f=>join(dest,f));
  for(const f of installed) utimesSync(f,1000000000,1000000000);
  const modified=()=>installed.map(f=>statSync(f).mtimeMs);
  const before=modified();
  plain.run();
  plain.verify(dest);
  assert.deepEqual(modified(),before,'unmodified installation was rewritten');
  plain.run(['-Client','Codex']);
  plain.verify(dest);
  assert.deepEqual(modified(),before,'shared user installation was rewritten');
  console.log('PASS default user skill, minimal checkout, unrelated cwd, idempotent reinstall');

  const codex=profile('codex');
  codex.env.CODEX_THREAD_ID='installer-test';
  codex.env.CODEX_HOME=join(codex.home,'custom codex');
  codex.run();
  codex.verify(join(codex.env.CODEX_HOME,'skills','quiet-desktop'));

  const defaultCodex=profile('default codex');
  defaultCodex.env.CODEX_THREAD_ID='installer-test';
  defaultCodex.run();
  defaultCodex.verify(join(defaultCodex.home,'.codex','skills','quiet-desktop'));

  const claude=profile('claude');
  claude.env.CLAUDECODE='1';
  claude.env.CLAUDE_CONFIG_DIR=join(claude.home,'custom claude');
  claude.run();
  claude.verify(join(claude.env.CLAUDE_CONFIG_DIR,'skills','quiet-desktop'));

  const manual=profile('explicit');
  manual.env.CODEX_THREAD_ID='installer-test';
  manual.env.CODEX_HOME=join(manual.home,'not selected');
  manual.run(['-Client','Claude']);
  manual.verify(join(manual.home,'.claude','skills','quiet-desktop'));

  const opencode=profile('opencode');
  opencode.env.XDG_CONFIG_HOME=join(opencode.home,'custom xdg');
  opencode.run(['-Client','OpenCode']);
  opencode.verify(join(opencode.env.XDG_CONFIG_HOME,'opencode','skills','quiet-desktop'));
  console.log('PASS Codex, Claude and OpenCode user paths, custom homes and explicit client override');

  const homes={Qwen:'.qwen',Kimi:'.kimi-code',TraeCN:'.trae-cn',TraeCLI:'.trae',
    CodeBuddy:'.codebuddy',Qoder:'.qoder',CodeArts:'.codeartsdoer'};
  for (const [client,subdir] of Object.entries(homes)) {
    const p=profile(client);
    p.run(['-Client',client]);
    p.verify(join(p.home,subdir,'skills','quiet-desktop'));
  }
  const qwen=profile('Qwen custom');
  qwen.env.QWEN_CODE='1';
  qwen.env.QWEN_HOME=join(qwen.home,'qwen profile');
  qwen.run();
  qwen.verify(join(qwen.env.QWEN_HOME,'skills','quiet-desktop'));
  const kimi=profile('Kimi custom');
  kimi.env.KIMI_CODE_HOME=join(kimi.home,'kimi profile');
  kimi.run();
  kimi.verify(join(kimi.env.KIMI_CODE_HOME,'skills','quiet-desktop'));
  console.log('PASS Chinese client skill paths and custom Qwen and Kimi profiles');

  // Only the MCP route needs the portable setup implementation.
  const setup='packaging/portable/Setup.ps1';
  mkdirSync(dirname(join(repo,setup)),{recursive:true});
  copyFileSync(join(root,setup),join(repo,setup));
  const mcp=profile('MCP only');
  const options=client=>['-Mode','MCP','-Client',client];
  const name='quiet-desktop',flags=['--mcp-desktop','--interactive'];
  const entry=JSON.parse(mcp.run(options('Json'))).mcpServers[name];
  const exe=entry.command;
  assert(exe.startsWith(join(mcp.env.LOCALAPPDATA,'QuietControl','mcp')+'\\'));
  assert.deepEqual(readFileSync(exe),readFileSync(join(source,'scripts','QuietDesktop.exe')));
  assert.deepEqual(entry,{command:exe,args:flags});
  assert.deepEqual(JSON.parse(mcp.run(options('VSCode'))),{servers:{[name]:{...entry,type:'stdio'}}});
  assert.deepEqual(JSON.parse(mcp.run(options('Cursor'))),{mcpServers:{[name]:entry}});
  for(const client of ['Qwen','Kimi','Qoder','CodeArts','TraeCLI']) {
    assert.deepEqual(JSON.parse(mcp.run(options(client))),{mcpServers:{[name]:entry}});
  }
  assert.deepEqual(JSON.parse(mcp.run(options('CodeBuddy'))),{mcpServers:{[name]:{...entry,type:'stdio'}}});
  mcp.run(options('TraeCN'),true); // This profile deliberately contains spaces.
  assert.deepEqual(JSON.parse(mcp.run(options('OpenCode'))),{mcp:{servers:{[name]:{type:'local',command:[exe,...flags]}}}});
  assert.equal(JSON.parse(mcp.run(options('Codex')).split(/\r?\n/)[1].split(' = ')[1]),exe);
  assert(!existsSync(join(mcp.home,'.agents')));
  mcp.run(['-Client','Codex','-Register'],true);
  mcp.run([...options('VSCode'),'-Register'],true);
  const log=join(mcp.home,'registration.json');
  mcp.env.QC_LOG=log;
  mcp.env.PATH=mcp.home+';'+mcp.env.PATH;
  for(const tool of ['codex','claude'])writeFileSync(join(mcp.home,tool+'.ps1'),`
    if ($args[1] -eq 'get') { Write-Output "No MCP server named 'quiet-desktop' found."; exit 1 }
    if ($args[1] -ne 'add') { exit 2 }
    [IO.File]::WriteAllText($env:QC_LOG, (ConvertTo-Json -InputObject $args -Compress))
    exit 0`);
  mcp.run(options('Claude'));
  assert(!existsSync(log));
  for (const client of ['Codex','Claude']) {
    mcp.run([...options(client),'-Register']);
    const prefix=client==='Codex'?[]:['--transport','stdio','--scope','user'];
    assert.deepEqual(JSON.parse(readFileSync(log)),['mcp','add',...prefix,name,'--',exe,...flags]);
  }
  // Unavailable checkout must not break a client's stored command.
  const away=join(temp,'detached');
  renameSync(repo,away);
  try {
    const calls=[
      {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},
        clientInfo:{name:'quiet-install-test',version:'1'}}},
      {method:'notifications/initialized'},
      {id:2,method:'tools/list',params:{}},
      {id:3,method:'tools/call',params:{name:'desktop_status',arguments:{}}}
    ].map(msg=>JSON.stringify({jsonrpc:'2.0',...msg})).join('\n')+'\n';
    const r=spawnSync(exe,entry.args,{cwd:mcp.home,env:mcp.env,windowsHide:true,encoding:'utf8',
      input:calls,timeout:12000});
    assert.equal(r.status,0,r.stderr);
    const [init,list,status]=r.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line).result);
    assert.equal(init.serverInfo.name,name);
    assert.equal(list.tools.length,10);
    assert.equal(status.isError,false);
    checkFreshState(JSON.parse(status.content[0].text));
    mcp.verifyNoSettings();
  } finally { renameSync(away,repo); }
  appendFileSync(exe,'modified');
  mcp.run(options('Json'),true);
  console.log('PASS standalone MCP configs, stable user path, opt-in registration and tamper check');

  appendFileSync(join(dest,'SKILL.md'),'\nLocal instructions\n');
  const snapshot=installed.map(f=>readFileSync(f));
  plain.run([],true);
  assert.deepEqual(installed.map(f=>readFileSync(f)),snapshot,'existing files were replaced');
  const broken=profile('corrupt');
  appendFileSync(join(source,'scripts','QuietDesktop.exe'),'corrupt');
  broken.run([],true);
  broken.verify();
  assert(!existsSync(join(broken.home,'.agents','skills','quiet-desktop')));
  console.log('PASS local edits preserved and mismatched runtime rejected before installation');
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),bin);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
