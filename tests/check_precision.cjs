const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../ios/Yingye/www/bundle.js'),'utf8');
const engine=source.slice(source.indexOf('const HUES'),source.indexOf('const PhotoCoach'));
const io=source.slice(source.indexOf('const PhotoExport ='),source.indexOf('/* ================= 参数'));
const {processImage,PhotoExport}=new Function(engine+io+'\nreturn {processImage,PhotoExport};')();
async function run(){
  const dir=process.argv[2],params=JSON.parse(process.argv[3]);
  const write=async(name,data,w,h,p)=>{
    const src={width:w,height:h,read:async(y,n)=>data.subarray(y*w*4,(y+n)*w*4)};
    const blob=await PhotoExport.encode(src,'png16',100,p,.18,()=>{},()=>true);
    fs.writeFileSync(path.join(dir,name),Buffer.from(await blob.arrayBuffer()));
  };
  const ramp=Uint16Array.from({length:65536*4},(_,i)=>i%4===3?65535:Math.floor(i/4));
  await write('test.png',ramp,256,256,{});
  const w=320,h=473, file=fs.readFileSync(path.join(dir,'data.bin'));
  const rgb=new Uint16Array(file.buffer,file.byteOffset,file.byteLength/2);
  const src=Uint16Array.from({length:w*h*4},(_,i)=>i%4===3?65535:rgb[Math.floor(i/4)*3+i%4]);
  await write('mobile.png',src,w,h,params);
  const detail={chromaNR:73,edgeBoost:44,lensLight:68,fadeFilm:19};
  await write('detail.png',src,w,h,detail);
  const p={...params,...detail,contrast:11,grain:17,clarity:13,denoise:15,vignette:22,masks:[{type:'linear',geo:{angle:90},params:{temp:15}}]};
  const all=processImage(src,w,h,p,{high:true,pivot:.18});
  for(let y=0;y<h;y+=81){
    const a=Math.max(0,y-3),b=Math.min(h,y+84),end=Math.min(h,y+81);
    const strip=processImage(src.subarray(a*w*4,b*w*4),w,b-a,p,{top:a,height:h,high:true,pivot:.18});
    assert.deepEqual(all.subarray(y*w*4,end*w*4),strip.subarray((y-a)*w*4,(end-a)*w*4));
  }
  const red=new Uint8ClampedArray([255,0,0,255,0,255,255,255]);
  const separated=processImage(red,2,1,{red_sat:-100});
  assert(separated[1]>0 && separated[4]===0);
  console.log('Mobile strip and hue tests OK');
}
run().catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1;});
