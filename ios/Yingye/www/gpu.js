// Common preview adjustments only. Final exports always use the strip renderer.
const FastPreview = (() => {
  let gl,program,texture,uploaded,failed=false;
  function setup(){
    gl=document.createElement('canvas').getContext('webgl2',{antialias:false,premultipliedAlpha:false});
    if(!gl) throw Error('WebGL2');
    program=gl.createProgram();
    function shader(type,src){
      const sh=gl.createShader(type);
      gl.shaderSource(sh,src);gl.compileShader(sh);
      if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(sh));
      gl.attachShader(program,sh);gl.deleteShader(sh);
    }
    shader(gl.VERTEX_SHADER,`#version 300 es
      out vec2 uv;
      void main(){
        vec2 pos=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
        uv=vec2(pos.x,1.-pos.y); gl_Position=vec4(pos*2.-1.,0.,1.);
      }`);
    shader(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;
      in vec2 uv;out vec4 pixel;
      uniform sampler2D photo;
      uniform vec4 wb;
      uniform vec2 color;
      void main(){
        vec4 src=texture(photo,uv);
        vec3 rgb=clamp(clamp(src.rgb*wb.w,0.,1.)*wb.rgb,0.,1.);
        float hi=max(max(rgb.r,rgb.g),rgb.b),lo=min(min(rgb.r,rgb.g),rgb.b);
        if(hi>lo){
          float s=(hi-lo)/hi, a=s*(1.+color.x);
          a+=color.y*(60./255.)*(1.-pow(min(1.,a),1.5))*min(1.,a*10.);
          rgb=vec3(hi)+(rgb-vec3(hi))*(clamp(a,0.,1.)/s);
        }
        pixel=vec4(rgb,src.a);
      }`);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error('link');
    gl.useProgram(program);
    texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
    for(const axis of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D,axis,gl.NEAREST);
    gl.disable(gl.DITHER);
  }
  const supported=new Set(['exposure','temp','tint','saturation','vibrance']);
  return function preview(ctx,source,p){
    if(failed || p.referenceLook || p.lut || p.masks.length || ![...supported].some(k=>p[k])) return false;
    if(Object.entries(p).some(([k,v])=>typeof v==='number' && v && !supported.has(k) && !/^grade_.*_hue$/.test(k))) return false;
    if(Object.values(p.curves).some(pts=>pts.length!==2 || pts[0][0]!==0 || pts[0][1]!==0 || pts[1][0]!==1 || pts[1][1]!==1)) return false;
    try{
      if(!gl) setup();
      if(gl.isContextLost()) return false;
      const w=source.width,h=source.height;
      if(uploaded!==source){
        gl.canvas.width=w;gl.canvas.height=h;gl.viewport(0,0,w,h);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,source.data);
        uploaded=source;
      }
      const t=p.temp/100,g=p.tint/100;
      gl.uniform4f(gl.getUniformLocation(program,'wb'),(1+.25*t)*(1+.1*g),1-.18*g,1-.22*t,2**(p.exposure/2.2));
      gl.uniform2f(gl.getUniformLocation(program,'color'),p.saturation/100,p.vibrance/100);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if(gl.getError()!==gl.NO_ERROR) throw Error('draw');
      ctx.drawImage(gl.canvas,0,0);
      return true;
    }catch(_){failed=true;return false;}
  };
})();
