const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(__dirname + '/../ios/Yingye/www/bundle.js','utf8');
const script = source.slice(source.indexOf('let AI_CFG ='),source.indexOf('/* ================= 改动标记'));
async function test(platform) {
  let config = JSON.stringify({mode:'api',key:'dummy-key'}), record='', fail=true, calls=0;
  const dom = {}, $ = id => dom[id] ||= {style:{},dataset:{},classList:{add(){},toggle(){},remove(){}}};
  function vault(action,value) {
    if (action==='write') record=value;
    if (action==='delete') record='';
    return {ok:true,value:fail ? '' : record};
  }
  const ctx = vm.createContext({coach:{modeChanged(){}}, $, URL, AbortController, renderPanel(){},
    setTimeout:()=>0, clearTimeout(){},
    localStorage:{getItem:()=>config,setItem:(k,v)=>config=v},
    androidBridge: platform==='android' && {credential:(a,v)=>JSON.stringify(vault(a,v))},
    nativeBridge:platform==='ios',nativeCall:async (_,d)=>vault(d.action,d.value),
    fetch:async (url,req)=>{
      calls++;
      assert.equal(req.headers.Authorization,'Bearer dummy-key');
      assert.equal(JSON.parse(req.body).messages[0].content,'Reply OK');
      return {ok:true,json:async()=>({choices:[{message:{content:'OK'}}]})};
    }});
  vm.runInContext(script+';aiCfgBind()',ctx);
  await ctx.aiCfgOpen();
  $('aiBase').value='https://other.invalid';
  await $('aiTest').onclick();
  assert.equal(calls,0);
  $('aiPro').onclick();
  await $('aiTest').onclick();
  assert.equal(calls,1);
  if (platform!=='web') {
    await $('aiCfgDone').onclick();
    assert.equal(JSON.parse(config).key,'dummy-key');
  }
  fail=false;
  await $('aiCfgDone').onclick();
  assert(!config.includes('dummy-key'));
  assert.equal(JSON.parse(config).model,'deepseek-v4-pro');
  if(platform!=='web') assert.equal(JSON.parse(record).key,'dummy-key');
  await ctx.aiCfgOpen();
  await $('aiDelete').onclick();
  await $('aiDelete').onclick();
  assert.equal(record,'');
  assert.equal(JSON.parse(config).mode,'rules');
}
Promise.all(['ios','android','web'].map(test)).then(()=>console.log('Mobile AI settings OK'));
