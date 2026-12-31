// Only the test copy of the installer has failure injection points. All data and
// locks live in the disposable profile created by test-install-rust.mjs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {appendFileSync,copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,
    realpathSync,renameSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';

const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex').toUpperCase();
const content=path=>readFileSync(path,'utf8');
export function testRecovery({home,profileFor,zip,run,ps,bin}){
    const harness=join(home,'fault-fixture'),script=join(harness,'install.ps1');
    mkdirSync(join(harness,'packaging'),{recursive:true});
    copyFileSync('install.ps1',script);
    copyFileSync('packaging/install-rust.ps1',join(harness,'packaging/install-rust.ps1'));
    const source=content('packaging/install-state.ps1');
    function inject(needle,replacement){
        assert.equal(source.split(needle).length,2,'missing or ambiguous fixture insertion');
        writeFileSync(join(harness,'packaging/install-state.ps1'),source.replace(needle,()=>replacement));
    }
    const move='[IO.Directory]::Move($plan.new,$plan.to)';
    const stamp='else{[IO.File]::Move("$($plan.stamp).$id",$plan.stamp)}';
    const exit='[Environment]::Exit(73)';
    const bad=join(harness,'damaged.zip');
    writeFileSync(bad,'intentionally invalid');
    function setup(label){
        const profile=profileFor(label);
        const root=join(profile.LOCALAPPDATA,'QuietControl/rust'), live=join(root,'current');
        const journal=join(root,'pending-install.json'),selection=join(root,'selected-release.sha256');
        const skills=join(profile.USERPROFILE,'.agents/skills');
        const dirs=[join(skills,'quiet-desktop'),join(skills,'quiet-web'),live];
        const exe=join(live,'quiet-rust.exe');
        const snapshot=()=>[...dirs.map(d=>sha(d+'.quietcontrol.sha256')),
            ...dirs.slice(0,2).map(d=>sha(join(d,'SKILL.md'))),sha(exe),sha(join(live,'checksums.json')),content(selection)];
        function attempt(archive,error=null,copy=false){
            return run(['-Client','Kettu'],error,archive,profile,copy?script:undefined);
        }
        function verify(archive){
            assert(!existsSync(journal));
            assert.equal(content(selection),sha(archive));
            const sums=JSON.parse(content(join(live,'checksums.json')));
            assert.equal(sha(exe),sums['quiet-desktop']);
            for(const name of ['quiet-desktop','quiet-web']){
                assert.equal(sha(join(skills,name,'SKILL.md')),sha(join(live,'skills',name,'SKILL.md')));
            }
        }
        return {profile,root,journal,selection,dirs,exe,snapshot,attempt,verify};
    }
    const fresh=setup('First interrupted install');
    inject(move,move+'\n            '+exit);
    fresh.attempt(zip,73,true);
    assert(existsSync(fresh.journal)&&existsSync(fresh.dirs[0])&&!existsSync(fresh.exe));
    fresh.attempt(bad,/SHA256 mismatch/);
    assert(!fresh.dirs.some(d=>existsSync(d)||existsSync(d+'.quietcontrol.sha256')));
    assert(!existsSync(fresh.journal)&&!existsSync(fresh.selection));
    inject(stamp,stamp+"\n            throw 'Simulated marker fault'");
    fresh.attempt(zip,/Simulated marker fault/,true);
    assert(!fresh.dirs.some(d=>existsSync(d)||existsSync(d+'.quietcontrol.sha256')));
    assert(!existsSync(fresh.journal)&&!existsSync(fresh.selection));
    fresh.attempt(zip);
    fresh.verify(zip);
    console.log('PASS first-install crash, marker fault, rollback and normal retry');
    const outside=join(home,'unrelated content'),link=join(fresh.dirs[1],'linked folder');
    mkdirSync(outside);
    writeFileSync(join(outside,'keep'),'unchanged');
    symlinkSync(outside,link,'junction');
    try{
        fresh.attempt(zip,/Unexpected link/);
        assert.equal(content(join(outside,'keep')),'unchanged');
        assert(!existsSync(fresh.journal));
    }finally{
        assert(lstatSync(link).isSymbolicLink()&&realpathSync(link)===outside);
        unlinkSync(link);
    }
    const pin=content(fresh.selection);
    writeFileSync(fresh.selection,'unknown release');
    fresh.attempt(null,/Unknown release selection/);
    assert.equal(content(fresh.selection),'unknown release');
    writeFileSync(fresh.selection,pin);
    fresh.verify(zip);
    console.log('PASS junction rejection and unknown release selection preserved');
    const prior=join(bin,'QuietControl-Rust-win-x64-preview.2.zip');
    const initial=join(bin,'QuietControl-Rust-win-x64-preview.zip');
    if(!existsSync(prior)||!existsSync(initial)||sha(prior)===sha(zip)){
        console.log('SKIP historical archive upgrade, interrupted replacement and downgrade');
        return;
    }
    const test=setup('Update and restore');
    const {root,journal,selection,dirs,exe,snapshot,attempt,verify,profile}=test;
    attempt(initial);
    verify(initial);
    const preview3=join(bin,'QuietControl-Rust-win-x64-preview.3.zip');
    if(existsSync(preview3)&&sha(preview3)!==sha(zip)){
        attempt(preview3);
        verify(preview3);
        const old=snapshot();
        attempt(zip);
        verify(zip);
        attempt(preview3);
        attempt(null);
        verify(preview3);
        assert.deepEqual(snapshot(),old,'prior desktop Skill and selected release not restored');
        console.log('PASS preview 3 upgrade, downgrade and selected cache reuse');
    }
    attempt(prior);
    verify(prior);
    const before=snapshot();
    // No replacement while the old application or a competing installer has an open file.
    for(const path of [exe,join(root,'install.lock')]){
        const code=String.raw`$ErrorActionPreference='Stop'
$hold=[IO.File]::Open($env:QC_HOLD,'Open','Read','Read')
try{
    try{& $env:QC_SCRIPT -Client Kettu -Archive $env:QC_ARCHIVE}
    catch{
        $cause=$_.Exception.GetBaseException()
        if(($cause.HResult -band 65535) -notin 32,33){throw}
        'SHARING_VIOLATION'
    }
}finally{$hold.Dispose()}`;
        const locked=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',code],{
            env:{...profile,QC_SCRIPT:resolve('install.ps1'),QC_ARCHIVE:zip,QC_HOLD:path},
            cwd:profile.USERPROFILE,encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(locked.status,0,locked.stderr);
        assert.match(locked.stdout,/SHARING_VIOLATION/);
        assert(!existsSync(journal));
        assert.deepEqual(snapshot(),before);
    }
    console.log('PASS previous releases, live file lock and concurrent install lock');
    inject(move,'if($plan.to -eq $live){'+exit+'}\n            '+move);
    attempt(zip,73,true);
    assert(existsSync(journal)&&!existsSync(exe));
    const intact=content(journal),data=JSON.parse(intact);
    assert(data.items.length>=2&&data.items[0].destination===dirs[0]);
    const changed=join(dirs[0],'SKILL.md'),bytes=readFileSync(changed);
    const unrelated=join(home,'unrelated directory');
    mkdirSync(unrelated);
    const keep=join(unrelated,'keep');
    writeFileSync(keep,'preserve-me');
    data.items.at(-1).destination=unrelated;
    writeFileSync(journal,JSON.stringify(data));
    attempt(zip,/Unexpected installation record/);
    assert.equal(content(keep),'preserve-me');
    assert.deepEqual(readFileSync(changed),bytes);
    assert(!existsSync(exe)&&existsSync(journal));
    writeFileSync(journal,intact);
    appendFileSync(changed,'user modification');
    attempt(zip,/Changed or missing installation data/);
    assert(content(changed).endsWith('user modification'));
    assert(!existsSync(exe)&&existsSync(journal));
    writeFileSync(changed,bytes);
    run(['-Client','Cursor'],/Interrupted installation for Kettu/,zip,profile);
    assert(!existsSync(exe)&&existsSync(journal));
    attempt(bad,/SHA256 mismatch/);
    assert.deepEqual(snapshot(),before);
    verify(prior);
    console.log('PASS interrupted upgrade, journal target, client and changed-file protection');
    inject(stamp,stamp+"\n            throw 'Simulated marker fault'");
    attempt(zip,/Simulated marker fault/,true);
    verify(prior);
    assert.deepEqual(snapshot(),before);
    inject(stamp,stamp+'\n            '+exit);
    attempt(zip,73,true);
    assert(existsSync(journal));
    const undo='if($p.hasNew){[IO.Directory]::Move($p.to,$p.new)}';
    inject(undo,undo+'\n            '+exit);
    attempt(zip,73,true);
    assert(existsSync(journal));
    attempt(bad,/SHA256 mismatch/);
    verify(prior);
    assert.deepEqual(snapshot(),before);
    const commit='        Set-Selection\n';
    const key=source.includes(commit)?commit:'        Set-Selection\r\n';
    inject(key,key+'        '+exit+'\n');
    attempt(zip,73,true);
    assert(existsSync(journal)&&content(selection)===sha(zip));
    attempt(bad,/SHA256 mismatch/);
    verify(zip);
    console.log('PASS interrupted marker update, interrupted rollback and durable commit');
    attempt(prior);
    verify(prior);
    attempt(null);
    assert.deepEqual(snapshot(),before);
    const cache=join(root,sha(prior)+'.zip');
    renameSync(cache,cache+'.displaced');
    attempt(null,/Missing selected offline release/);
    assert.deepEqual(snapshot(),before);
    renameSync(cache+'.displaced',cache);
    appendFileSync(cache,'corrupt');
    attempt(null,/SHA256 mismatch/);
    assert.deepEqual(snapshot(),before);
    const corrupt=sha(cache);
    attempt(prior);
    assert.equal(sha(cache),sha(prior));
    assert(readdirSync(root).some(n=>n.endsWith('.bad')&&sha(join(root,n))===corrupt));
    attempt(zip);
    attempt(null);
    verify(zip);
    console.log('PASS explicit downgrade, selected offline reuse, missing cache and verified repair');
}
