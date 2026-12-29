import sys,threading,functools,tempfile,json
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from io import BytesIO
from PIL import Image,ImageDraw
from playwright.sync_api import sync_playwright
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import app,ai
app.Handler.log_message=lambda *a:None
ai.load_settings=lambda:dict(ai.DEFAULT_SETTINGS,source='',mode='rules')
class Static(SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
def serve(handler):
    srv=ThreadingHTTPServer(('127.0.0.1',0),handler)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    return 'http://127.0.0.1:'+str(srv.server_port)+'/'
desk=serve(app.Handler)
mobile=serve(functools.partial(Static,directory=str(Path(__file__).resolve().parents[1]/'ios/Yingye/www')))
import numpy as np, zipfile, traceback
from playwright.sync_api import expect
temp=tempfile.TemporaryDirectory()
def png(name,red):
    gradient=np.tile(np.arange(256,dtype=np.uint8),(260,1))
    colors=np.stack([np.minimum(gradient.astype(int)+red,255).astype('uint8'),gradient,gradient],axis=-1)
    out=BytesIO()
    Image.fromarray(colors).save(out,format='PNG')
    return dict(name=name+'.png',mimeType='image/png',buffer=out.getvalue())
first=png('风景',0)
ref=png('落日',42)
ok=0
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking'])
    for url,width in [(desk,1350),(desk,390),(mobile,390)]:
        ai._CONF=Path(temp.name)/str(width)/'test.json'
        page=browser.new_page(viewport=dict(width=width,height=860))
        page.set_default_timeout(3800)
        errs=[]
        page.on('pageerror',lambda err:errs.append(str(err)))
        root=page.locator('#yyStudio')
        get=lambda k:page.locator('#yy'+k)
        tab=lambda name:root.locator('[data-tab='+name+']').click()
        upload=lambda:page.locator('#file').set_input_files(first)
        button=page.locator('.yyLaunch:visible').first
        try:
            page.goto(url);page.wait_for_timeout(200)
            upload()
            expect(get('Saved')).to_have_text('自动保存已开启')
            if url==desk:
                assert page.locator('#r_chromaNR').count()==1
                page.evaluate("() => applyPreset('暖阳负片')")
                assert page.evaluate('P.fadeFilm===24')
                page.evaluate("() => applyPreset('银盐灰阶')")
                assert page.evaluate('P.saturation===-100')
                page.evaluate("() => {for(const k in P) P[k]=0; schedulePreview()}")
            else:
                page.locator('#mBar [data-cat=preset]').evaluate("b=>b.click()")
                assert page.get_by_text('暖阳负片',exact=True).count()==1
            button.click()
            get('Ref').set_input_files(ref)
            expect(get('Remove')).to_be_enabled()
            get('Amount').fill('85')
            tab('zone')
            root.locator('[data-kind=shadows]').click()
            if url!=desk:
                page.locator('#mBar [data-cat=edit]').evaluate("b=>b.click()")
                page.locator('button.msub').nth(1).evaluate("b=>b.click()")
                tint=page.locator('#sheetBody .mrow').filter(has_text='色调').locator('input')
                tint.evaluate("(el)=>{el.value=33;el.dispatchEvent(new Event('input'))}")
                page.locator('button.msub').nth(3).evaluate("b=>b.click()")
                assert page.locator('#sheetBody .mrow').filter(has_text='彩噪抑制').count()==1
                page.locator('button.msub').nth(1).evaluate("b=>b.click()")
                assert tint.input_value()=='33'
                page.locator('#mBar [data-cat=mask]').evaluate("b=>b.click()")
                page.locator('#sheetBody .mchip2').first.evaluate("b=>b.click()")
                page.locator('#mBar [data-cat=edit]').evaluate("b=>b.click()")
                page.locator('button.msub').nth(1).evaluate("b=>b.click()")
                assert tint.input_value()=='0'
            page.wait_for_timeout(850)
            expect(get('Saved')).to_have_text('已保存到本机')
            if width<400:
                box=page.locator('#stage' if url!=desk else '#canvasView').bounding_box()
                assert box['y']+box['height']<=root.bounding_box()['y']+2,box
            if url==desk: assert page.evaluate('MASKS.length===2 && referenceLook.strength===85')
            page.reload();upload()
            get('Restore').click()
            button.click()
            expect(get('Amount')).to_have_value('85')
            if url==desk: assert page.evaluate('MASKS.length===2 && referenceLook.strength===85')
            tab('batch')
            get('Files').set_input_files([first,dict(name='bad.png',mimeType='image/png',buffer=b'bad'),first])
            get('Format').select_option('png')
            with page.expect_download(timeout=10000) as event:
                get('Run').click()
            with zipfile.ZipFile(event.value.path()) as z:
                assert len(z.namelist())==2 and z.testzip() is None
                assert len(set(z.namelist()))==2
                sample=np.asarray(Image.open(BytesIO(z.read(z.namelist()[0]))))
                assert sample[120,120,0]>140,sample[120,120]
                assert np.array_equal(sample,np.asarray(Image.open(BytesIO(z.read(z.namelist()[1])))))
            assert '失败 1' in get('Note').inner_text()
            tab('draft');get('Clear').click();get('Clear').click()
            expect(get('Saved')).to_contain_text('已删除')
            page.reload();upload()
            expect(get('Saved')).to_have_text('自动保存已开启')
            assert not errs,errs
            ok+=1
            print('STUDIO OK',width,url,flush=True)
        except Exception as e:
            print('FAIL',width,url,errs,str(e)[:360],flush=True)
            traceback.print_exc(limit=1)
        page.close()
    browser.close()
temp.cleanup()
assert ok==3
