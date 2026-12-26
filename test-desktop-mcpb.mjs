// Windows only. Verify a freshly built MCPB without installing Claude Desktop.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('.',import.meta.url));
const bin=realpathSync(join(root,'bin'));
assert.equal(bin,join(realpathSync(root),'bin'),'refusing a linked test directory');
assert.equal(process.argv.length,3,'usage: node test-desktop-mcpb.mjs <package.mcpb>');
const bundle=realpathSync(process.argv[2]);
assert.match(bundle,/\.mcpb$/i);
const expected=JSON.parse(readFileSync(join(root,'packaging/mcpb/manifest.json'),'utf8'));
assert.equal(expected.version,JSON.parse(readFileSync(join(root,'packaging/plugin.json'),'utf8')).version);
// Only run files matching a local build under the repository's bin directory.
const out=dirname(bundle);
const build=realpathSync(join(out.startsWith(bin+'\\') && existsSync(join(out,'build'))
  ? out : join(bin,'v'+expected.version),'build'));
assert(build.startsWith(bin+'\\'));
const dir=mkdtempSync(join(bin,'mcpb 测试-'));
try {
  // Pass paths as data, reject extra entries and extract to known file names.
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip=[IO.Compression.ZipFile]::OpenRead($env:QC_BUNDLE)
    try {
      if ($zip.Entries.Count -ne 2) { throw 'Unexpected bundle contents' }
      foreach ($name in 'manifest.json','QuietDesktop.exe') {
        $entry=$zip.GetEntry($name)
        if (!$entry -or $entry.Length -gt 4MB) { throw "Invalid bundle entry $name" }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $env:QC_DEST $name))
      }
    } finally { $zip.Dispose() }`],
    {windowsHide:true,timeout:15000,env:{...process.env,QC_BUNDLE:bundle,QC_DEST:dir}});
  assert(readFileSync(join(dir,'QuietDesktop.exe')).equals(readFileSync(join(build,'QuietDesktop.exe'))),
    'QuietDesktop.exe differs from the local build');
  const manifest=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'));
  assert.deepEqual(manifest,expected);
  assert.deepEqual(manifest.compatibility.platforms,['win32']);
  assert.equal(manifest.tools_generated,true);
  const args=['--mcp-desktop','--interactive'];
  assert.deepEqual(manifest.server,{type:'binary',entry_point:'QuietDesktop.exe',
    mcp_config:{command:'${__dirname}/QuietDesktop.exe',args}});
  const command=manifest.server.mcp_config.command.replace('${__dirname}',()=>dir);
  assert.equal(resolve(command),join(dir,'QuietDesktop.exe'));

  const requests=[
    {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'mcpb-test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list',params:{}},
    {id:3,method:'tools/call',params:{name:'desktop_status',arguments:{}}}
  ];
  const input=requests.map(r=>JSON.stringify({jsonrpc:'2.0',...r})+'\n').join('');
  const output=execFileSync(command,args,{cwd:bin,windowsHide:true,input,encoding:'utf8',timeout:12000});
  const replies=output.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.deepEqual(replies.map(r=>r.id),[1,2,3]);
  const [init,tools,status]=replies.map(r=>r.result);
  assert.equal(init.serverInfo.name,manifest.name);
  assert.equal(init.serverInfo.version,manifest.version);
  assert.match(init.instructions,/desktop_status/);
  assert.equal(tools.tools.length,10);
  assert(tools.tools.some(t=>t.name==='desktop_start'));
  assert.equal(status.isError,false);
  const s=JSON.parse(status.content[0].text);
  assert.deepEqual([s.mode,s.pid,s.ready,s.isolated,s.paused],['idle',0,false,false,false]);
  console.log('PASS MCPB archive, local binary match, portable command, handshake, 10 tools and idle status');
} finally {
  assert.equal(realpathSync(dir),dir);
  assert.equal(dirname(dir),bin);
  rmSync(dir,{recursive:true,force:true});
}
