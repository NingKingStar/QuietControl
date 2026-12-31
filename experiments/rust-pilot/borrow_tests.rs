//! Run only from check-borrowed.mjs, using its private project and profile.
//! No production switch can simulate a foreground signal.
use super::*;
#[path="borrow_lifetime.rs"]
mod lifetime;
fn server()->Service{
    Service{worker:None,workflow:false,monitor:None,project:true,existing:None,
        consent:Default::default(),expected:None}
}
fn call(s:&mut Service,name:&str,args:V)->V{
    match s.tool(name,&args).unwrap(){
        Output::Text(v)=>v,_=>panic!("unexpected response to {name}")
    }
}
fn page(s:&mut Service,window:&str)->V{
    call(s,"inspect_window",json!({"window":window}))
}
fn step(p:&V,id:&str)->V{
    let item=p["items"].as_array().unwrap().iter().find(|i|i["id"]==id).unwrap();
    assert!(item["token"].is_string() && item.get("xy").is_none(),"missing token for test control {id}: {item}");
    json!({"token":item["token"],"action":item["action"]})
}
#[test]
#[ignore="requires a fresh private test build and isolated process"]
fn borrowed_controls(){
    borrowed_fixture(true);
}
#[test]
#[ignore="requires a fresh private test build and isolated process"]
fn borrowed_without_viewer(){
    borrowed_fixture(false);
}
fn borrowed_fixture(with_viewer:bool){
    unsafe{SetErrorMode(0x8003);SetProcessDpiAwarenessContext(-4);}
    let root=env::current_dir().unwrap();
    assert!(root.file_name().unwrap().to_string_lossy().starts_with("borrow-"));
    assert_eq!(std::path::PathBuf::from(env::var_os("LOCALAPPDATA").unwrap()),root.join("profile"));
    let fixture=format!("QC-{}.exe",root.file_name().unwrap().to_str().unwrap());
    let file=std::fs::canonicalize(fixture).unwrap();
    let file=file.to_str().unwrap().strip_prefix(r"\\?\").unwrap().to_owned();
    assert_eq!(std::path::Path::new(&file).parent(),Some(root.as_path()));
    assert!(pinned(&std::fs::read(&file).unwrap(),&env::var("QC_REVIEW_HASH").unwrap()));
    let mut owner=server();
    assert_eq!(call(&mut owner,"desktop_status",json!({}))["mode"],"idle");
    let state=if with_viewer {
        owner.monitor=Some(Arc::new(std::sync::Mutex::new(mirror::Viewer::new(mirror::Mode::Bench).unwrap())));
        call(&mut owner,"desktop_start",json!({"mode":"app","path":file}))
    }else{
        // This fixture needs the owner's private desktop handle for a second
        // test thread. The normal project-process path is covered by check-session.
        owner.worker=Some(Task::Local(Worker::open(false,None,Some(file.clone())).unwrap()));
        call(&mut owner,"desktop_status",json!({}))
    };
    let pid=state["pid"].as_u64().unwrap() as u32;
    assert!(pid>0 && state["ready"]==true && state["isolated"]==true && state["paused"]==false && state["path"]==file);
    let Task::Local(worker)=owner.worker.as_ref().unwrap() else{panic!("expected local viewer")};
    let desk=worker.desk.load(Ordering::Acquire);
    assert!(desk!=0 && is_input(desk,0));
    println!("AUDIT {} {}",std::process::id(),pid);
    let mut target=None;
    for _ in 0..80{
        let list=call(&mut owner,"list_windows",json!({}));
        if list[0]["pid"]==pid && list[0]["enabled"]==true && list[0]["title"]==format!("ProjectForm {pid}"){
            let p=page(&mut owner,list[0]["window"].as_str().unwrap());
            assert!(p["items"].as_array().unwrap().iter().any(|i|i["id"]=="image" && i["name"]==file));
            target=Some(list[0]["window"].as_str().unwrap().to_string());
            break;
        }
        thread::sleep(Duration::from_millis(70));
    }
    let target=target.unwrap();
    let wait_for_view=|owner:&mut Service,open:bool|{
        for _ in 0..80{
            let status=call(owner,"desktop_status",json!({}));
            assert!(status["pid"]==pid && status["ready"]==true && status["isolated"]==true);
            if status["viewer"]["open"]==open && status["viewer"]["windows"]==u64::from(open){return;}
            thread::sleep(Duration::from_millis(50));
        }
        panic!("viewer state timeout");
    };
    if with_viewer {
        wait_for_view(&mut owner,true);
        owner.monitor.as_ref().unwrap().lock().unwrap().check_and_close().unwrap();
        wait_for_view(&mut owner,false);
        println!("PASS nonactivating title-bar hit, minimize, restore, close and keep task");
    }
    thread::sleep(Duration::from_millis(550)); // keep both PIDs available for the independent sampler
    thread::spawn(move||{
        assert!(unsafe{SetThreadDesktop(desk)}!=0 && current()==desk && is_input(desk,0));
        let mut client=server();
        let bind=json!({"mode":"existing","path":file,"pid":pid});
        assert_eq!(call(&mut client,"desktop_status",json!({}))["mode"],"idle");
        assert!(client.tool("desktop_start",&bind).is_err());
        existing::signal(pid,std::process::id());
        if !with_viewer {
            lifetime::repeat(&mut client,&bind,pid);
        }
        let s=call(&mut client,"desktop_start",bind.clone());
        assert!(s["pid"]==pid && s["ready"]==true && s["paused"]==false && s["isolated"]==false);
        let rows=call(&mut client,"list_windows",json!({}));
        assert!(rows.as_array().unwrap().len()==1 && rows[0]["pid"]==pid && rows[0]["title"]==format!("ProjectForm {pid}"));
        let w=rows[0]["window"].as_str().unwrap();
        let p=page(&mut client,w);
        for name in ["desktop_screenshot","desktop_click","desktop_drag","desktop_type"]{
            assert!(client.tool(name,&json!({"window":w,"x":1,"y":1})).is_err());
        }
        let wheel=json!({"window":w,"x":1,"y":1,"direction":"down"});
        assert!(matches!(client.tool("desktop_scroll",&wheel),Err(e) if e.contains("已有窗口只支持")));
        let mut bad=step(&p,"toggle");
        bad["x"]=json!(1);
        assert!(client.tool("desktop_plan",&json!({"window":w,"view":p["view"],"steps":[bad]})).is_err());
        let p=page(&mut client,w);
        let mut write=step(&p,"entry");
        let text="后台窗口核验";
        write["text"]=json!(text);
        let mut click=step(&p,"toggle");
        click["expectName"]=json!("Ready");
        let plan=json!({"window":w,"view":p["view"],"steps":[write,click]});
        let r=call(&mut client,"desktop_plan",plan.clone());
        assert!(r["ok"]==true && r["completed"]==2,"{r}");
        assert!(client.tool("desktop_plan",&plan).is_err());
        let p=page(&mut client,w);
        let mut save=step(&p,"save");
        save["expectName"]=json!("Saved");
        let r=call(&mut client,"desktop_plan",json!({"window":w,"view":p["view"],"steps":[save]}));
        assert!(r["ok"]==true && r["completed"]==1,"{r}");
        assert_eq!(std::fs::read_to_string(format!("confirmed-{pid}.txt")).unwrap(),text);
        existing::signal(pid,pid);
        assert!(client.tool("list_windows",&json!({})).is_err());
        existing::signal(pid,std::process::id());
        assert_eq!(call(&mut client,"desktop_status",json!({}))["paused"],true);
        assert_eq!(call(&mut client,"desktop_stop",json!({}))["detached"],true);
        assert_eq!(call(&mut client,"desktop_status",json!({}))["mode"],"idle");
        assert_eq!(call(&mut client,"desktop_start",bind)["pid"],pid);
        drop(client);
    }).join().unwrap();
    let check=call(&mut owner,"desktop_status",json!({}));
    assert_eq!(check["pid"],pid);
    assert_eq!(check["ready"],true);
    let saved=|p:&V|p["items"].as_array().unwrap().iter().any(|i|i["id"]=="status" && i["name"]=="Saved");
    let before=page(&mut owner,&target);
    assert!(saved(&before));
    let xy=&before["items"].as_array().unwrap().iter().find(|i|i["id"]=="toggle").unwrap()["xy"];
    let stale=json!({"window":target,"x":xy[0],"y":xy[1]});
    assert!(xy[0].is_number() && xy[1].is_number());
    POPUP_DURING_READ.store(true,Ordering::Release);
    for _ in 0..2{
        let observed=page(&mut owner,&target);
        assert!(observed["relist"]==true && saved(&observed),"{observed}");
        assert!(matches!(owner.tool("desktop_click",&stale),Err(e) if e.contains("list_windows")));
    }
    let list=call(&mut owner,"list_windows",json!({}));
    let windows=list.as_array().unwrap();
    assert!(windows.len()==2 && windows.iter().all(|w|w["pid"]==pid));
    assert!(windows.iter().any(|w|w["title"]==format!("Extra {pid}")));
    let base=windows.iter().find(|w|w["title"]==format!("ProjectForm {pid}")).unwrap();
    let p=page(&mut owner,base["window"].as_str().unwrap());
    assert!(saved(&p) && p.get("relist").is_none());
    println!("PASS popup during inspect, one read retry, no stale dispatch, fresh window list");
    assert_eq!(call(&mut owner,"desktop_stop",json!({}))["stopped"],true);
    assert_eq!(call(&mut owner,"desktop_status",json!({}))["mode"],"idle");
}
