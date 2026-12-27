// Analyze private working set of the controller chain, excluding the demo app.
// The elapsed time includes test driver I/O and both control reads.
import {readFileSync} from 'node:fs';

const groups=new Map();
for(const file of process.argv.slice(2)){
  for(const row of JSON.parse(readFileSync(file,'utf8'))){
    if(row.name==='app') continue;
    const key=[file,row.index,row.mode,row.label].join('|');
    if(!groups.has(key)) groups.set(key,{
      run:row.index,mode:row.mode,phase:row.label,privateMiB:0,
      machineCpuPct:0,startupMs:row.startupMs,wallMs:row.wall
    });
    const stat=groups.get(key);
    stat.privateMiB=+(stat.privateMiB+row.privateWsMiB).toFixed(1);
    stat.machineCpuPct=+(stat.machineCpuPct+row.cpuPct).toFixed(3);
    if(row.label==='continuous') stat.msPerPair=+(row.wall/30).toFixed(2);
  }
}
console.table([...groups.values()]);
