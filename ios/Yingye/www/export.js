// Full-resolution export. All native pixel buffers are little-endian.
const PhotoExport = (() => {
  const rawPattern=/\.(cr2|cr3|nef|arw|dng|raf|orf|rw2|raw|pef|srw|nrw|dcr|3fr)$/i;
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++) i=(i>>>1)^((i&1)?0xedb88320:0);
    return i>>>0;
  });
  function chunk(name,bytes){
    const a=new Uint8Array(bytes.length+12), view=new DataView(a.buffer);
    view.setUint32(0,bytes.length);
    for(let i=0;i<4;i++) a[4+i]=name.charCodeAt(i);
    a.set(bytes,8);
    let crc=-1;
    for(let i=4;i<a.length-4;i++) crc=(crc>>>8)^crcTable[(crc^a[i])&255];
    view.setUint32(a.length-4,(crc^-1)>>>0);
    return a;
  }
  function pngWriter(w,h){
    if(typeof CompressionStream==='undefined') throw Error('此系统不支持 16 位 PNG 压缩，请升级浏览器或系统');
    const header=new Uint8Array(13), view=new DataView(header.buffer);
    view.setUint32(0,w);view.setUint32(4,h);header[8]=16;header[9]=6;
    const parts=[new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('sRGB',new Uint8Array([0]))];
    const stream=new CompressionStream('deflate'), writer=stream.writable.getWriter();
    const drain=stream.readable.pipeTo(new WritableStream({
      write(bytes){parts.push(chunk('IDAT',bytes));}
    }));
    drain.catch(()=>{});
    return {
      async write(pixels,offset,rows){
        const stride=w*8+1, bytes=new Uint8Array(stride*rows);
        for(let y=0;y<rows;y++){
          let i=(offset+y)*w*4, j=y*stride;
          bytes[j++]=1; // PNG Sub filter, separately on both bytes of each sample.
          for(let x=0;x<w*4;x++,i++){
            const a=pixels[i], b=x>=4?pixels[i-4]:0;
            bytes[j++]=(a>>>8)-(b>>>8); bytes[j++]=a-b;
          }
        }
        await writer.write(bytes);
      },
      async finish(){
        await writer.close();await drain;
        parts.push(chunk('IEND',new Uint8Array()));
        return new Blob(parts,{type:'image/png'});
      },
      abort(){writer.abort().catch(()=>{});}
    };
  }

  async function nativeSource(file){
    const b64=await fileToBase64(file);
    const open=androidBridge ? JSON.parse(androidBridge.rawOpen(b64)||'null') :
      await nativeCall('rawOpen',{b64},90000);
    if(!open || !open.width || !open.height) throw Error('系统无法以高精度解码此 RAW，请尝试其他格式');
    const {width,height}=open;
    return {width,height,depth:16,
      async read(top,count){
        const reply=androidBridge ? {b64:androidBridge.rawRows(top,count)} :
          await nativeCall('rawRows',{top,count},60000);
        if(!reply || !reply.b64) throw Error('读取 RAW 分块失败');
        const bytes=atob(reply.b64), channels=androidBridge?3:4;
        if(bytes.length!==width*count*channels*2) throw Error('RAW 数据长度异常');
        const out=new Uint16Array(width*count*4);
        for(let i=0,j=0;i<out.length;i+=4){
          for(let k=0;k<channels;k++,j+=2) out[i+k]=bytes.charCodeAt(j)|(bytes.charCodeAt(j+1)<<8);
          if(channels===3) out[i+3]=65535;
        }
        return out;
      },
      close(){return androidBridge?androidBridge.rawClose():nativeCall('rawClose',{},10000);}
    };
  }

  // PNG16 RGB(A) scanlines. Keep only the previous filter row and the overlap.
  async function pngSource(file){
    if(!file.slice || !/\.png$/i.test(file.name)) return null;
    const header=new DataView(await file.slice(0,33).arrayBuffer());
    if(header.byteLength<33 || header.getUint32(0)!==0x89504e47 || header.getUint8(24)!==16) return null;
    const width=header.getUint32(16), height=header.getUint32(20);
    const channels=({2:3,6:4})[header.getUint8(25)];
    if(!width || !height || width>65535 || height>65535 || width*height>120000000) throw Error('图片尺寸超出限制');
    if(!channels || header.getUint8(28)!==0 || typeof DecompressionStream==='undefined') return null;
    let pos=33;
    const blocks=[];
    for(let n=0;pos+12<=file.size && n<16384;n++){
      const info=new DataView(await file.slice(pos,pos+8).arrayBuffer());
      const length=info.getUint32(0),tag=info.getUint32(4);
      if(pos+12+length>file.size) throw Error('PNG 数据不完整');
      if(tag===0x49444154) blocks.push(file.slice(pos+8,pos+8+length));
      if(tag===0x49454e44) break;
      // Let the browser handle profiles and orientation transforms.
      if(tag===0x69434350 || tag===0x65584966) return null;
      pos+=length+12;
    }
    const reader=new Blob(blocks).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const step=channels*2, rowSize=step*width;
    let prev=new Uint8Array(rowSize), row=new Uint8Array(rowSize+1), buf=new Uint8Array(),offset=0;
    let next=0, tail=new Uint16Array();
    async function scanline(){
      for(let j=0;j<row.length;){
        if(offset===buf.length){
          const packet=await reader.read();
          if(packet.done) throw Error('PNG 缺少像素数据');
          buf=packet.value;offset=0;
        }
        const n=Math.min(row.length-j,buf.length-offset);
        row.set(buf.subarray(offset,offset+n),j);offset+=n;j+=n;
      }
      const filter=row[0], bytes=row.subarray(1);
      if(filter>4) throw Error('PNG 滤波类型无效');
      if(filter) for(let i=0;i<rowSize;i++){
        const a=i>=step?bytes[i-step]:0,b=prev[i],c=i>=step?prev[i-step]:0;
        if(filter===1) bytes[i]+=a;
        else if(filter===2) bytes[i]+=b;
        else if(filter===3) bytes[i]+=(a+b)>>1;
        else {
          const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
          bytes[i]+=pa<=pb && pa<=pc?a:pb<=pc?b:c;
        }
      }
      prev.set(bytes);
    }
    return {width,height,depth:16,
      async read(top,count){
        const result=new Uint16Array(width*count*4), overlap=(next-top)*width*4;
        if(overlap<0 || overlap>tail.length) throw Error('PNG 分块顺序异常');
        result.set(tail.subarray(tail.length-overlap));
        let j=overlap;
        while(next<top+count){
          await scanline();
          for(let i=0;i<rowSize;i+=step){
            for(let k=0;k<step;k+=2) result[j++]=(prev[i+k]<<8)|prev[i+k+1];
            if(channels===3) result[j++]=65535;
          }
          next++;
        }
        tail=result.slice(-width*4*4);
        return result;
      },
      close(){return reader.cancel();}
    };
  }


  async function sourceFor(file){
    const png=await pngSource(file);
    if(png) return png;
    if(rawPattern.test(file.name) && (androidBridge || nativeBridge)) return nativeSource(file);
    const bmp=await decodePhoto(file,true);
    const scratch=document.createElement('canvas');
    scratch.width=bmp.width;
    return {width:bmp.width,height:bmp.height,depth:8,
      async read(y,count){
        scratch.height=count;
        const c=scratch.getContext('2d',{willReadFrequently:true});
        if(!c) throw Error('无法创建分块画布');
        c.drawImage(bmp,0,y,bmp.width,count,0,0,bmp.width,count);
        return c.getImageData(0,0,bmp.width,count).data;
      },
      close(){bmp.close();scratch.width=scratch.height=0;}
    };
  }

  async function encode(src,kind,quality,settings,pivot,report,valid) {
    const w=src.width,h=src.height,high=kind==='png16';
    const rows=Math.max(1,Math.min(192,Math.floor(180000/w)));
    const pad=(settings.sharpness||settings.clarity||settings.denoise?2:0)+(settings.chromaNR||settings.edgeBoost?1:0);
    const mime=kind==='jpeg'?'image/jpeg':'image/png';
    const png=high?pngWriter(w,h):null;
    let canvas,ctx,finished=false;
    try{
      if(!high){
        canvas=document.createElement('canvas');
        canvas.width=w;canvas.height=h;
        ctx=canvas.getContext('2d');
        if(!ctx) throw Error('无法创建全尺寸画布');
      }
      for(let y=0;y<h;y+=rows){
        if(!valid()) throw Error('已切换照片');
        const top=Math.max(0,y-pad), end=Math.min(h,y+rows+pad), n=Math.min(h-y,rows);
        const input=await src.read(top,end-top);
        const out=processImage(input,w,end-top,settings,{height:h,top,pivot,high});
        if(high) await png.write(out,y-top,n);
        else ctx.putImageData(new ImageData(out,w,end-top),0,top,0,y-top,w,n);
        report('正在处理 '+Math.round((y+n)*100/h)+'% · '+w+' × '+h);
        await new Promise(resolve=>setTimeout(resolve,0));
      }
      report('正在编码 '+w+' × '+h+'…');
      const blob=high?await png.finish():await new Promise(resolve=>canvas.toBlob(resolve,mime,quality/100));
      if(!blob || !blob.size) throw Error('编码失败，请检查可用内存或画布尺寸限制');
      finished=true;
      return blob;
    } finally {
      if(canvas) canvas.width=canvas.height=0;
      if(png && !finished) png.abort();
    }
  }
  return {sourceFor,encode,pngWriter,rawPattern};
})();
