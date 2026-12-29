import sys,threading,functools,tempfile,json
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from io import BytesIO
from PIL import Image,ImageDraw
from playwright.sync_api import sync_playwright
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import app,ai
tmp=tempfile.TemporaryDirectory()
passed=0
app.Handler.log_message=lambda *a:None
ai.load_settings=lambda:dict(ai.DEFAULT_SETTINGS,source='',mode='rules')
class Static(SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
def serve(handler):
    srv=ThreadingHTTPServer(('127.0.0.1',0),handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    return 'http://127.0.0.1:'+str(srv.server_port)+'/'
desk=serve(app.Handler)
mobile=serve(functools.partial(Static,directory='ios/Yingye/www'))
im=Image.new('RGB',(320,200),(60,120,233))
ImageDraw.Draw(im).rectangle((0,110,320,200),(20,105,35))
buf=BytesIO(); im.save(buf,format='PNG')
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking'])
    for url,width in [(desk,1350),(desk,390),(mobile,390)]:
        ai._CONF=Path(tmp.name)/str(width)/"test.json"
        page=browser.new_page(viewport=dict(width=width,height=860))
        page.set_default_timeout(4400)
        errs=[]
        page.on('pageerror',lambda err:errs.append(str(err)))
        calls=[]
        def intercept(route):
            req=route.request
            if req.url.endswith('/api/coach') or req.url.startswith('https://example.invalid'):
                calls.append(req.post_data_json)
                r='{"params":{"temp":8},"reason":"warm"}'
                route.fulfill(json={'ok':True,'content':r,'choices':[{'message':{'content':r}}]})
            elif req.url.startswith(url): route.continue_()
            else: route.abort()
        page.route('**/*',intercept)
        try:
            page.goto(url)
            if url==mobile:
                page.evaluate("""localStorage.setItem('aiCfg',JSON.stringify({mode:'rules',base_url:'https://example.invalid',model:'test',key:'dummy'}))""")
                page.reload()
            page.locator('#file').set_input_files(dict(name='sample.png',mimeType='image/png',buffer=buf.getvalue()))
            page.wait_for_timeout(1100)
            if width==390:page.locator('[data-cat=ai]').first.click()
            root=page.locator('.yy-coach:visible').first
            def f(k):return root.locator('[data-coach='+k+']')
            def plan(name):root.locator('[data-style="'+name+'"]').click()
            print(width,url,errs,flush=True)
            print(f('summary').inner_text(),flush=True)
            def compare():
                root.locator('details').evaluate('(d)=>d.open=true')
            compare()
            f('saveA').click()
            f('suggest').click()
            assert f('changes').inner_text()
            if url==desk: initial_temp=page.evaluate('P.temp')
            f('input').fill('曝光加0.2，色温减8')
            f('send').click()
            page.wait_for_timeout(420)
            assert '色温 -8' in f('changes').inner_text(),f('changes').inner_text()
            compare()
            f('saveB').click()
            f('write').click()
            page.wait_for_timeout(350)
            assert '已记住' in f('note').inner_text(),f('note').inner_text()
            f('A').click()
            compare()
            if url==desk: assert page.evaluate('P.temp===0')
            f('B').click()
            compare()
            if url==desk: assert page.evaluate('P.temp')==initial_temp-8
            f('A').click()
            compare()
            f('read').click()
            page.wait_for_timeout(320)
            assert '已套用' in f('note').inner_text(),f('note').inner_text()
            if url==desk: assert page.evaluate('P.temp')==initial_temp-8
            f('delete').click()
            page.wait_for_timeout(300)
            assert '已删除' in f('note').inner_text()
            f('A').click()
            page.wait_for_timeout(450)
            plan('暖光');page.wait_for_timeout(440)
            plan('自然');page.wait_for_timeout(440)
            if url==desk: assert page.evaluate('P.temp')==0
            f('range').fill('0')
            page.wait_for_timeout(400)
            if url==desk:assert page.evaluate('P.exposure')==0
            f('input').fill('再暖一点')
            f('send').click();page.wait_for_timeout(430)
            if url==desk:
                assert page.evaluate('P.temp')>0
                page.locator('#undo' if width>400 else '#mUndo').click()
                assert page.evaluate('P.temp')==0
                with page.expect_request('**/api/export') as export_req:
                    page.locator('#save' if width>400 else '#mShare').click()
                assert export_req.value.post_data_json['params']['temp']==0
                page.locator('#redo' if width>400 else '#mRedo').click()
                assert page.evaluate('P.temp')>0
            f('input').fill('天空再蓝一点，地面压暗');f('send').click();page.wait_for_timeout(440)
            assert '天空、下半部' in f('note').inner_text(),f('note').inner_text()
            if url==desk:
                assert page.evaluate('MASKS.length===3 && MASKS[1].params.temp<0 && MASKS[2].params.exposure<0')
            f('range').fill('50')
            page.wait_for_timeout(330)
            if url==desk:assert page.evaluate('MASKS.length===3 && MASKS[2].params.exposure===-0.12')
            assert not calls
            if url==desk:
                page.route('**/api/ai-settings',lambda route:route.fulfill(json=dict(ok=True,mode='api',model='fake',base_url='https://example.invalid')))
            else:
                page.get_by_text('⚙ AI 设置',exact=False).first.click()
                page.locator('#aiModeApi').click();page.locator('#aiCfgDone').click()
            f('input').fill('adjust');f('send').click();page.wait_for_timeout(400)
            if url==desk:
                assert not calls and '联网文字' in f('note').inner_text()
                f('send').click();page.wait_for_timeout(330)
            assert len(calls)==1 and 'image_url' not in json.dumps(calls), (f('note').inner_text(),len(calls))
            f('vision').click();f('no').click()
            assert len(calls)==1
            f('vision').click();f('yes').click();page.wait_for_timeout(450)
            assert len(calls)==2 and 'data:image/jpeg;base64,' in json.dumps(calls)
            assert 'adjust' in json.dumps(calls[1])
            assert not errs,errs
            passed+=1
            print('PASS',width,url,flush=True)
        except Exception as e:
            import traceback;traceback.print_exc(limit=1)
            print('FAIL',errs,str(e)[:460],flush=True)
        page.close()
    browser.close()

tmp.cleanup()
assert passed==3
