// Runs only in quiet-web's isolated world on the main document.
// Keep references inside that world. Never return URLs, credentials or values.
((scope,offset)=>{
    delete globalThis.qcAct;
    delete globalThis.qcConfirm;
    const approved=()=>scope.startsWith('data:')?location.href===scope:
        location.protocol==='https:'&&location.origin===scope&&!new URL(location.href).username&&!new URL(location.href).password;
    if(!approved()||!Number.isInteger(offset)||offset<0||offset>9999)return null;
    const url=location.href;
    const editable=e=>e.matches('textarea')||
        (e.matches('input')&&['text','search','email','tel','url'].includes(e.type));
    const label=e=>e.getAttribute('aria-label')||e.labels?.[0]?.innerText||
        (!e.matches('textarea,input')&&e.innerText)||e.placeholder||e.id||'';
    const protectedField=e=>{
        if(!e.matches('input,textarea'))return false;
        if(!editable(e)&&!['checkbox','radio','button','submit'].includes(e.type))return true;
        const hint=[e.type,e.name,e.id,e.getAttribute('autocomplete'),e.placeholder,label(e)].join(' ');
        return /password|passcode|passwd|user-?name|one[-_ ]?time[-_ ]?code|(?:^|[\W_])(?:otp|pin|cvc|cvv|cc[-_]|secret|token|api[-_ ]?key)|captcha|密码|口令|密钥|验证码|卡号|安全码|动态码/i.test(hint);
    };
    const usable=e=>e.isConnected&&e.ownerDocument===document&&!protectedField(e)&&
        !e.matches(':disabled,[readonly]')&&!e.closest('[inert],[hidden],[aria-disabled=true i],[aria-hidden=true i]')&&
        e.checkVisibility({visibilityProperty:true,opacityProperty:true})&&e.getClientRects().length>0;
    const sameTarget=target=>!target||target.toLowerCase()==='_self';
    const sameLocation=href=>{
        try{
            const dest=new URL(href,location.href);
            return dest.protocol==='https:'&&dest.origin===scope&&!dest.username&&!dest.password;
        }catch{return false;}
    };
    const safeClick=e=>{
        const link=e.closest('a[href]');
        const base=document.querySelector('base[target]')?.target;
        if(link&&(link.hasAttribute('download')||!sameTarget(link.target||base)||!sameLocation(link.href)))return false;
        if(e.form&&['submit','image'].includes(e.type)){
            const action=e.hasAttribute('formaction')?e.formAction:e.form.action;
            if(!sameTarget(e.formTarget||e.form.target||base)||!sameLocation(action))return false;
        }
        return true;
    };
    const identity=e=>JSON.stringify([e.tagName,e.type,e.id,e.name,label(e),e.innerText,e.href,e.target,
        e.getAttribute('role'),e.form?.action,e.form?.target,e.formAction,e.formTarget,e.checked,e.maxLength]);
    const records=[];
    const nodes=document.querySelectorAll('button,a[href],input,textarea,[role=button]');
    const limit=Math.min(nodes.length,10000);
    let total=0;
    for(let i=0;i<limit;i++){
        const e=nodes[i];
        if(!usable(e))continue;
        if(total>=offset&&records.length<100)
            records.push({e,identity:identity(e),value:e.value});
        total++;
    }
    const current=()=>approved()&&location.href===url;
    globalThis.qcAct=(index,text)=>{
        const r=records[index];
        delete globalThis.qcAct;
        if(!r||!current())return false;
        const e=r.e;
        const stable=()=>current()&&usable(e)&&identity(e)===r.identity&&e.value===r.value;
        if(!stable()||(text===null?!safeClick(e):!editable(e)))return false;
        if(text!==null&&(typeof text!=='string'||(e.maxLength>=0&&text.length>e.maxLength)))return false;
        e.scrollIntoView({block:'center',behavior:'instant'});
        const rect=e.getBoundingClientRect();
        const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        if(!hit||!e.contains(hit)||!stable())return false;
        if(text===null){
            if(!safeClick(e))return false;
            e.click();
            return 'dispatched';
        }
        e.value=text;
        e.dispatchEvent(new Event('input',{bubbles:true}));
        if(current()&&usable(e)&&identity(e)===r.identity)
            e.dispatchEvent(new Event('change',{bubbles:true}));
        const changed=()=>current()&&usable(e)&&identity(e)===r.identity&&e.value===text;
        const immediate=changed();
        globalThis.qcConfirm=()=>{
            delete globalThis.qcConfirm;
            return immediate&&changed();
        };
        return 'pending';
    };
    const raw=document.body?.innerText||'';
    const nextOffset=offset+records.length;
    return {
        origin:scope.startsWith('data:')?'demo':scope,
        title:document.title.slice(0,160),text:raw.slice(0,4000),textTruncated:raw.length>4000,
        framesPresent:!!document.querySelector('iframe,frame'),offset,
        total:limit===nodes.length?total:null,scanLimited:limit<nodes.length,
        truncated:nextOffset<total||limit<nodes.length,nextOffset:nextOffset<total?nextOffset:null,
        items:records.map(({e},index)=>({index,kind:e.type||e.tagName,
            name:label(e).trim().slice(0,180),checked:e.checked}))
    };
})
