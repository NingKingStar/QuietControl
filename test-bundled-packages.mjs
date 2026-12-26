// A minimal checkout with no compiler script, source files or interop DLL.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,
  readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=realpathSync(fileURLToPath(new URL('.',import.meta.url)));
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
assert.equal(realpathSync(bin),bin);
const repo=mkdtempSync(join(bin,'bundled 用户 [A&B] '));
const skill='skills/quiet-desktop';
const exe='QuietDesktop.exe';
const buildScript='package-desktop.ps1';
const manifests=['packaging/plugin.json','packaging/mcpb/manifest.json'];
const version=JSON.parse(readFileSync(join(root,manifests[0]),'utf8')).version;
const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
function pack(name,error) {
  const target=join(repo,name);
  const child=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
    '-File',join(repo,buildScript),'-UseBundledRuntime','-OutputDirectory',target],
    {cwd:repo,windowsHide:true,encoding:'utf8',timeout:30000});
  if(child.error) throw child.error;
  if(error) {
    assert.equal(child.status,1,child.stdout);
    assert.match(child.stderr.replace(/\s+/g,''),error);
    assert(!existsSync(target),'invalid runtime created output');
  } else assert.equal(child.status,0,child.stderr);
  return target;
}
try {
  for(const file of [
    buildScript,'Set-QuietDesktopRules.ps1',...manifests,'packaging/.kettu/listing.json',
    'packaging/mcp.json','packaging/README.md','packaging/portable/README.md',
    'packaging/portable/Setup.ps1','packaging/portable/Setup.cmd',
    skill+'/SKILL.md',skill+'/scripts/QuietDesktop.ps1',skill+'/scripts/'+exe
  ]) {
    const path=join(repo,file);
    mkdirSync(dirname(path),{recursive:true});
    copyFileSync(join(root,file),path);
  }
  const runtime=join(repo,skill,'scripts',exe);
  const out=pack('packages');
  assert.deepEqual(readdirSync(join(out,'build')),[exe]);
  for(const folder of ['build','quiet-control','portable','claude-desktop'])
    assert.deepEqual(readFileSync(join(out,folder,exe)),readFileSync(runtime));
  for(const [name,ext] of [['Portable','zip'],['Kettu','zip'],['ClaudeDesktop','mcpb']])
    assert(existsSync(join(out,'QuietControl-'+name+'-'+version+'-win-x64.'+ext)));
  console.log('PASS three packages from the pinned runtime without a build');

  for(const file of manifests) {
    const path=join(repo,file);
    const manifest=JSON.parse(readFileSync(path,'utf8'));
    manifest.version='999.99.99';
    writeFileSync(path,JSON.stringify(manifest));
  }
  pack('wrong-version',/versionsdiffer/);
  for(const file of manifests) copyFileSync(join(root,file),join(repo,file));
  appendFileSync(runtime,'modified');
  pack('wrong-hash',/mismatchedQuietDesktop\.exe/);
  console.log('PASS mismatched version and changed executable rejected before packaging');
} finally {
  assert.equal(realpathSync(repo),repo);
  assert.equal(dirname(repo),bin);
  rmSync(repo,{recursive:true,force:true,maxRetries:3});
}
