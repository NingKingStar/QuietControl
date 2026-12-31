use super::*;
#[path="scroll.rs"]
pub(crate) mod scroll;
type Pos=[i32;2];
#[repr(C)]
struct Rect {l:i32,t:i32,r:i32,b:i32}
#[repr(C)]
struct Point {x:i32,y:i32}
#[link(name="user32")]
extern "system" {
    pub fn GetWindowTextW(h:H,p:*mut u16,len:i32)->i32;
    fn GetClientRect(h:H,r:*mut Rect)->i32;
    fn ChildWindowFromPointEx(h:H,p:u64,flags:u32)->H;
    fn ClientToScreen(h:H,p:*mut Point)->i32;
    fn ScreenToClient(h:H,p:*mut Point)->i32;
    fn GetDlgCtrlID(h:H)->i32;
}
pub fn size(h:H)->Reply<Pos>{
    let mut r=[0;4];
    need(unsafe{GetClientRect(h,r.as_mut_ptr().cast())}!=0 &&
         (1..32768).contains(&r[2]) && (1..32768).contains(&r[3]),"无效客户区")?;
    Ok([r[2],r[3]])
}
fn point(a:&V,x:&str,y:&str)->Reply<Pos>{
    let px=|k:&str|a[k].as_u64().filter(|n|*n<32768).map(|n|n as i32).ok_or("坐标无效");
    Ok([px(x)?,px(y)?])
}
fn local(root:H,h:H,mut p:Pos)->Reply<Pos>{
    if root!=h {
        need(unsafe{ClientToScreen(root,p.as_mut_ptr().cast())!=0 && ScreenToClient(h,p.as_mut_ptr().cast())!=0},"坐标换算")?;
    }
    let sz=size(h)?;
    need((0..sz[0]).contains(&p[0]) && (0..sz[1]).contains(&p[1]),"位置超出客户区")?;
    Ok(p)
}
#[derive(PartialEq,Clone)]
struct Hit { handle:H, id:i32, class:String, point:Pos, dimensions:Pos }
fn hit(s:&Session,root:H,p:Pos)->Reply<Hit>{
    let mut h=root;
    for _ in 0..32 {
        s.check_control(root,h)?;
        let [x,y]=local(root,h,p)?;
        let child=unsafe{ChildWindowFromPointEx(h,x as u64 | ((y as u64)<<32),5)};
        if child==h {
            return Ok(Hit{handle:h,id:unsafe{GetDlgCtrlID(h)},class:class(h)?,
                          point:[x,y],dimensions:size(h)?});
        }
        h=child;
    }
    Err("控件嵌套层级过深".into())
}

// The editor can be a blank DirectWrite surface even when the surrounding
// tabs and toolbar render. Only use bounds from an owned, visible client.
pub(super) fn editor_area(s:&Session,root:H,[w,h]:Pos)->Option<[i32;4]>{
    let center=[w/2,h/2];
    let target=hit(s,root,center).ok()?;
    if target.class!="Scintilla" {return None;}
    let [width,height]=target.dimensions;
    let x=center[0]-target.point[0];
    let y=center[1]-target.point[1];
    (width>=128 && height>=96 && x>=0 && y>=0 && x+width<=w && y+height<=h)
        .then_some([x,y,width,height])
}
fn normalize(text:&str,multiline:bool)->Reply<String>{
    need(!text.chars().any(|c|c.is_control() && (!multiline || !matches!(c,'\r'|'\n'))),"不支持的控制字符")?;
    let s=text.replace("\r\n","\n").replace('\r',"\n").replace('\n',"\r\n");
    need(s.encode_utf16().count()<=2048,"最多 2048 个字符")?;
    Ok(s)
}
fn same(a:&Item,b:&Item)->bool{
    a.id==b.id && a.kind==b.kind && a.handle==b.handle && a.label==b.label && a.action==b.action && a.xy==b.xy
}
fn find<'a>(items:&'a[Item],wanted:&Item)->Reply<&'a Item>{
    let mut iter=items.iter().filter(|i|same(i,wanted));
    let one=iter.next().ok_or("目标位置或控件已变化")?;
    need(iter.next().is_none(),"控件不唯一")?;
    Ok(one)
}
// Reflow after a successful write is common when a clear button appears.
// Only post-write observation uses this relaxed geometry check. All input,
// including the next step, still requires an exact position and current hit.
fn written<'a>(items:&'a[Item],old:&Item)->Reply<&'a Item>{
    need(old.action=="写入" && (old.handle!=0 || !old.id.trim().is_empty()),"缺少输入框标识")?;
    let mut matches=items.iter().filter(|i|i.handle==old.handle && i.id==old.id &&
        i.kind==old.kind && i.action==old.action && !i.label);
    let first=matches.next().ok_or("输入框不可用")?;
    if matches.next().is_some() {
        // A multi-field plan can watch several virtual edits with the same ID.
        // Reflow is not admissible here: require one unchanged name and position.
        need(uia::named_virtual(old),"输入框标识不唯一")?;
        let mut named=items.iter().filter(|i|i.handle==0 && i.id==old.id && i.name==old.name);
        let now=named.next().ok_or("输入框名称已变化")?;
        need(named.next().is_none() && same(now,old),"输入框标识不唯一或已变更")?;
        return Ok(now);
    }
    let now=first;
    need(now.xy.is_some() &&
         (now.xy==old.xy || now.name==old.name),"输入框标识不唯一或已变更")?;
    Ok(now)
}
fn label(items:&[Item],old:&[Item],expected:&str)->Option<Item>{
    let mut hits=items.iter().filter(|i|i.label && i.name==expected &&
        old.iter().any(|o|same(i,o) && (i.handle!=0 || !i.id.is_empty())));
    let first=hits.next()?;
    if hits.next().is_some(){None}else{Some(first.clone())}
}
struct Step {
    pos:Pos, end:Pos, hit:Hit, item:Option<Item>, text:Option<String>, expect:Option<String>, drag:bool
}
impl Step {
    fn uses_ui_automation(&self,root:H)->bool{
        !self.drag && self.item.as_ref().is_some_and(|item|
            self.text.is_some() || (item.handle==0 && self.hit.handle==root &&
                matches!(item.action.as_str(),"点击"|"切换"|"选中")))
    }
    fn native_button(&self)->bool{
        !self.drag && (self.hit.class=="Button" || self.hit.class.starts_with("WindowsForms10.BUTTON."))
    }
    fn check_route(&self,root:H)->Reply<()>{
        if let Some(why)=control_required(&class(root)?).or_else(||control_required(&self.hit.class)){
            need(self.uses_ui_automation(root) || self.native_button() &&
                self.item.as_ref().is_some_and(|i|i.handle==self.hit.handle &&
                    matches!(i.action.as_str(),"点击"|"切换")),why)?;
        }
        Ok(())
    }
    fn path(&self)->impl Iterator<Item=Pos>{
        let [dx,dy]=[self.end[0]-self.pos[0],self.end[1]-self.pos[1]];
        let n=((dx.abs().max(dy.abs())+7)/8).min(48);
        let start=self.pos;
        (1..=n).map(move|i|[start[0]+dx*i/n,start[1]+dy*i/n])
    }
}
impl Active{
    fn prepare(&self,v:&Observation,a:&V,op:&str,plan:bool)->Reply<Step>{
        let pos=point(a,"x","y")?;
        let drag=op=="drag";
        let end=if drag{point(a,"endX","endY")?}else{pos};
        let h=hit(&self.s,v.root,pos)?;
        let choices:Vec<_>=v.items.iter().filter(|i|i.xy==Some(pos)).collect();
        let item=choices.iter().copied().find(|i|i.handle==h.handle && h.handle!=v.root)
             .or_else(||if choices.len()==1 {Some(choices[0])} else {None}).cloned();
        let mut step=Step{pos,end,hit:h,item,text:None,expect:None,drag};
        let mut fields=if plan {vec!["action","x","y"]}else{vec!["window","x","y","readback"]};
        let target=step.hit.handle;
        if plan && step.item.as_ref().is_some_and(|i|i.handle==0 && i.id.trim().is_empty()){
            return Err("缺少稳定标识的控件不能批量操作，请单独核对".into());
        }
        match op {
            "type"=>{
                fields.push("text");
                let field=step.item.as_ref().ok_or("请 inspect_window 获取输入位置")?;
                need(field.action=="写入" && (field.handle==target || field.handle==0 && target==v.root),
                    "输入框已变化")?;
                let multiline=target!=v.root && (step.hit.class.eq_ignore_ascii_case("Edit") ||
                    step.hit.class.starts_with("WindowsForms10.EDIT.")) && unsafe{GetWindowLongW(target,-16)}&4!=0;
                step.text=Some(normalize(str_arg(a,"text")?,multiline)?);
            }
            "click"=>{
                if plan {
                    need(step.item.as_ref().is_some_and(|i|matches!(i.action.as_str(),"点击"|"切换") &&
                        (i.handle==target || i.handle==0 && target==v.root)),"请使用已核实的按钮")?;
                } else if step.item.is_none(){
                    need(v.token.is_empty(),"请先用 desktop_screenshot 核实自绘区域")?;
                }
            }
            "drag"=>{
                fields.extend(["endX","endY"]);
                need(end!=pos && (!plan || target==v.root),"无效拖动")?;
                for p in step.path(){need(hit(&self.s,v.root,p)?.handle==target,"拖动跨控件")?;}
            }
            _=>return Err("不支持的操作".into())
        }
        if plan && op!="type"{
            fields.push("expectName");
            let expected=str_arg(a,"expectName")?;
            need(v.items.iter().any(|i|i.label) && !expected.trim().is_empty() && expected.chars().count()<=500 &&
                 !v.items.iter().any(|i|i.name==expected),"预期结果无效或已经存在")?;
            step.expect=Some(expected.into());
        }
        keys(a,&fields)?;
        // Check every step before a batch starts, then again at dispatch.
        step.check_route(v.root)?;
        Ok(step)
    }
    fn recheck(&self,v:&Observation,step:&Step)->Reply<()>{
        self.guard(v.root,Some(&v.siblings))?;
        need(size(v.root)?==v.size && hit(&self.s,v.root,step.pos)?==step.hit,"控件或位置已改变")?;
        Ok(())
    }
    fn mouse(&self,v:&Observation,h:H,msg:u32,wp:usize,lp:isize,attempted:&mut bool)->Reply<()>{
        self.guard(v.root,Some(&v.siblings))?;
        self.s.check_control(v.root,h)?;
        let mut r=0;
        *attempted=true;
        need(unsafe{SendMessageTimeoutW(h,msg,wp,lp,0x23,1200,&mut r)}!=0,"输入超时，请核实结果，勿重复")?;
        Ok(())
    }
    fn gesture(&self,v:&Observation,step:&Step,attempted:&mut bool)->Reply<()>{
        let root=v.root;
        let h=step.hit.handle;
        let mut send=|msg,buttons,pos|->Reply<()>{
            let [x,y]=local(root,h,pos)?;
            self.mouse(v,h,msg,buttons,((y<<16)|x) as isize,attempted)
        };
        send(0x200,0,step.pos)?;
        self.recheck(v,step)?;
        send(0x201,1,step.pos)?;
        let mut finish=||->Reply<()>{
            for p in step.path(){
                thread::sleep(Duration::from_millis(4));
                need(hit(&self.s,root,p)?.handle==h && size(root)?==v.size &&
                    size(h)?==step.hit.dimensions,"拖动目标变化")?;
                send(0x200,1,p)?;
            }
            self.recheck(v,step)?;
            send(0x202,0,step.end)
        };
        if let Err(e)=finish(){
            if self.s.check_control(root,h).is_ok() {
                let mut n=0;
                unsafe{SendMessageTimeoutW(h,0x1f,0,0,0x23,200,&mut n);}
            }
            return Err(format!("pressed: {e}"));
        }
        Ok(())
    }
    // A modal form keeps BM_CLICK on the application's stack until dismissal.
    // Send exactly once, then permit observation of a verified owned dialog.
    fn button(&self,v:&Observation,step:&Step,attempted:&mut bool)->Reply<()>{
        let (root,sz,pos,target)=(v.root,v.size,step.pos,step.hit.clone());
        let pid=self.s.owner(root)?;
        let siblings=v.siblings.clone();
        let session=self.s.clone();
        let (tx,rx)=mpsc::sync_channel::<Reply<()>>(1);
        let sender=thread::Builder::new().spawn(move||->Reply<()>{
            let ready=(||->Reply<()>{
                need(unsafe{SetThreadDesktop(session.desk)}!=0,"按钮桌面验证失败")?;
                let mut roots=session.windows(0)?;
                roots.sort_unstable();
                need(roots==siblings && session.owner(root)?==pid && size(root)?==sz && hit(&session,root,pos)?==target,
                     "按钮位置或窗口已改变")?;
                session.check_control(root,target.handle)?;
                Ok(())
            })();
            // Release all session references before reporting handoff. After
            // this point only the bounded Win32 call may outlive this request.
            drop(session);
            let valid=ready.is_ok();
            if tx.send(ready).is_err() || !valid {return Err("按钮未发送".into());}
            let mut out=0;
            // Keep one send in flight while a slow common dialog loads.
            // The watcher below returns as soon as the owned modal is visible.
            need(unsafe{SendMessageTimeoutW(target.handle,0xf5,0,0,0x23,3000,&mut out)}!=0,
                 "按钮超时，请核实结果，勿重复")?;
            Ok(())
        }).map_err(|_|"按钮线程创建失败")?;
        rx.recv().map_err(|_|"未收到按钮信号")??;
        *attempted=true; // Worker passed the last identity check and owns the send.
        let waiting=|| owned(root,pid) && unsafe{IsWindowEnabled(root)}==0;
        let check_modal=||->Reply<()>{
            self.s.check()?;
            if waiting() && self.roots()?.iter().any(|&h|
                !v.siblings.contains(&h) && unsafe{GetWindow(h,4)==root && IsWindowEnabled(h)!=0}) {
                return Err("新模态窗口，请重新 list_windows".into());
            }
            Ok(())
        };
        // The sender owns tx until it returns. Disconnection means we can join.
        while matches!(rx.recv_timeout(Duration::from_millis(40)),Err(mpsc::RecvTimeoutError::Timeout)){
            check_modal()?;
        }
        let delivery=sender.join().map_err(|_|"按钮线程异常")?;
        if delivery.is_err() && waiting(){
            // A disabled owner is evidence of a possible transition, never
            // of success. Only observe the same isolated PID for a short grace.
            let until=Instant::now()+Duration::from_secs(2);
            while waiting(){
                check_modal()?;
                if Instant::now()>=until{break;}
                thread::sleep(Duration::from_millis(40));
            }
        }
        delivery
    }
    fn dispatch(&self,v:&Observation,step:&Step,attempted:&mut bool)->Reply<()>{
        // Reconcile verified external copies during read-only preflight. From
        // the last identity check through delivery (including drags and the
        // modal button thread), even an external change interrupts the job.
        self.s.check()?;
        self.s.clipboard.input.store(true,Ordering::Relaxed);
        let sent=self.dispatch_locked(v,step,attempted);
        let checked=self.s.check();
        self.s.clipboard.input.store(false,Ordering::Relaxed);
        sent.and(checked.map_err(str::to_owned))
    }
    fn dispatch_locked(&self,v:&Observation,step:&Step,attempted:&mut bool)->Reply<()>{
        self.recheck(v,step)?;
        step.check_route(v.root)?;
        if step.uses_ui_automation(v.root) {
            return self.automation.act(&self.s,v.root,self.s.owner(v.root)?,step.item.as_ref().ok_or("控件已变化")?,
                step.text.as_deref(),attempted);
        }
        if step.native_button(){return self.button(v,step,attempted);}
        self.gesture(v,step,attempted)
    }
    pub(super) fn input(&mut self,root:H,name:&str,a:&V)->Answer{
        let v=self.last.take().ok_or("需要先 inspect_window 或 desktop_screenshot")?;
        need(v.root==root,"请对目标窗口重新 inspect_window")?;
        self.guard(root,Some(&v.siblings))?;
        need(size(root)?==v.size,"窗口大小变化")?;
        if !v.items.iter().any(|i|i.xy.is_some()) {
            if let Some(why)=control_required(&class(root)?) {
                return Ok(Output::Invalid(json!({"dispatched":false,"verified":false,
                    "phase":"preflight","readbackError":why,"hint":"只能观察，请勿重试输入"}).to_string()));
            }
        }
        if name=="desktop_scroll"{return self.scroll(&v,a);}
        let back=flag(a,"readback")?;
        if name=="desktop_plan"{
            keys(a,&["window","view","steps","readback","resultsOnly"])?;
            let partial=flag(a,"resultsOnly")?;
            need(!v.items.is_empty() && !v.token.is_empty() && str_arg(a,"view")?==v.token &&
                (!partial || back),"请先 inspect_window 获取有效 view")?;
            let args=a["steps"].as_array().ok_or("steps")?;
            need((1..=8).contains(&args.len()),"计划需要 1 到 8 步")?;
            let mut steps=Vec::<Step>::new();
            for request in args {
                let step=self.prepare(&v,request,str_arg(request,"action")?,true)?;
                need(step.expect.is_none() || !steps.iter().any(|s|s.expect==step.expect),"重复预期结果")?;
                steps.push(step);
            }
            return self.plan(v,steps,back,partial);
        }
        let op=name.strip_prefix("desktop_").ok_or("未知操作")?;
        let step=self.prepare(&v,a,op,false)?;
        self.recheck(&v,&step)?;
        let mut attempted=false;
        let dispatched=self.dispatch(&v,&step,&mut attempted);
        let check=self.guard(root,Some(&v.siblings));
        if let Err(e)=dispatched.and(check.map(|_|())){
            if e.contains("超时"){self.paused=true;}
            if !attempted {
                return Ok(Output::Invalid(json!({"dispatched":false,"verified":false,"phase":"preflight",
                    "readbackError":e,"hint":"未发送输入，请重新核对窗口与控件"}).to_string()));
            }
            let phase=if e.starts_with("pressed:"){"pressed"}else{"transition"};
            return Ok(Output::Invalid(json!({"dispatched":true,"verified":false,"phase":phase,
                "readbackError":e,"hint":"请重新核对窗口，勿重复操作"}).to_string()));
        }
        if let (Some(text),Some(field))=(&step.text,&step.item) {
            let pid=self.s.owner(root)?;
            // Never re-send. Some providers publish their new value on the
            // next UI tick. Bound the read-only wait and re-check the job.
            let start=Instant::now();
            let mut verified=false;
            for ms in [0,18,35,60,90,120,150] {
                if ms>0 {thread::sleep(Duration::from_millis(ms));}
                if self.guard(root,Some(&v.siblings)).is_err() || start.elapsed()>Duration::from_millis(700) {break;}
                let observed=self.automation.refresh(&self.s,root,pid,std::slice::from_ref(field))
                    .or_else(|_|self.automation.scan(&self.s,root,pid));
                let Ok(items)=observed else {break;};
                let Ok(now)=written(&items,field) else{break;};
                if &now.state==text {verified=true;break;}
                if now.state!=field.state {break;}
            }
            if !verified || self.guard(root,Some(&v.siblings)).is_err(){
                return Ok(Output::Invalid(json!({"dispatched":true,"verified":false,
                    "phase":"readback","hint":"写入后核实失败，勿重复操作"}).to_string()));
            }
        }
        let page=if back{
            match self.page(root,&V::Null,true,None,Some(&v)){
                Ok(page)=>page,
                Err(e)=>return Ok(Output::Invalid(json!({"dispatched":true,"verified":false,
                    "phase":"readback","readbackError":e,"hint":"请重新核对窗口，勿重复操作"}).to_string()))
            }
        }else{V::Null};
        Ok(Output::Text(json!({"dispatched":true,"page":page})))
    }
    fn plan(&mut self,v:Observation,steps:Vec<Step>,back:bool,partial:bool)->Answer{
        let (mut attempted,mut completed)=(0,0);
        let mut fields=Vec::<Item>::new();
        let result=(||->Reply<V>{
            // Re-read all observed confirmation labels as well as every action target.
            // An unavailable cache can only fall back to observation, never to re-dispatch.
            let watched:Vec<_>=v.items.iter().filter(|i|i.label ||
                steps.iter().any(|s|s.item.as_ref()==Some(*i))).cloned().collect();
            let scan=||->Reply<Vec<Item>>{
                let pid=self.s.owner(v.root)?;
                if watched.len()<=16 {
                    if let Ok(now)=self.automation.refresh(&self.s,v.root,pid,&watched){return Ok(now);}
                }
                self.automation.scan(&self.s,v.root,pid)
            };
            let mut current=scan()?;
            for step in &steps{
                if attempted>0 && !self.permitted(){
                    self.paused=true;
                    return Err("项目授权已失效，未继续执行计划".into());
                }
                self.recheck(&v,step)?;
                if let Some(i)=&step.item {
                    need(find(&current,i)?==i,"已观察的控件发生变化")?;
                }
                if let Some(label)=&step.expect{
                    need(!current.iter().any(|i|&i.name==label),"结果已存在")?;
                }
                let mut issued=false;
                let result=self.dispatch(&v,step,&mut issued);
                if issued {attempted+=1;}
                result?;
                let until=Instant::now()+Duration::from_millis(800);
                loop{
                    self.guard(v.root,Some(&v.siblings))?;
                    current=scan()?;
                    if let Some(expected)=&step.expect{
                        if let Some(matched)=label(&current,&v.items,expected){
                            if let Some(i)=step.item.as_ref().filter(|x|x.action=="切换"){
                                let field=find(&current,i)?;
                                need(field.state!=i.state,"未切换")?;
                                fields.push(field.clone());
                            }
                            fields.push(matched);
                            break;
                        }
                    }else{
                        let field=written(&current,step.item.as_ref().ok_or("未找到输入框")?)?;
                        if Some(&field.state)==step.text.as_ref(){
                            fields.push(field.clone());
                            break;
                        }
                    }
                    need(Instant::now()<until,"未读到预期结果")?;
                    thread::sleep(Duration::from_millis(25));
                }
                completed+=1;
            }
            self.guard(v.root,Some(&v.siblings))?;
            if !back{return Ok(V::Null);}
            if partial {
                let mut latest=Vec::new();
                for i in fields{
                    let now=find(&current,&i)?;
                    if !latest.contains(now){latest.push(now.clone());}
                }
                let reply=self.page(v.root,&V::Null,true,Some(latest),Some(&v))?;
                // The wire page is compact. Keep only rechecked controls that were
                // actually observed in the original view for a subsequent plan.
                if let Some(view)=&mut self.last {
                    view.items=current.into_iter().filter(|i|v.items.iter().any(|old|same(i,old))).collect();
                }
                Ok(reply)
            }else{self.page(v.root,&V::Null,true,None,Some(&v))}
        })();
        let (ok,page,reason)=match result{
            Ok(page)=>(true,page,V::Null),
            Err(e)=>{
                if e.contains("超时"){self.paused=true;}
                let hint=if attempted==0 {"未发送输入，请重新核对目标"}else{"请核对结果，勿重复操作"};
                (false,V::Null,json!(format!("{e}。{hint}")))
            }
        };
        Ok(Output::Text(json!({"ok":ok,"completed":completed,"attempted":attempted,"reason":reason,"page":page})))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn value_reflow_does_not_authorize_later_input(){
        let old=Item{id:"search".into(),kind:"edit".into(),handle:0,action:"写入".into(),
            state:"".into(),name:"Search".into(),xy:Some([231,35]),label:false};
        let new=Item{state:"新内容".into(),xy:Some([211,35]),..old.clone()};
        assert!(written(std::slice::from_ref(&new),&old).is_ok());
        assert!(find(std::slice::from_ref(&new),&old).is_err());
        assert!(written(&[old.clone(),new.clone()],&old).is_err());
        for bad in [Item{handle:22,..new.clone()},Item{xy:None,..new.clone()},Item{id:"other".into(),..new.clone()},
            Item{name:"Address".into(),..new.clone()}] {
            assert!(written(&[bad],&old).is_err());
        }
    }
    #[test] fn text_guards(){
        assert_eq!(normalize("a\nb\r\nc",true).unwrap(),"a\r\nb\r\nc");
        for s in ["bad\0","a\n","a\tb","a\rb"]{assert!(normalize(s,false).is_err());}
        assert!(normalize(&"好".repeat(2049),true).is_err());
    }
    #[test] fn shared_virtual_id_needs_unique_name_and_fixed_geometry(){
        let a=Item{id:"QLineEdit".into(),kind:"edit".into(),handle:0,action:"写入".into(),
            state:"".into(),name:"备注".into(),xy:Some([90,20]),label:false};
        let b=Item{name:"地址".into(),xy:Some([90,60]),..a.clone()};
        let updated=Item{state:"已填".into(),..a.clone()};
        assert_eq!(written(&[b.clone(),updated.clone()],&a).unwrap().state,"已填");
        assert!(written(&[updated.clone(),Item{name:a.name.clone(),..b.clone()}],&a).is_err());
        assert!(written(&[b.clone(),Item{xy:Some([80,20]),..updated.clone()}],&a).is_err());
        assert!(written(&[b,Item{name:"其他".into(),..updated}],&a).is_err());
    }
    #[test] fn only_pixel_integers(){
        for bad in [json!(-1),json!(1.2),json!(32768),json!("30")]{
            assert!(point(&json!({"x":bad,"y":0}),"x","y").is_err());
        }
    }
}
