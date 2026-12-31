"""Offline tests for the exact script embedded by quiet-web. No UAC or real tabs."""
import argparse
import subprocess
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
SOURCE = (HERE / 'web-tools.rs').read_text(encoding='utf-8')
CODE = (HERE / 'web-page.js').read_text(encoding='utf-8')
assert 'include_str!("web-page.js")' in SOURCE
ORIGIN = 'https://fixture.invalid'
TARGET = ORIGIN + '/test?nonce=must-not-echo#section'

def run(pw,channel,private):
    # Playwright launches a new browser. Never connect to an existing session.
    env={k:v for k,v in os.environ.items() if k.upper() in {
        'SYSTEMROOT','WINDIR','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
        'SYSTEMDRIVE','COMSPEC','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS',
        'COMMONPROGRAMFILES','COMMONPROGRAMFILES(X86)','LANG','PATH'}}
    for name,folder in {'HOME':'user','USERPROFILE':'user','APPDATA':'user/AppData/Roaming',
                        'LOCALAPPDATA':'user/AppData/Local','TEMP':'tmp','TMP':'tmp'}.items():
        path=private/folder
        path.mkdir(parents=True,exist_ok=True)
        env[name]=str(path)
    profile=private/'isolated-browser'
    profile.mkdir()
    context=pw.chromium.launch_persistent_context(user_data_dir=profile,headless=True,
        chromium_sandbox=True, env=env, service_workers='block', accept_downloads=False,
        viewport={'width':1024,'height':768}, device_scale_factor=1,
        channel=None if channel=='chromium' else channel,
        args=['--enable-automation','--disable-background-networking', '--disable-sync', '--no-first-run',
              '--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND'])
    browser=context.browser
    try:
        check_context(context,browser,channel,profile)
    finally:
        context.close()
        if browser and browser.is_connected():
            browser.close()
        assert not browser or not browser.is_connected()

def check_context(context,browser,channel,profile):
    assert browser and len(context.pages)==1
    print('Isolated headless',channel,browser.version,flush=True)
    page=context.pages[0]
    assert page.url=='about:blank'
    pages = {}
    arrival = '/arrived?nonce=private-part'
    other = 'https://another.invalid'
    arrivals = []
    def route(r):
        if r.request.url.split('#')[0] == TARGET.split('#')[0]:
            r.fulfill(status=200, content_type='text/html;charset=utf-8', body=pages['body'])
        elif r.request.url in {ORIGIN+arrival,other+arrival}:
            arrivals.append(r.request.url)
            r.fulfill(status=200, content_type='text/html;charset=utf-8',
                      body='<button onclick="document.body.dataset.count=1">Receipt</button>')
        else:
            r.abort()
    context.route('**/*', route)
    conn = context.new_cdp_session(page)
    argv=conn.send('Browser.getBrowserCommandLine')['arguments']
    assert [s for s in argv if s.startswith('--user-data-dir=')]==['--user-data-dir='+str(profile)]
    assert any(s.startswith('--headless') for s in argv)
    conn.send('Page.enable')
    def load(body):
        pages['body'] = '<!doctype html><meta charset=utf-8><title>Local test</title>'+body
        page.goto('about:blank')
        page.goto(TARGET)
        root = conn.send('Page.getFrameTree')['frameTree']['frame']
        assert root['securityOrigin'] == ORIGIN and root['loaderId']
        return conn.send('Page.createIsolatedWorld', {
            'frameId':root['id'], 'worldName':'quiet-control'
        })['executionContextId']
    def evaluate(expression):
        out = conn.send('Runtime.evaluate', {'contextId':world, 'expression':expression,
            'returnByValue':True, 'timeout':3000})
        assert not out.get('exceptionDetails'), out.get('exceptionDetails')
        return out['result'].get('value')
    def read(offset=0, origin=ORIGIN):
        return evaluate('('+CODE+')('+json.dumps(origin)+','+str(offset)+')')
    def act(i,value=None):
        return evaluate('globalThis.qcAct?.('+str(i)+','+json.dumps(value)+')')
    def confirm():
        page.wait_for_timeout(180)
        return evaluate('globalThis.qcConfirm?.()')
    def frame():
        return conn.send('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']
    try:
        demo_html=(HERE/'web-scope.rs').read_text(encoding='utf-8').split('const DEMO: &str = r#"')[1].split('"#;')[0]
        demo='data:text/html;charset=utf-8,'+''.join('%%%02X'%b for b in demo_html.encode('utf-8'))
        frames=[]
        for i in range(1,11):
            page.goto('about:blank')
            page.goto(demo)
            root=conn.send('Page.getFrameTree')['frameTree']['frame']
            assert root['url']==demo and root['loaderId']
            world=conn.send('Page.createIsolatedWorld', {
                'frameId':root['id'], 'worldName':'quiet-control'
            })['executionContextId']
            initial=read(0,demo)
            assert initial['origin']=='demo' and initial['total']==2 and not initial['truncated']
            assert '尚未提交' in initial['text']
            before=frame()
            text='中文交互 '+str(i)
            assert act(0,text)=='pending' and confirm() is True
            read(0,demo)
            assert act(1)=='dispatched' and '已确认 1 次 '+text in read(0,demo)['text']
            frames.append([before,frame()])
        verifier="""
        import assert from 'node:assert/strict';
        import {demoFrame,verifyReceipt} from './web-frame.mjs';
        import {readFileSync} from 'node:fs';
        const seen=new Set(),decode=s=>demoFrame(Buffer.from(s,'base64'));
        for(const [a,b] of JSON.parse(readFileSync(0,'utf8'))){
            const initial=decode(a),receipt=decode(b);
            assert.throws(()=>verifyReceipt(initial,initial,seen),/not updated/);
            verifyReceipt(initial,receipt,seen);
            assert.throws(()=>verifyReceipt(initial,receipt,seen),/reused/);
        }
        assert.equal(seen.size,10);
        """
        subprocess.run(['node','--input-type=module','-e',verifier],input=json.dumps(frames).encode(),
                       creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),cwd=HERE,timeout=30,check=True)
        print('PASS 10 demo receipts, CDP frame, origin, 20 images and stale image rejection')
        world=load(''.join('<button id=b%d>操作 %d</button>'%(i,i) for i in range(101)))
        first=read()
        assert first.get('origin') == ORIGIN and first.get('truncated'), 'missing origin or truncation marker'
        assert len(first['items'])==100 and first['total']==101 and first['nextOffset']==100
        assert 'must-not-echo' not in json.dumps(first)
        end=read(100)
        assert len(end['items'])==1 and end['items'][0]['name']=='操作 100'
        assert end['nextOffset'] is None and not end['truncated']
        assert not read(0,'https://unapproved.invalid')
        assert not act(0)
        world=load('<p>'+('n'*5000)+'</p>'+('<button>操作</button>'*10002))
        last=read(9900)
        assert last['scanLimited'] and last['total'] is None and last['nextOffset'] is None
        assert last['textTruncated'] and len(last['text'])==4000
        print('PASS origin, sanitized location, stale action, limits and pagination at 101')
        world=load("""<input type=password value=hidden-sentinel>
           <input autocomplete=one-time-code><input autocomplete=cc-number>
           <input id=api_token><input aria-label=验证码><input readonly>
           <button disabled>disabled</button><div inert><button>inactive</button></div>
           <button hidden>hidden</button><iframe srcdoc="<button>frame</button>"></iframe>
           <label>备注<input id=note maxlength=16></label><button id=send>提交</button>
           <output id=statusLine></output>
           <script>let n=0;send.onclick=()=>statusLine.textContent=String(++n)+' '+note.value</script>""")
        result=read()
        assert result['framesPresent'] and [x['name'] for x in result['items']]==['备注','提交']
        assert 'hidden-sentinel' not in json.dumps(result)
        assert act(0,'测试 123')=='pending' and confirm() is True
        assert not confirm()
        read()
        assert act(1)=='dispatched'
        assert not act(1)
        assert page.locator('output').text_content()=='1 测试 123'
        read()
        assert not act(0,'超'*17)
        print('PASS protected fields, frames, Chinese input, one-shot confirmation and single click')
        for mutation in ['button.replaceWith(button.cloneNode(true))',
                         "button.textContent='替换'",
                         "button.setAttribute('aria-disabled','true')",
                         "button.parentElement.insertAdjacentHTML('beforeend','<div style=\"position:fixed;inset:0;z-index:99\"></div>')",
                         "history.pushState({},'', '/moved')"]:
            world=load('<button id=button onclick="document.body.dataset.sent=1">原按钮</button>')
            read()
            page.evaluate(mutation)
            assert not act(0), mutation
            assert page.locator('body').get_attribute('data-sent') is None
        print('PASS replacement, label, disabled, overlay and same-document navigation reject before dispatch')
        for mutation in ["this.value='old'", "this.replaceWith(this.cloneNode(true))",
                         "this.type='password'", "this.readOnly=true"]:
            world=load('<input id=field value=old><script>field.oninput=function(){'+
                'document.body.dataset.events=(+document.body.dataset.events||0)+1;'+
                'setTimeout(()=>{'+mutation+'},45)}</script>')
            read()
            assert act(0,'updated')=='pending'
            assert confirm() is False
            assert not act(0,'updated')
            assert page.locator('body').get_attribute('data-events')=='1'
        print('PASS delayed reset, replacement and protected state changes without repeat')
        for markup in ['<a href="https://elsewhere.invalid/">leave</a>',
                       '<a href="#safe" target="_blank">popup</a>',
                       '<a href="download" download>file</a>',
                       '<form action="https://elsewhere.invalid/"><button>post</button></form>']:
            world=load(markup)
            read()
            assert not act(0)
            assert len(context.pages)==1 and page.url==TARGET
        print('PASS off-origin links/forms, target changes and downloads')
        # A trusted-looking button can navigate after its handler returns.
        # Fulfill both test addresses locally. Never interact with the new
        # document through an old isolated world or authorize a changed origin.
        for destination in (ORIGIN,other):
            address=destination+arrival
            world=load('<button id="go">Next</button><script>go.onclick=()=>setTimeout(()=>location.replace('+
                       json.dumps(address)+'),15)</script>')
            prior=conn.send('Page.getFrameTree')['frameTree']['frame']['loaderId']
            assert read()['items'][0]['name']=='Next'
            previous=world
            assert act(0)=='dispatched'
            page.wait_for_url(address,wait_until='load',timeout=7000)
            root=conn.send('Page.getFrameTree')['frameTree']['frame']
            assert root['loaderId']!=prior and root['securityOrigin']==destination
            world=conn.send('Page.createIsolatedWorld', {
                'frameId':root['id'],'worldName':'quiet-control'
            })['executionContextId']
            assert world!=previous and not act(0)
            result=read()
            if destination==ORIGIN:
                assert result['origin']==ORIGIN and 'private-part' not in json.dumps(result)
                assert result['items'][0]['name']=='Receipt'
                assert act(0)=='dispatched' and not act(0)
                assert page.locator('body').get_attribute('data-count')=='1'
            else:
                assert result is None and not act(0)
                assert page.locator('body').get_attribute('data-count') is None
        assert arrivals==[ORIGIN+arrival,other+arrival] and len(context.pages)==1
        print('PASS same-origin navigation requires fresh inspection, changed origin refuses inspection and click')
    finally:
        conn.detach()

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser',action='append',choices=['chromium','msedge','chrome'])
    args=parser.parse_args()
    scratch=HERE.parents[1]/'bin'/'rust-lab'/'tmp'
    scratch.mkdir(parents=True,exist_ok=True)
    assert scratch.resolve()==scratch
    with sync_playwright() as driver:
        for name in args.browser or ['chromium']:
            with TemporaryDirectory(prefix='qc-dom-',dir=scratch) as private:
                run(driver,name,Path(private))
            assert not Path(private).exists()
