// Shared by the desktop webview, browser and both native mobile shells.
const PhotoCoach = (() => {
  const clamp = (x, a, b) => Math.max(a, Math.min(b,x));
  function inspect(data,w,h) {
    let sum=0, squares=0, warm=0, green=0, blue=0, dark=0, light=0, sat=0, weight=0;
    const thirds=[0,0,0];
    for(let i=0;i<w*h;i++){
      const r=data[4*i], g=data[4*i+1], b=data[4*i+2];
      const y=.2126*r+.7152*g+.0722*b;
      sum+=y; squares+=y*y; dark+=y<42; light+=y>224;
      sat+=Math.max(r,g,b)-Math.min(r,g,b);
      warm+=r-b; green+=g>r+10 && g>b+12;
      blue+=i<w*h*.5 && b>r+22 && b>g+4;
      if(i%w) {
        const edge=Math.abs(y-(.2126*data[4*i-4]+.7152*data[4*i-3]+.0722*data[4*i-2]));
        thirds[Math.floor(i%w*3/w)]+=edge; weight+=edge;
      }
    }
    const n=w*h, avg=sum/n, contrast=Math.sqrt(Math.max(0,squares/n-avg*avg));
    const scene = avg<64 ? '低光' : dark/n>.18 && light/n>.12 ? '大光比' :
      green/n>.24 ? '绿植较多' : blue/n>.14 ? '上方偏蓝' : warm/n>32 ? '暖调' : '日常';
    const side=weight/n>2 && Math.max(...thirds)>weight*.52 ?
      ['左侧细节集中','中间细节集中','右侧细节集中'][thirds.indexOf(Math.max(...thirds))] : '';
    return {scene,side, brightness:Math.round(avg), contrast:Math.round(contrast),
      shadows:Math.round(dark/n*100), highlights:Math.round(light/n*100),
      color:Math.round(sat/n), warmth:Math.round(warm/n)};
  }
  function styles(s){
    const base={exposure:clamp((121-s.brightness)/210,-.42,.45),
      highlights:-Math.min(48,6+s.highlights*1.3), shadows:Math.min(42,5+s.shadows*.75),
      contrast:clamp((51-s.contrast)*.45,-10,16),vibrance:clamp((64-s.color)*.25,0,16)};
    return {'自然':base,'通透':{...base,clarity:14,dehaze:12,contrast:base.contrast+7},
      '暖光':{...base,temp:14,saturation:5,highlights:base.highlights-9},
      '电影':{...base,temp:-6,contrast:base.contrast+14,saturation:-16,vignette:18}};
  }
  function recommend(s){
    const base=styles(s)['自然'];
    const [title,extra]=({
      '低光':['夜景保色',{chromaNR:38,edgeBoost:10,shadows:25,contrast:4}],
      '大光比':['平衡明暗',{highlights:-42,shadows:31,contrast:-6}],
      '绿植较多':['林间层次',{vibrance:9,highlights:-18,edgeBoost:18,temp:3}],
      '上方偏蓝':['晴空通透',{dehaze:9,highlights:-22,edgeBoost:14}],
      '暖调':['柔和暖光',{highlights:-21,saturation:-5,fadeFilm:9}]
    })[s.scene] || ['自然还原',{edgeBoost:12}];
    return {title,params:{...base,...extra}};
  }
  const labels={exposure:'曝光',contrast:'对比',highlights:'高光',shadows:'阴影',vibrance:'自然饱和',
    saturation:'饱和',temp:'色温',tint:'色调',chromaNR:'彩噪抑制',edgeBoost:'边缘锐化',
    lensLight:'暗角补偿',fadeFilm:'胶片褪色',dehaze:'去雾',clarity:'清晰度',vignette:'暗角'};
  function describe(params){
    return Object.entries(params).filter(([,v])=>v).map(([k,v])=>
      (labels[k]||k)+' '+(v>0?'+':'')+Number(v.toFixed(k==='exposure'?3:1))).join(' · ');
  }
  function local(text,s,last){
    const p={};
    let zone=/天空/.test(text)?'sky':/下半|地面|前景/.test(text)?'lower':/主体|中间|中心/.test(text)?'center':
      /^(再|继续|还是|稍微)/.test(text) && !/整体|全图/.test(text) ? last || '' : '';
    const plans=styles(s);
    if(/自动|优化|自然/.test(text)) Object.assign(p,plans['自然']);
    if(/通透|去灰|清晰/.test(text)) Object.assign(p,plans['通透']);
    if(/电影/.test(text)) Object.assign(p,plans['电影']);
    if(/日系/.test(text)) Object.assign(p,{exposure:.2,contrast:-12,temp:5,saturation:-8});
    if(/黑白/.test(text)) p.saturation=-200;
    if(/太暗|提亮|亮一点|亮些|再亮|加亮/.test(text)) p.exposure=.24;
    if(/太亮|太白|压暗|暗一点|暗些|再暗|降低曝光/.test(text)) p.exposure=-.24;
    if(/冷|蓝|太黄/.test(text)) p.temp=-14;
    if(/暖|黄昏|太冷/.test(text)) p.temp=14;
    if(/鲜艳|浓郁|饱和度高/.test(text)) p.saturation=14;
    if(/太艳|淡一点|降饱和|降低饱和/.test(text)) p.saturation=-14;
    if(/对比/.test(text)) p.contrast=/低|柔|小/.test(text)?-12:12;
    if(/高光/.test(text)) p.highlights=/提|加/.test(text)?16:-22;
    if(/阴影|暗部/.test(text)) p.shadows=/压|降/.test(text)?-18:20;
    if(/推荐|智能优化/.test(text)) Object.assign(p,recommend(s).params);
    if(!zone){
      if(/彩噪|降噪|噪点/.test(text)) p.chromaNR=32;
      if(/边缘|锐化/.test(text)) p.edgeBoost=22;
      if(/补偿暗角|暗角补偿|提亮四角/.test(text)){p.lensLight=40;delete p.exposure;}
      if(/褪色/.test(text)) p.fadeFilm=18;
    }
    for(const [key,label] of Object.entries(labels)){
      const match=text.match(new RegExp('(?:降低|减少|压低|减)?'+label+'(?:增加|提高|降低|减少|加|减)? *([+-]?[0-9]+(?:[.][0-9]+)?)'));
      if(match && (key!=='saturation'||!text.includes('自然饱和'))){
        p[key]=/降低|减少|压低|减/.test(match[0])?-Math.abs(Number(match[1])):Number(match[1]);
      }
    }
    const factor=/稍微|一点|微微/.test(text) ? .65 : /大幅|明显/.test(text)?1.5:1;
    for(const k in p) p[k]*=factor;
    return {params:p,zone,reason:'本地调整'};
  }
  const fields='exposure contrast highlights shadows whites blacks temp tint vibrance saturation clarity dehaze vignette grain sharpness denoise chromaNR edgeBoost lensLight fadeFilm split_teal split_magenta split_orange'.split(' ');
  for(const color of ['red','orange','yellow','green','aqua','blue','purple','magenta']){
    for(const channel of ['hue','sat','lum']) fields.push(color+'_'+channel);
  }
  function clean(raw,zone){
    const p={};
    for(const k of fields){
      if(!raw || !Number.isFinite(raw[k])) continue;
      if(zone && !['exposure','contrast','saturation','temp','tint','highlights','shadows'].includes(k)) continue;
      const m=k==='exposure'?1:100;
      p[k]=clamp(raw[k],-2*m,2*m);
    }
    return p;
  }
  function blend(base,delta,amount){
    const out={};
    for(const [k,v] of Object.entries(delta)){
      const m=k==='exposure'?1:100;
      const min=['grain','sharpness','denoise','chromaNR','edgeBoost','lensLight','fadeFilm','split_teal','split_magenta','split_orange'].includes(k)?0:-m;
      const start=base[k]||0, end=clamp(start+v,min,m);
      out[k]=amount===0 ? start : +((start+(end-start)*amount/100).toFixed(m===1?3:1));
    }
    return out;
  }
  const instruction='你是摄影调色师。根据原图统计、当前参数与对话继续修图。仅返回 JSON {"params":{},"zone":"","reason":"简短说明"}。params 只写本轮增减量，正数增加，负数减少。exposure 在 -1 到 1，其余 -100 到 100。可用字段 '+fields.join(', ')+ '。全局 zone 为空字符串；天空 sky、下半部分 lower、中心 center。局部仅用 exposure contrast saturation temp tint highlights shadows。多个区域时返回全局 params 和 masks 数组，masks 中每项为 {"zone":"sky","params":{}}。未附图时不可假称看到物体。';
  function normalize(result) {
    const zones=['sky','lower','center'];
    const delta={}, masks=[];
    function collect(item) {
      if(!item || (item.zone && !zones.includes(item.zone))) return;
      const patch=clean(item.params,item.zone);
      if(!Object.keys(patch).length) return;
      if(item.zone) masks.push({zone:item.zone,params:patch});
      else Object.assign(delta,patch);
    }
    collect(result);
    if(Array.isArray(result.masks)){
      for(const part of result.masks.slice(0,4)) if(part && zones.includes(part.zone)) collect(part);
    }
    return {delta,masks};
  }
  function offline(text,stats,previous) {
    const clauses=text.split(/[，,。；;、]|然后|同时/).map(t=>t.trim()).filter(Boolean);
    if(clauses.length<2 || !/天空|地面|下半|前景|中心|中间|主体/.test(text)) return local(text,stats,previous);
    const combined={params:{},masks:[],reason:'本地分区调整'};
    let last=previous;
    for(const clause of clauses.slice(0,5)){
      const part=local(clause,stats,last);
      if(part.zone) combined.masks.push(part);
      else Object.assign(combined.params,part.params);
      last=part.zone;
    }
    return combined;
  }
  function create(io){
    let stats=null, thumbnail='', turns=[], amount=100, edit=null, serial=0, draft='', busy=false, note='', panel=null;
    const slots={};
    const favorite=io.favorite || (async(op,params)=>{
      const key='yingye.favorite.v1';
      if(op==='write')localStorage.setItem(key,JSON.stringify(params));
      if(op==='delete')localStorage.removeItem(key);
      return JSON.parse(localStorage.getItem(key)||'null');
    });
    async function memory(op){
      if(busy || !stats)return;
      const task=++serial, state=io.state(), base=io.capture();
      busy=true;sync();
      try{
        const stored=await favorite(op,op==='write'?clean(base.params):null);
        if(task!==serial)return;
        if(op==='read'){
          const values=blend({},clean(stored),100);
          if(!Object.keys(values).length)throw Error('还没有收藏风格');
          if(state!==io.state())throw Error('照片参数已改变，请重试');
          const delta={};
          for(const [k,v] of Object.entries(values))delta[k]=v-(base.params[k]||0);
          amount=100;edit={base,delta,expected:state};update(true);
          note='已套用收藏风格，可调整强度';
        }else note=op==='write'?'已记住当前全局调色':'已删除收藏风格';
      }catch(e){if(task===serial)note=e.message==='还没有收藏风格'||e.message==='照片参数已改变，请重试'?e.message:'本机风格存储不可用';}
      finally{if(task===serial){busy=false;sync();}}
    }
    const el=k=>panel && panel.querySelector('[data-coach="'+k+'"]');
    function sync(){
      if(!panel) return;
      el('summary').textContent=stats ? '原图 · '+[stats.scene,stats.brightness<94?'偏暗':stats.brightness>162?'偏亮':'亮度适中',
        '暗部 '+stats.shadows+'%', '高光 '+stats.highlights+'%',stats.side].filter(Boolean).join(' · ') : '导入照片后自动分析';
      el('note').textContent=note;
      el('suggest').textContent=stats?'推荐 · '+recommend(stats).title:'场景推荐';
      el('changes').textContent=edit ? [
        describe(edit.actual||{}),
        ...(edit.masks||[]).map(m=>({sky:'天空',lower:'下半部',center:'中心'}[m.zone])+' '+describe(blend({},m.params,amount)))
      ].filter(Boolean).join(' / ') : '';
      for(const key of ['suggest','saveA','saveB','write','read','delete'])el(key).disabled=busy||!stats;
      for(const id of ['A','B'])el(id).disabled=busy||!slots[id];
      el('turns').textContent=turns.slice(-3).map(t=>t.text+' → '+t.reason).join('\n');
      el('range').value=amount;
      el('amount').textContent=amount+'%';
      el('range').disabled=!edit || busy;
      panel.querySelectorAll('button[data-style]').forEach(b=>{
        b.disabled=!stats || busy;
        b.setAttribute('aria-pressed',String(!!edit && edit.style===b.dataset.style));
      });
      el('vision').disabled=el('send').disabled=busy || !stats;
    }
    function reset(){
      serial++; busy=false; edit=null; turns=[]; amount=100; draft=''; note='';
      if(panel){el('input').value='';el('consent').hidden=true;}
      sync();
    }
    function photo(source){
      delete slots.A;delete slots.B;
      stats=null; thumbnail=''; reset();
      if(!source) return;
      const cv=document.createElement('canvas');
      const scale=Math.min(1,512/Math.max(source.width,source.height));
      cv.width=Math.max(1,Math.round(source.width*scale)); cv.height=Math.max(1,Math.round(source.height*scale));
      const ctx=cv.getContext('2d');
      ctx.drawImage(source,0,0,cv.width,cv.height);
      thumbnail=cv.toDataURL('image/jpeg',.76);
      const small=document.createElement('canvas');
      small.width=Math.min(128,cv.width); small.height=Math.min(128,cv.height);
      const c=small.getContext('2d');
      c.drawImage(cv,0,0,small.width,small.height);
      stats=inspect(c.getImageData(0,0,small.width,small.height).data,small.width,small.height);
      sync();
    }
    function update(commit){
      if(!edit) return;
      if(edit.expected!==io.state()){
        edit=null; note='参数已改变，请重新选择方案'; sync(); return;
      }
      const layers=(edit.masks||[]).map(m=>({zone:m.zone,params:blend({},m.params,amount)}));
      const next=blend(edit.base.params,edit.delta,amount);
      edit.actual={};
      for(const [key,value] of Object.entries(next))edit.actual[key]=value-(edit.base.params[key]||0);
      io.apply(edit.base,next,layers,amount,commit);
      edit.expected=io.state();
      if(edit.turn) edit.turn.strength=amount;
      sync();
    }
    function select(style){
      if(!stats || busy) return;
      const reuse=edit && edit.style && edit.expected===io.state();
      const base=reuse?edit.base:io.capture();
      if(reuse) io.restore(base);
      if(!reuse) amount=100;
      edit={base,style,delta:style==='推荐'?recommend(stats).params:styles(stats)[style],zone:'',expected:io.state()};
      note='本地方案 · '+style+'，切换方案不会叠加';
      update(true);
    }
    async function run(vision,approved){
      if(!stats || busy) return;
      const text=draft.trim() || '自动优化';
      const job=++serial, state=io.state();
      busy=true; note='正在分析…'; sync();
      try{
        const cfg=await io.settings();
        if(job!==serial) return;
        const remote=cfg.mode==='api';
        if(!vision && remote && el('send').textContent!=='联网文字'){
          el('send').textContent='联网文字';
          throw Error('已切换为联网文字，请确认后再次点击');
        }
        if(vision && !remote) throw Error('请先在 AI 设置中接入支持图片的模型');
        const endpoint=JSON.stringify([cfg.base_url,cfg.model]);
        if(vision && approved!==endpoint){
          el('consent').hidden=false;
          el('details').textContent='本次向 '+cfg.base_url+'（'+cfg.model+'）发送最长边 512 像素的 JPEG、统计、参数和最近对话。画面可能含人脸或文字。';
          el('yes').onclick=()=>{el('consent').hidden=true;run(true,endpoint);};
          el('consent').scrollIntoView({block:'nearest'});
          note='请确认本次看图请求'; return;
        }
        el('consent').hidden=true;
        const base=io.capture(), previous=turns[turns.length-1];
        let result;
        if(remote){
          const context={original:stats,current:clean(base.params),regions:base.masks.filter(m=>m.type!=='all').slice(-5).map(m=>({type:m.type,params:clean(m.params,true)})),recent:turns.filter(t=>t.endpoint===endpoint)
            .slice(-4).map(({text,reason,zone,strength})=>({text,reason,zone,strength})),request:text};
          const msg=JSON.stringify(context);
          const content=vision?[{type:'text',text:msg},{type:'image_url',image_url:{url:thumbnail}}]:msg;
          const raw=await io.ask(cfg,[{role:'system',content:instruction},{role:'user',content}]);
          const match=String(raw).match(/\{[\s\S]*\}/);
          if(!match) throw Error('模型没有返回调色参数');
          result=JSON.parse(match[0]);
        } else {
          result=offline(text,stats,previous && previous.zone);
          if(io.fallback && !result.masks && !Object.keys(result.params).length) result=await io.fallback(text);
        }
        if(job!==serial) return;
        if(state!==io.state()) throw Error('参数已更改，已忽略旧结果');
        const {delta,masks}=normalize(result);
        if(base.masks.filter(m=>m.type!=='all').length+masks.length>8)throw Error('最多可用 8 个蒙版，请先移除不用的蒙版');
        const zone=masks.length ? masks[masks.length-1].zone : '';
        if(!Object.keys(delta).length && !masks.length) throw Error('没有可用调整，请试试“再暖一点”或“压暗天空”');
        const reason=String(result.reason || '已调整').slice(0,120);
        const turn={text:text.slice(0,180),reason,zone,endpoint:remote?endpoint:null,strength:100};
        edit={base,delta,masks,expected:state,turn}; amount=100;
        turns.push(turn); turns=turns.slice(-6);
        note=(vision?'联网看图':remote?'联网文字':'离线')+' · '+(masks.length?masks.map(m=>({sky:'天空',lower:'下半部',center:'中心'}[m.zone])).join('、'):'全图');
        if(draft.trim()===text){draft='';el('input').value='';}
        update(true);
      }catch(e){
        if(job===serial) note='未应用 · '+(e instanceof SyntaxError?'模型响应格式不兼容':e.message);
      }finally{
        if(job===serial){busy=false;sync();}
      }
    }
    function labelMode(){
      const send=el('send');
      io.settings().then(cfg=>{send.textContent=cfg.mode==='api'?'联网文字':'离线调整';}).catch(()=>{send.textContent='按设置调整';});
    }
    function modeChanged(){
      serial++; busy=false;
      if(panel) {
        el('consent').hidden=true;
        labelMode();
      }
      sync();
    }
    function mount(root){
      panel=root;
      root.innerHTML='<div data-coach="summary"></div><div class="yy-options"></div>'+
        '<div class="yy-options"><button data-coach="suggest"></button></div>'+
        '<div data-coach="changes"></div>'+
        '<label class="yy-amount">本次强度 <input data-coach="range" type="range" min="0" max="100" step="1"><span data-coach="amount"></span></label>'+
        '<div data-coach="turns"></div><textarea data-coach="input" rows="2" maxlength="500" placeholder="例如：天空再蓝一点，或留空自动优化"></textarea>'+
        '<div class="yy-options"><button data-coach="send">按设置调整</button><button data-coach="vision">联网看图…</button><button data-coach="clear">清对话</button></div>'+
        '<div data-coach="consent" hidden><div data-coach="details"></div><button data-coach="yes">仅发送这一次</button> <button data-coach="no">取消</button></div>'+
        '<div data-coach="note" role="status"></div><div>方案在本机计算。联网文字发送指令、统计、参数和最近对话，不含照片。</div>'+
        '<details><summary>方案对比与风格收藏</summary>'+
        '<div class="yy-options"><button data-coach="saveA">存为 A</button><button data-coach="saveB">存为 B</button><button data-coach="A">看 A</button><button data-coach="B">看 B</button></div>'+
        'A/B 仅本图有效，切换会应用方案。手机沿用当前 LUT。'+
        '<div class="yy-options"><button data-coach="write">记住风格</button><button data-coach="read">套用风格</button><button data-coach="delete">删除收藏</button></div>'+
        '仅收藏一套全局滑杆参数，再次保存会覆盖。不含照片、蒙版、曲线和 LUT。</details>';
      root.className='yy-coach';
      if(!document.getElementById('yy-coach-css')){
        const css=document.createElement('style');css.id='yy-coach-css';
        css.textContent='.yy-coach{font:12px/1.55 system-ui;color:#b7bdc6;overflow-wrap:anywhere}.yy-coach .yy-options,.yy-coach .yy-amount{display:flex;align-items:center;gap:4px;margin:8px 0;flex-wrap:wrap}.yy-coach button{flex:1;background:#30343b;border:1px solid #474e58;border-radius:7px;padding:8px 2px;font-size:12px;color:#eee;cursor:pointer;white-space:nowrap}.yy-coach button[aria-pressed=true],.yy-coach [data-coach=send]{background:#efc25c;color:#161616;border-color:transparent}.yy-coach button:disabled{opacity:.55}.yy-coach input{flex:1;min-width:0;width:0;accent-color:#efc25c}.yy-coach textarea{box-sizing:border-box;width:100%;background:#141619;border:1px solid #40464d;color:#eee;border-radius:6px;padding:7px;font:13px/1.4 system-ui}.yy-coach [data-coach=turns]{white-space:pre-line;max-height:90px;overflow:auto;margin-bottom:5px}.yy-coach [data-coach=note]{color:#efc25c}.yy-coach [data-coach=consent]{background:#292923;padding:8px}';
        document.head.appendChild(css);
      }
      for(const style of ['自然','通透','暖光','电影']){
        const b=document.createElement('button');b.dataset.style=style;b.textContent=style;
        b.onclick=()=>select(style);root.querySelector('.yy-options').appendChild(b);
      }
      labelMode();
      el('input').value=draft; el('input').oninput=e=>{draft=e.target.value;};
      el('range').oninput=e=>{amount=Number(e.target.value);update(false);};
      el('range').onchange=()=>update(true);
      el('send').onclick=()=>run(false);el('vision').onclick=()=>run(true);
      el('suggest').onclick=()=>select('推荐');
      for(const id of ['A','B']){
        el('save'+id).onclick=()=>{slots[id]=io.state();note='已保存方案 '+id;sync();};
        el(id).onclick=()=>{if(slots[id]){io.recall(slots[id]);note='已应用方案 '+id;sync();}};
      }
      for(const op of ['write','read','delete'])el(op).onclick=()=>memory(op);
      el('clear').onclick=reset;
      el('no').onclick=()=>{el('consent').hidden=true;note='已取消，未发送图片';sync();};
      sync();
    }
    return {photo,mount,reset,modeChanged};
  }
  return {inspect,recommend,offline,normalize,styles,clean,blend,create};
})();
