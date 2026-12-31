// Developer-only round trip. Use the client in the same blank profile that
// received the install. No model turns or approval requests. Only the explicit
// --fixture option can start an application, the bundled private project form.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,realpathSync} from 'node:fs';
import {dirname,join,basename} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

function localStream(file,args,{env,work}) {
    const child=spawn(file,args,{env,cwd:work,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const done=once(child,'close');
    done.catch(()=>{});
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    child.stderr.resume();
    child.stdin.on('error',()=>{});
    const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n');
    async function read(until){
        let timer;
        try{
            const r=await Promise.race([lines.next(),new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('Client reply timeout')),Math.max(1,until-Date.now()));
            })]);
            assert(!r.done,'local client disconnected');
            return JSON.parse(r.value);
        }finally{clearTimeout(timer);}
    }
    async function close(){
        child.stdin.end();
        const limit=setTimeout(()=>{if(child.exitCode===null)child.kill();},12000);
        try{
            const [exit]=await done;
            assert.equal(exit,0,'client shutdown failed');
        }finally{clearTimeout(limit);}
    }
    return {read,send,close,pid:child.pid};
}

const spec={'quiet-desktop':['desktop_status',10],'quiet-web':['web_status',7]};
function idle(name,response){
    assert(!response.isError);
    const text=response.content.find(r=>r.type==='text')?.text;
    assert(text);
    const data=JSON.parse(text);
    if(name==='quiet-desktop'){
        assert(data.mode==='idle'&&data.pid===0&&!data.ready&&!data.isolated&&!data.paused);
        assert.equal(data.autoLaunch.enabled,false);
        assert.deepEqual(data.existingProjects,[]);
    }else{
        assert(!data.active&&!data.privateStation&&!data.approvalFailed&&data.pid===null);
    }
}

export async function codexDiscovery(ctx){
    const {command,env,work,names,config}=ctx;
    assert.equal(env.CODEX_HOME,config);
    assert(!existsSync(join(config,'auth.json')));
    const npm=basename(command).toLowerCase()==='codex.ps1';
    const js=join(dirname(command),'node_modules','@openai','codex','bin','codex.js');
    if(npm)assert(existsSync(js),'expected the Codex npm launcher');
    const {send,read,close,pid}=localStream(npm?process.execPath:command,
        [...(npm?[js]:[]),'app-server','--listen','stdio://'],ctx);
    let id=0;
    const rpc=async(method,params)=>{
        send({jsonrpc:'2.0',id:++id,method,params});
        const until=Date.now()+30000;
        while(Date.now()<until){
            const row=await read(until);
            if(row.id===undefined)continue;
            assert(!row.method,'client requested input or approval, stopped');
            assert.equal(row.id,id);
            assert(!row.error,method+' rejected, code '+row.error?.code);
            return row.result;
        }
        throw Error('client timed out: '+method);
    };
    const evidence={discovered:[],connected:[],tools:{},idle:[]};
    try{
        await rpc('initialize',{clientInfo:{name:'qc_private_check',version:'1'},
            capabilities:{experimentalApi:true,explicitGatewayOauth:true}});
        send({jsonrpc:'2.0',method:'initialized'});
        const found=await rpc('skills/list',{cwds:[work],forceReload:true});
        const account=found.data.find(r=>realpathSync(r.cwd)===work);
        assert(account);
        for(const name of names){
            const matches=account.skills.filter(s=>s.name===name);
            assert.equal(matches.length,1,'missing or duplicate '+name);
            assert(matches[0].enabled);
            assert.equal(realpathSync(matches[0].path),join(config,'skills',name,'SKILL.md'));
            evidence.discovered.push(name);
        }
        console.log('PASS Codex skills/list',evidence.discovered.join(' '));
        const session=await rpc('thread/start',{cwd:work,ephemeral:true,sandbox:'read-only'});
        const threadId=session.thread.id;
        assert(threadId && session.thread.turns.length===0);
        const listing=await rpc('mcpServerStatus/list',{detail:'full',threadId});
        assert(!listing.nextCursor);
        for(const name of names){
            const hits=listing.data.filter(r=>r.name===name);
            assert.equal(hits.length,1,'unexpected MCP entry count');
            const server=hits[0],[tool,count]=spec[name];
            assert.equal(server.runtimeStatus,'connected',name+' is not connected');
            assert(!server.toolsError && Object.hasOwn(server.tools,tool));
            assert.equal(Object.keys(server.tools).length,count);
            evidence.connected.push(name);
            evidence.tools[name]=count;
            const res=await rpc('mcpServer/tool/call',{server:name,threadId,tool,arguments:{}});
            idle(name,res);
            evidence.idle.push(name);
            console.log('PASS Codex MCP',name,count,tool);
        }
        if(ctx.exercise)await ctx.exercise(rpc,threadId,pid);
        return evidence;
    }finally{await close();}
}

export async function claudeDiscovery(ctx){
    const {command,env,names,config}=ctx;
    assert.equal(env.CLAUDE_CONFIG_DIR,config);
    assert(!existsSync(join(config,'.credentials.json')));
    assert.equal(basename(command).toLowerCase(),'claude.exe');
    const {send,read,close}=localStream(command,['--print','--input-format','stream-json',
        '--output-format','stream-json','--verbose','--no-session-persistence','--setting-sources','user'],ctx);
    let request=0;
    async function control(subtype){
        assert(['initialize','mcp_status'].includes(subtype));
        const request_id='qc-'+(++request);
        send({type:'control_request',request_id,request:{subtype}});
        const deadline=Date.now()+25000;
        while(Date.now()<deadline){
            const event=await read(deadline);
            assert(event.type!=='control_request','client requested input or approval, stopped');
            if(event.type!=='control_response')continue;
            assert.equal(event.response.request_id,request_id);
            assert.equal(event.response.subtype,'success','local request failed: '+subtype);
            return event.response.response;
        }
        throw Error('client timed out: '+subtype);
    }
    const evidence={discovered:[],connected:[],tools:{},idle:[]};
    try{
        const init=await control('initialize');
        assert(Array.isArray(init.commands));
        let available=await control('mcp_status');
        const deadline=Date.now()+15000;
        while(Date.now()<deadline && names.some(name=>available.mcpServers.some(s=>s.name===name&&s.status==='pending'))){
            await delay(250);
            available=await control('mcp_status');
        }
        for(const name of names){
            const hit=available.mcpServers.filter(s=>s.name===name);
            assert.equal(hit.length,1,'unexpected MCP entry count');
            assert.equal(hit[0].status,'connected');
            evidence.connected.push(name);
            const [tool,count]=spec[name];
            assert.equal(hit[0].tools.length,count);
            assert.equal(hit[0].tools.filter(t=>t.name===tool).length,1);
            evidence.tools[name]=count;
            assert.equal(init.commands.filter(c=>c.name===name).length,1,'skill not listed: '+name);
            evidence.discovered.push(name);
            console.log('PASS Claude command and MCP discovery',name,count);
        }
        return evidence;
    }finally{await close();}
}
