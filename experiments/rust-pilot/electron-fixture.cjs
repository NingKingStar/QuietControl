// This file runs only as the main process of our private offline app.
const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const project=path.dirname(process.execPath);
const root=path.dirname(project);
const profile=path.join(root,'profile');
if(!/^electron-[a-zA-Z0-9_-]+$/.test(path.basename(root))||
   path.basename(project)!=='project'||process.env.USERPROFILE!==profile||
   process.env.LOCALAPPDATA!==path.join(profile,'AppData','Local')||
   process.env.APPDATA!==path.join(profile,'AppData','Roaming')||
   !fs.existsSync(path.join(project,'fixture.ready'))){
    app.exit(4);
    throw Error('Private fixture required');
}
const mark=(file,value='')=>fs.writeFileSync(path.join(project,file),value,{flag:'wx'});
const record=(value)=>fs.appendFileSync(path.join(project,'events.txt'),value+'\n');
const title='QC Electron '+process.pid;
app.enableSandbox();
for(const name of ['appData','userData','sessionData','crashDumps','logs','temp','downloads']){
    const directory=path.join(profile,'electron-'+name);
    fs.mkdirSync(directory,{recursive:true});
    app.setPath(name,directory);
}
for(const key of ['disable-background-networking','disable-component-update','disable-sync','no-first-run'])
    app.commandLine.appendSwitch(key);
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
app.commandLine.appendSwitch('force-device-scale-factor','1');
if(fs.existsSync(path.join(project,'software.mode')))app.disableHardwareAcceleration();
let win;
const body='<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" '+
    'content="default-src \'none\';style-src \'unsafe-inline\'"><title>'+title+'</title>'+
    '<style>body{margin:0;background:linear-gradient(to right,#1865c7 50%,#d94d37 50%)}'+
    'body.flipped{background:linear-gradient(to left,#1865c7 50%,#d94d37 50%)}</style><body></body>';
const ready=async (phase)=>{
    const processList=app.getAppMetrics().map(p=>({pid:p.pid,type:p.type}));
    const response={phase,pid:process.pid,renderer:win.webContents.getOSProcessId(),processList,
        name:win.getTitle(),box:win.getContentSize(),userData:app.getPath('userData')};
    mark(phase+'.ready',JSON.stringify(response));
};
app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_wc,_type,callback)=>callback(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest((info,callback)=>callback({cancel:!info.url.startsWith('data:')}));
    win=new BrowserWindow({width:480,height:260,useContentSize:true,frame:false,
        title,skipTaskbar:true,show:false,autoHideMenuBar:true,
        webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,
            backgroundThrottling:false}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('before-input-event',()=>record('unexpected key'));
    win.webContents.on('render-process-gone',(_event,info)=>record('renderer '+info.reason));
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(body));
    await win.webContents.executeJavaScript("for(const k of ['pointerdown','mousedown','mouseup','click','keydown','input'])"+
        "document.addEventListener(k,()=>{document.documentElement.dataset.events='1'},true);void 0");
    win.showInactive();
    await ready('initial');
    let second=false,checking=false;
    const poll=setInterval(async()=>{
        if(checking)return;
        checking=true;
        try{
            if(!second&&fs.existsSync(path.join(project,'flip.request'))){
                second=true;
                await win.webContents.executeJavaScript("document.body.classList.add('flipped');void 0");
                await ready('flipped');
            }
            if(await win.webContents.executeJavaScript("document.documentElement.dataset.events==='1'")){
                record('unexpected pointer or text');
                clearInterval(poll);
            }
            if(fs.existsSync(path.join(project,'finish.request'))){
                clearInterval(poll);
                mark('finish.ready','checked');
            }
        }catch{record('monitor error');clearInterval(poll);}
        finally{checking=false;}
    },60);
}).catch(e=>{record('fixture: '+String(e.message).slice(0,100));app.exit(3);});
