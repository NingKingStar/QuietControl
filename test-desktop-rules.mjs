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
  assert.match(read(), /desktop_status/);
  assert(!read().includes('description:'));
  assert.doesNotMatch(read(), /standalone-skill|scripts\/|references\/usage/);
  run(remove);
  assert.deepEqual(readdirSync(project), []);
  console.log('PASS bundled skill installs without its YAML metadata');
} finally {
  assert.equal(realpathSync(root), root);
  assert.equal(dirname(root), parent);
  rmSync(root, {recursive:true, force:true});
}
