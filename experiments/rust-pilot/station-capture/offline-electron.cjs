// Only the test application. All inspection, input and capture come from the external Rust process.
const {app, BrowserWindow, session, protocol} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const dir = process.cwd();
const name = path.basename(dir);
if (!/^web-[0-9a-f]{32}$/.test(name)) throw new Error("Expected isolated profile");
const url = "qc-form://"+name+"/index.html";
const html = fs.readFileSync(path.join(dir,"fixture.html"));
protocol.registerSchemesAsPrivileged([{scheme:"qc-form",privileges:{standard:true,secure:true}}]);
app.enableSandbox();
for (const key of ["appData","userData","sessionData","crashDumps","logs","temp","downloads"]) {
  const p=path.join(dir,key);
  fs.mkdirSync(p,{recursive:true});
  app.setPath(key,p);
}
let win;
app.whenReady().then(async()=>{
  protocol.handle("qc-form",req=>req.url===url && req.method==="GET"
    ? new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8"}})
    : new Response(null,{status:403}));
  session.defaultSession.setPermissionRequestHandler((_w,_p,answer)=>answer(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  session.defaultSession.webRequest.onBeforeRequest((info,answer)=>answer({cancel:info.url!==url}));
  win=new BrowserWindow({width:512,height:400,useContentSize:true,frame:false,show:false,
    skipTaskbar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,
      webSecurity:true,backgroundThrottling:false}});
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate",e=>e.preventDefault());
  await win.loadURL(url);
  if (win.webContents.getURL()!==url) throw new Error("Unexpected page");
  win.showInactive();
  fs.writeFileSync(path.join(dir,"loaded"),String(process.pid),{flag:"wx"});
}).catch(error=>app.exit(Number.isInteger(error.errno)?Math.abs(error.errno)+1000:2));
