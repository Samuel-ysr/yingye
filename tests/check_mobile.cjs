const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(__dirname + '/../ios/Yingye/www/bundle.js','utf8');
const part = (a,b) => source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const elements = {exportGo:{},exportTip:{}}, $ = id => elements[id];
const snapshot=()=>JSON.stringify({P:{}});
const fileBlob = {name:'raw.dng'}, EXPORT = {quality:95}, P = {};
let saves=0, androidBridge=null, nativeBridge=true, fail=false;
const createImageBitmap = async f => {
  if(f === fileBlob) throw Error('unsupported');
  return {width:4,height:3,close(){}};
};
const fileToBase64 = async ()=>'test';
const nativeCall = async (action,data)=>{
  if(action==='rawOpen') return {width:4,height:3};
  if(action==='rawRows') return {b64:Buffer.alloc(4*3*8).toString('base64')};
  if(action==='rawClose') return {ok:true};
  if(action==='decode'){
    assert.equal(data.fullSize,true);
    return {ok:true,dataUrl:'data:image/jpeg;base64,AA=='};
  }
  assert.equal(data.mime,'image/png');
  saves++; return {ok:!fail};
};
const document = {createElement:()=>({
  getContext:()=>({drawImage(){},getImageData:()=>({data:[]}),putImageData(){}}),
  toBlob:cb=>cb({size:10})
})};
const ImageData=class {}, processImage=()=>[];
eval(part('const PhotoExport =', '/* ================= 参数') + part('async function decodePhoto','async function loadFile') +
     part('let exporting =','/* ================= LUT') +
     `
(async()=>{
  await Promise.all([doExport('png'),doExport('png')]);
  assert.equal(saves,1);
  assert.match(exportStatus,/4 × 3/);
  fail=true;
  await doExport('png');
  assert.match(exportStatus,/导出失败/);
  nativeBridge=null;
  androidBridge={rawOpen:()=>JSON.stringify({width:4,height:3}),rawRows:()=>Buffer.alloc(72).toString('base64'),rawClose(){},saveImage:()=>true};
  await doExport('jpeg');
  assert.match(exportStatus,/已保存/);
  androidBridge.rawOpen=()=>'';
  await doExport('jpeg');
  assert.match(exportStatus,/无法以高精度解码/);
  assert.equal(elements.exportGo.disabled,false);
  console.log('Mobile export OK');
})()
`);
