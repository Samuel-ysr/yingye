// Shared tools for both WebViews and the local desktop UI.
const Studio = (() => {
  function sample(source) {
    const cv=document.createElement('canvas'), w=source.naturalWidth||source.width, h=source.naturalHeight||source.height;
    const s=Math.min(1,480/Math.max(w,h));
    cv.width=Math.max(1,Math.round(w*s));cv.height=Math.max(1,Math.round(h*s));
    const ctx=cv.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0,cv.width,cv.height);
    return ctx.getImageData(0,0,cv.width,cv.height);
  }
  function measure(image){
    const bins=Array.from({length:4},()=>new Uint32Array(256)), a=image.data;
    let count=0, black=0, white=0;
    for(let i=0;i<a.length;i+=4){
      if(a[i+3]===0) continue;
      const r=a[i],g=a[i+1],b=a[i+2],y=Math.round(.2126*r+.7152*g+.0722*b);
      bins[0][r]++;bins[1][g]++;bins[2][b]++;bins[3][y]++;
      count++;black+=y<=2;white+=y>=253;
    }
    return {bins,count,black,white};
  }
  function quantile(stats,c,q){
    let total=0;
    for(let v=0;v<256;v++){
      total+=stats.bins[c][v];
      if(total>=stats.count*q) return v;
    }
    return 255;
  }
  function transfer(a,b){
    if(!a.count || !b.count) throw Error('照片没有可见像素');
    // Regularized quantile mapping; keep endpoints and limit extreme casts.
    return [0,1,2].map(c=>{
      const knots=[[0,0]];
      for(let i=1;i<20;i++){
        const x=quantile(a,c,i/20), y=quantile(b,c,i/20);
        const luma=quantile(b,3,i/20)-quantile(a,3,i/20);
        const shift=Math.max(-68,Math.min(68,(y-x)-.55*luma));
        const last=knots[knots.length-1];
        if(x>last[0]+2 && x<253) knots.push([x,Math.max(last[1],Math.min(255,x+shift))]);
      }
      knots.push([255,255]);
      return Array.from({length:256},(_,i)=>{
        const j=knots.findIndex(p=>p[0]>=i);
        if(j<1)return 0;
        const [x,y]=knots[j-1], [u,v]=knots[j];
        return +( (y+(v-y)*(i-x)/(u-x))/255 ).toFixed(7);
      });
    });
  }
  function mask(kind,stats){
    const lo=quantile(stats,3,.28)/255,hi=quantile(stats,3,.74)/255;
    const definitions={
      shadows:['提亮暗部',{exposure:.32},Math.min(.52,Math.max(.1,lo))],
      lights:['压低亮部',{exposure:-.28},Math.max(.48,Math.min(.92,hi))],
      foliage:['增强绿植',{saturation:18,contrast:6},0],
      sky:['加深蓝天',{temp:-10,exposure:-.14,saturation:10},0]
    };
    const [name,params,cut]=definitions[kind];
    return {name,type:kind==='sky'?'sky':'smart',geo:{kind,cut},params,invert:false,brushOn:false};
  }
  function draw(canvas,stats,mode){
    const ctx=canvas.getContext('2d'), h=canvas.height, w=canvas.width;
    ctx.fillStyle='#101419';ctx.fillRect(0,0,w,h);
    ctx.strokeStyle='#29313b';ctx.lineWidth=1;
    for(let x=1;x<4;x++){ctx.beginPath();ctx.moveTo(w*x/4,0);ctx.lineTo(w*x/4,h);ctx.stroke();}
    if(!stats)return;
    const channels=mode==='rgb'?[0,1,2]:[3];
    let peak=1;
    for(const c of channels) for(const v of stats.bins[c]) peak=Math.max(peak,v);
    ctx.globalCompositeOperation='lighter';
    for(const c of channels){
      ctx.fillStyle=['#ed5154a8','#49c28799','#528affe0','#dde6eecc'][c];
      for(let x=0;x<256;x++){
        const y=(h-5)*Math.sqrt(stats.bins[c][x]/peak);
        ctx.fillRect(w*x/256,h, w/256,-y);
      }
    }
    ctx.globalCompositeOperation='source-over';
  }

  let database;
  async function localDraft(key,op,value){
    if(!database) database=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('yingye-edits',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('photos');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    return new Promise((resolve,reject)=>{
      const tx=database.transaction('photos',op==='read'?'readonly':'readwrite');
      const store=tx.objectStore('photos');
      const request=op==='read'?store.get(key):op==='delete'?store.delete(key):store.put(value,key);
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  async function identity(file){
    const bytes=new Uint8Array(await new Blob([file.slice(0,32768),file.slice(-32768)]).arrayBuffer());
    let fingerprint=2166136261;
    for(const byte of bytes) fingerprint=Math.imul(fingerprint^byte,16777619);
    return file.size+'-'+(fingerprint>>>0)+'-'+file.name;
  }

  // Stored ZIP, with UTF-8 names. Photos are already compressed.
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);
    return i>>>0;
  });
  function archive(){
    const files=[],catalog=[];
    let offset=0;
    return {
      async add(filename,blob){
        if(offset+blob.size>=0xff000000) throw Error('压缩包接近 4 GB，请分批导出');
        let crc=-1;
        const reader=blob.stream().getReader();
        while(true){
          const {done,value}=await reader.read();if(done)break;
          for(const n of value)crc=(crc>>>8)^crcTable[(crc^n)&255];
        }
        const name=new TextEncoder().encode(filename), head=new Uint8Array(30+name.length), v=new DataView(head.buffer);
        v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,2048,true);
        v.setUint16(12,33,true);v.setUint32(14,(crc^-1)>>>0,true);
        v.setUint32(18,blob.size,true);v.setUint32(22,blob.size,true);v.setUint16(26,name.length,true);head.set(name,30);
        const dir=new Uint8Array(46+name.length),d=new DataView(dir.buffer);
        d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true);dir.set(head.subarray(4,30),6);
        d.setUint32(42,offset,true);dir.set(name,46);catalog.push(dir);
        files.push(head,blob);offset+=head.length+blob.size;
      },
      finish(){
        const end=new Uint8Array(22),v=new DataView(end.buffer);
        v.setUint32(0,0x06054b50,true);v.setUint16(8,catalog.length,true);v.setUint16(10,catalog.length,true);
        v.setUint32(12,catalog.reduce((sum,f)=>sum+f.length,0),true);v.setUint32(16,offset,true);
        return new Blob([...files,...catalog,end],{type:'application/zip'});
      }
    };
  }
  function create(io){
    const root=document.createElement('section');
    root.id='yyStudio';root.hidden=true;
    root.innerHTML=[
      '<div class="yyHead"><strong>工作台</strong><span id="yySaved"></span><button id="yyClose" aria-label="关闭工作台">×</button></div>',
      '<div class="yyScope"><div class="yyLine"><b>效果直方图</b><button id="yyMode">RGB ⇄ 亮度</button></div>',
      '<canvas id="yyGraph" width="512" height="132"></canvas><div class="yyLine"><span id="yyBlack">暗部</span><span id="yyWhite">亮部</span></div></div>',
      '<nav><button data-tab="look">参考图</button><button data-tab="zone">智能蒙版</button><button data-tab="batch">批量</button><button data-tab="draft">工程</button></nav>',
      '<div data-pane="look"><div class="yyLine"><b>匹配色调</b><button id="yyRemove">移除匹配</button></div>',
      '<input hidden id="yyRef" type="file" accept="image/jpeg,image/png,image/webp"><button class="yyMain" id="yyChoose">＋ 选择参考照片</button>',
      '<div id="yySwatches" aria-label="映射后的灰阶色调"></div>',
      '<label class="yyLine">匹配强度<input type="range" id="yyAmount" min="0" max="100"><output id="yyValue"></output></label>',
      '<p>在本机分析参考图的明暗与色彩分布，保留当前手动调整。支持 JPG、PNG 和 WebP。</p></div>',
      '<div data-pane="zone"><b>按原图选区</b><div class="yyGrid"><button data-kind="shadows">提亮暗部</button><button data-kind="lights">压低亮部</button><button data-kind="sky">加深蓝天</button><button data-kind="foliage">增强绿植</button></div>',
      '<p>根据亮度、颜色和位置估算选区。添加后可在「蒙版」中微调或删除，最多 8 层。</p></div>',
      '<div data-pane="batch"><b>同步当前效果</b><input id="yyFiles" type="file" multiple hidden><button class="yyMain" id="yyPick">＋ 选择多张照片</button>',
      '<div class="yyLine"><select id="yyFormat" aria-label="批量输出格式"><option value="jpeg">JPEG · 95%</option><option value="png">PNG · 8 位</option><option value="png16">PNG · 16 位</option></select><button id="yyRun">开始导出</button></div>',
      '<label><input type="checkbox" id="yyMasks"> 同步蒙版位置与参数</label><p id="yyWhere"></p><progress hidden id="yyProgress"></progress><div id="yyErrors"></div></div>',
      '<div data-pane="draft"><b>本机工程</b><p>编辑会自动保存到本机。重新导入同一原图即可恢复。只保存调色设置、曲线、蒙版和风格数据，不包含原照片、参考照片或 AI 密钥。</p>',
      '<div class="yyGrid"><button id="yySave">立即保存</button><button id="yyClear">删除工程</button></div></div>',
      '<div role="status" id="yyNote"></div>'
    ].join('');
    const style=document.createElement('style');
    style.textContent=[
      '#yyStudio,#yyResume{box-sizing:border-box;position:fixed;z-index:78;color:#e9edf3;background:#191e26;border:1px solid #39424e;box-shadow:0 16px 54px #0008;font:13px/1.6 system-ui;letter-spacing:0}',
      '#yyStudio{right:14px;top:54px;width:352px;max-height:calc(100dvh - 74px);overflow:auto;padding:15px 17px 18px;border-radius:16px}',
      '#yyStudio [hidden],#yyStudio[hidden],#yyResume[hidden]{display:none!important}',
      '#yyStudio button,#yyStudio select,#yyResume button,.yyLaunch{font:inherit;color:#e1e6ec;background:#28313c;border:1px solid #394454;border-radius:8px;padding:7px 10px;cursor:pointer}',
      '#yyStudio button:hover,#yyResume button:hover{background:#374557}#yyStudio button:disabled{opacity:.45;cursor:default}',
      '#yyStudio .yyHead,#yyStudio .yyLine,#yyStudio nav,#yyResume{display:flex;align-items:center;justify-content:space-between;gap:7px}',
      '#yyStudio .yyHead strong{font-size:17px}#yyStudio #yySaved{font-size:11px;margin-left:auto;color:#89cbb2}',
      '#yyStudio #yyClose{font-size:21px;line-height:1;background:none;border:0}#yyStudio .yyScope{margin:10px 0;background:#101419;padding:7px 10px;border-radius:10px;color:#aab5c4;font-size:11px}',
      '#yyStudio canvas,#yyMini{display:block;width:100%;height:78px}#yyMini{height:60px;cursor:pointer}#yyStudio #yyMode{background:none;border:0;color:#a7bed2;padding:3px}',
      '#yyStudio nav{gap:2px;background:#11161c;padding:4px;margin-bottom:15px;border-radius:10px}#yyStudio nav button{flex:1;white-space:nowrap;font-size:12px;padding:7px 0;background:none;border:0;color:#a9b3c0}',
      '#yyStudio nav button.on,#yyStudio #yyRun,#yyResume #yyRestore,.yyLaunch{background:#efc16c;color:#191b20;border-color:transparent;font-weight:600}',
      '#yyStudio .yyGrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}#yyStudio .yyMain{width:100%;padding:14px 5px;margin:12px 0;border:1px dashed #62768b;background:#202933;color:#f7d496}',
      '#yyStudio p,#yyErrors{font-size:12px;color:#a5b0bf;margin:10px 0 0;overflow-wrap:anywhere;white-space:pre-line}#yyStudio #yyRemove{font-size:11px;padding:4px 8px}#yyStudio input[type=range]{flex:1;min-width:50px;width:auto;accent-color:#efc16c}#yyStudio input[type=checkbox]{width:auto;accent-color:#efc16c}#yyStudio select{width:auto}#yyStudio label{display:block;margin-top:9px}#yyStudio output{min-width:38px;text-align:right}',
      '#yyNote{margin-top:9px;color:#f3c779;overflow-wrap:anywhere;font-size:12px}#yyStudio progress{width:100%;accent-color:#efc16c}',
      '#yyResume{top:60px;left:50%;transform:translateX(-50%);border-radius:12px;padding:10px;z-index:82;max-width:96vw;width:max-content}#yyResume button{white-space:nowrap}#yyResume span{font-size:12px}',
      '#mBar .yyLaunch{flex:1;border:0;background:none;color:#e8bf76;display:flex;align-items:center;flex-direction:column;justify-content:center;font-size:11px;gap:2px;padding:0}#mBar .yyLaunch span{font-size:17px;line-height:1}',
      '.top .yyLaunch{font-size:12px;padding:5px 12px}#yyStudio label input{vertical-align:middle}',
      '@media(max-width:900px){#yyStudio{top:auto;bottom:0;left:0;right:0;width:100%;border-radius:18px 18px 0 0;max-height:65vh;max-height:65dvh;padding:10px 16px calc(14px + env(safe-area-inset-bottom))}#yyStudio canvas{height:52px}#yyStudio .yyScope{margin:6px 0}#yyStudio button{min-height:34px}#yyStudio #yyMode{min-height:22px}#yyResume{top:calc(55px + env(safe-area-inset-top))}}'
    ].join('\n');
    const resume=document.createElement('div');resume.id='yyResume';resume.hidden=true;
    resume.innerHTML='<span>找到本机工程</span><button id="yyRestore">恢复</button><button id="yyFresh">从原图开始</button>';
    style.textContent += [
      ':root{--panel:#191e25;--line:#2a323d;--canvas:#0c0f13;--dim:#97a5b6;--accent:#d9ad60}',
      '.top .brand{font-size:17px;font-weight:700;letter-spacing:1px}.top .btn,.top .yyLaunch{border-radius:7px;padding:7px 12px}.top .btn.icon{padding:5px}.top .btn.primary{background:#e9b968;color:#16191e;border-color:transparent;font-weight:600}.top .btn:disabled{opacity:.48}',
      '.top .yyLaunch{background:#332e26;border-color:#645238;color:#f7ce85}.top .yyLaunch:hover,.top .yyLaunch[aria-expanded=true]{background:#efc16c;color:#171b20}',
      '.left .sec h3,.right .sec h3{background:#202631;font-size:12px;letter-spacing:.3px;color:#d7dee7;padding:10px 12px}.left .sec h3:hover,.right .sec h3:hover{background:#2b3341}',
      '.left select,.right select,.left .cbtn,.right .cbtn{border-color:#39424e;border-radius:6px;background:#11161c}.left .body,.right .body{padding:10px 12px 12px}.left #presets{display:grid;grid-template-columns:1fr 1fr;gap:5px}.left .preset{background:#262e38;padding:8px 5px;text-align:center;border-radius:6px}.left .preset:hover{background:#354150}.left .preset.on{color:#f8cf85;background:#423622}',
      '.right .s .val{color:#ebbf78}.right .s .name{color:#d1d9e3}body .frame.on{border-color:#eac079}body .frame{border-radius:6px}.canvas .hint,#stage #empty{color:#9eabbc;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:11px;font-size:12px;line-height:1.65;text-align:center}',
      '#yyStart{background:#efc16c;color:#191b20;border-radius:9px;padding:11px 22px;font:600 14px system-ui;border:none;cursor:pointer}.yyWelcome{font-size:22px;color:#eef0f5;font-weight:600}.yyMark{width:62px;height:56px;color:#edbf73}.yyFileOver{outline:2px dashed #e9ba6c;outline-offset:-12px}',
      '#mTop,#mBar{background:#151b22!important}#mTop .mImport{color:#f4ca83!important;background:#342c22!important;border-color:#725935!important}#mTop .mico{color:#d2dae3!important;background:#242c36!important;border-color:#343e4b!important}#mBar .mb{color:#a4afbd!important;font-size:11px!important}#mBar .mb.on{color:#efc16c!important}#mBar .mb .ic{font-size:18px!important}',
      '#mSheet{background:rgba(21,27,34,.97)!important}#mSheet .mbtn2:not(.primary){border-radius:8px}.yy-studio-open #mSheet{visibility:hidden}#yyStudio button:focus-visible,.yyLaunch:focus-visible{outline:2px solid #edc784;outline-offset:2px}',
      '#yySwatches{display:flex;height:8px;overflow:hidden;border-radius:6px;margin:4px 0}#yySwatches i{flex:1}',
      '@media(min-width:901px){body:has(.top){grid-template-columns:clamp(222px,18vw,284px) minmax(0,1fr) clamp(280px,22vw,334px);grid-template-rows:50px minmax(0,1fr) 86px}.yy-studio-open #canvasView{right:var(--yy-right,0px)!important}.yy-studio-open #stage{right:374px}.yy-studio-open .zoombar{right:calc(12px + var(--yy-right,0px))}#yyStudio{top:58px;max-height:calc(100vh - 74px)}.yy-studio-open .right{visibility:hidden}}',
      '@media(max-width:900px){.yy-studio-open #stage{bottom:var(--yy-sheet)!important}.yy-studio-open #canvasView{bottom:calc(var(--yy-sheet) - 58px)!important}#yyStudio{padding-bottom:calc(14px + max(env(safe-area-inset-bottom),var(--sai-bottom,0px)))}.yy-studio-open .zoombar{display:none}}'
    ].join('');
    document.head.append(style);document.body.append(root,resume);
    const get=id=>document.getElementById('yy'+id);
    let photo=null, current=null, mode='rgb', key=null, version=0, previous=null, base='', timer, queued=Promise.resolve();
    let files=[],busy=false,stop=false, ready=false, suspended=false;
    const note=msg=>get('Note').textContent=msg;
    const saved=msg=>get('Saved').textContent=msg;
    const draft=io.draft||localDraft;
    function refresh(){
      const ref=io.look();
      get('Amount').disabled=get('Remove').disabled=!ref;
      get('Amount').value=ref?ref.strength:65;
      get('Value').textContent=get('Amount').value+'%';
      get('Choose').textContent=ref?'更换参考照片':'＋ 选择参考照片';
      const swatches=get('Swatches');swatches.hidden=!ref;
      if(ref){
        swatches.replaceChildren();
        for(let i=10;i<=250;i+=20){
          const swatch=document.createElement('i');
          const rgb=ref.curves.map(c=>Math.round(i+(255*c[i]-i)*ref.strength/100));
          swatch.style.background='rgb('+rgb.join(',')+')';swatches.appendChild(swatch);
        }
      }
      get('Run').disabled=!busy && (!files.length || !photo);
      get('Choose').disabled=get('Pick').disabled=!photo || busy;
      root.querySelectorAll('[data-kind]').forEach(b=>b.disabled=!photo);
      get('Save').disabled=get('Clear').disabled=!ready || !key || !!previous;
    }
    function tab(name){
      root.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('on',b.dataset.tab===name));
      root.querySelectorAll('[data-pane]').forEach(p=>p.hidden=p.dataset.pane!==name);
      if(!busy) note(photo?'':'请先导入一张照片');
      refresh();
    }
    root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
    const start=get('Start');
    if(start) start.onclick=()=>document.getElementById('file').click();
    const stage=document.getElementById('canvas')||document.getElementById('stage');
    stage.addEventListener('dragover',e=>{e.preventDefault();stage.classList.add('yyFileOver');});
    stage.addEventListener('dragleave',()=>stage.classList.remove('yyFileOver'));
    stage.addEventListener('drop',e=>{
      e.preventDefault();stage.classList.remove('yyFileOver');
      const file=e.dataTransfer.files[0];
      if(file)io.drop(file);
    });
    function fit(){
      document.body.classList.toggle('yy-studio-open',!root.hidden);
      document.body.style.setProperty('--yy-sheet',root.offsetHeight+'px');
      document.body.style.setProperty('--yy-right',Math.max(0,stage.getBoundingClientRect().right-root.getBoundingClientRect().left+8)+'px');
      document.querySelectorAll('.yyLaunch').forEach(b=>b.setAttribute('aria-expanded',String(!root.hidden)));
      if(io.fit)io.fit();
    }
    if(typeof ResizeObserver!=='undefined') new ResizeObserver(fit).observe(root);
    window.addEventListener('resize',fit);
    function show(){
      root.hidden=!root.hidden;
      if(!root.hidden){refresh();plot();if(!photo)note('请先导入一张照片');}
      fit();
    }
    get('Close').onclick=show;
    document.addEventListener('keydown',e=>{if(e.key==='Escape' && !root.hidden)show();});
    document.querySelectorAll('.yyLaunch').forEach(b=>b.onclick=show);
    if(get('Mini')) get('Mini').onclick=show;
    function plot(){
      if(get('Mini'))draw(get('Mini'),current,mode);
      draw(get('Graph'),current,mode);
      if(!current || !current.count){get('Black').textContent='近黑';get('White').textContent='近白';return;}
      get('Black').textContent='近黑 '+(100*current.black/current.count).toFixed(1)+'%';
      get('White').textContent='近白 '+(100*current.white/current.count).toFixed(1)+'%';
    }
    function preview(source){
      current=measure(sample(source));plot();
      if(!root.hidden) refresh();
    }
    get('Mode').onclick=()=>{mode=mode==='rgb'?'luma':'rgb';get('Mode').textContent=mode==='rgb'?'RGB ⇄ 亮度':'亮度 ⇄ RGB';plot();};
    function save(force=false){
      clearTimeout(timer);
      if(!ready || !key || previous || (suspended && !force)) return;
      const state=io.snapshot(), target=key, seq=version;
      if(!force && state===base) return;
      base=state;saved('正在保存…');
      queued=queued.then(()=>draft(target,'write',{schema:1,time:Date.now(),state})).then(()=>{
        if(seq===version) saved('已保存到本机');
      }).catch(()=>{if(seq===version){base='';saved('保存失败');note('请检查本机存储空间和权限');}});
    }
    function changed(){
      if(!ready || previous || suspended)return;
      clearTimeout(timer);timer=setTimeout(()=>save(),400);
    }
    function leave(){
      delete get('Clear').dataset.confirm;get('Clear').textContent='删除工程';
      save();version++;key=null;ready=false;previous=null;suspended=false;
      photo=current=null;resume.hidden=true;plot();saved('');note('');refresh();
    }
    async function open(file,source,id){
      const seq=version;
      photo=measure(sample(source));current=photo;plot();refresh();note('');
      base=io.snapshot();
      try{
        const k=id || await identity(file);
        await queued;
        const found=await draft(k,'read');
        if(seq!==version)return;
        key=k;ready=true;
        if(found && found.schema===1 && found.state!==base){
          previous=found;resume.hidden=false;
          resume.querySelector('span').textContent='发现工程 · '+new Date(found.time).toLocaleDateString();
          saved('等待恢复');
        }else {saved(found?'已保存到本机':'自动保存已开启');changed();}
      }catch(_){if(seq===version)saved('本机存储不可用');}
      refresh();
    }
    get('Restore').onclick=()=>{
      try{
        io.restore(previous.state);base=previous.state;previous=null;resume.hidden=true;saved('已恢复');refresh();
      }catch(_){resume.querySelector('span').textContent='工程无法恢复';}
    };
    get('Fresh').onclick=()=>{previous=null;resume.hidden=true;saved('新编辑将覆盖旧工程');refresh();changed();};
    get('Save').onclick=()=>{suspended=false;save(true);};
    get('Clear').onclick=()=>{
      const b=get('Clear');
      if(!b.dataset.confirm){b.dataset.confirm='1';b.textContent='再次点击删除';setTimeout(()=>{delete b.dataset.confirm;b.textContent='删除工程';},4000);return;}
      delete b.dataset.confirm;b.textContent='删除工程';clearTimeout(timer);suspended=true;
      const target=key,seq=version;
      queued=queued.then(()=>draft(target,'delete')).then(()=>{
        if(seq===version)saved('已删除 · 暂停自动保存');
      }).catch(()=>{if(seq===version)saved('删除失败');});
    };
    window.addEventListener('pagehide',()=>save());
    document.addEventListener('visibilitychange',()=>{if(document.hidden)save();});
    get('Choose').onclick=()=>get('Ref').click();
    get('Ref').onchange=async e=>{
      const file=e.target.files[0],seq=version;e.target.value='';
      if(!file || !photo)return;
      let bitmap;
      try{
        bitmap=await createImageBitmap(file);
        if(seq!==version)return;
        const curves=transfer(photo,measure(sample(bitmap)));
        io.setLook({curves,strength:65},true);refresh();note('已匹配色调，可拖动强度比较效果');
      }catch(_){note('参考照片无法读取，请使用 JPG、PNG 或 WebP');}
      finally{if(bitmap)bitmap.close();}
    };
    get('Amount').oninput=get('Amount').onchange=e=>{
      if(!io.look())return;
      io.setLook({...io.look(),strength:Number(e.target.value)},e.type==='change');refresh();
    };
    get('Remove').onclick=()=>{io.setLook(null,true);refresh();note('已移除参考图效果');};
    root.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{
      if(!photo)return;
      const m=mask(b.dataset.kind,photo);
      if(io.add(m))note('已添加「'+m.name+'」，可在蒙版中继续微调');
      else note('已有 8 个蒙版，请先删除不需要的蒙版');
    });
    get('Files').accept=document.getElementById('file').accept;
    get('Pick').onclick=()=>get('Files').click();
    get('Files').onchange=e=>{
      files=Array.from(e.target.files);e.target.value='';
      get('Pick').textContent=files.length?'已选 '+files.length+' 张 · 重新选择':'＋ 选择多张照片';refresh();
    };
    get('Where').textContent='逐张应用当前调色、曲线及风格，原文件保持不变。不复制 GPS。'+(io.album?'结果保存到系统相册。':'结果合并为一个 ZIP 下载。');
    get('Run').onclick=async()=>{
      if(busy){stop=true;note('处理完当前照片后停止');return;}
      if(!files.length || !photo)return;
      const format=get('Format').value;
      let job;
      try{job=io.batch(get('Masks').checked,format);}catch(e){note(e.message);return;}
      const progress=get('Progress'), errors=[], zip=io.album?null:archive();
      busy=true;stop=false;get('Format').disabled=get('Masks').disabled=true;get('Run').textContent='停止';get('Pick').disabled=true;
      progress.hidden=false;progress.value=0;progress.max=files.length;get('Errors').textContent='';
      let success=0;
      try{
        for(let i=0;i<files.length && !stop;i++){
          const f=files[i];note('正在处理 '+(i+1)+' / '+files.length+' · '+f.name);
          try{
            const blob=await job(f);
            if(zip){
              const name=f.name.replace(/\.[^.]*$/,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_');
              await zip.add(String(i+1).padStart(3,'0')+'_'+name+'_graded.'+(format==='jpeg'?'jpg':'png'),blob);
            }
            success++;
          }catch(err){errors.push(f.name+' · '+err.message);}
          progress.value=i+1;
        }
        if(zip && success){
          const a=document.createElement('a'),url=URL.createObjectURL(zip.finish());
          a.href=url;a.download='Yingye-'+Date.now()+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),90000);
        }
        note((stop?'已停止 · ':'')+(zip?'已打包 ':'已保存 ')+success+' 张，失败 '+errors.length+' 张');
        get('Errors').textContent=errors.join('\n');
      }catch(err){note('导出失败 · '+err.message);}
      finally{busy=false;get('Format').disabled=get('Masks').disabled=false;get('Run').textContent='开始导出';refresh();}
    };
    tab('look');plot();
    return {open,leave,preview,changed,refresh};
  }
  return {create,sample,measure,transfer,mask,archive};
})();
