// Draws the camera picture with the look, zebras, peaking and false colour applied on the GPU.
window.MonitorGL = function (canvas) {
'use strict';
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
if (!gl) throw new Error('This device cannot run the monitor (WebGL 2 is missing).');
const VS = `#version 300 es
in vec2 p; out vec2 uv; uniform float uZoom; uniform vec2 uMid; uniform float uFlip; uniform vec2 uShift,uShear;
void main(){ vec2 t=p*.5+.5; t.y=1.-t.y; if(uFlip>.5)t.x=1.-t.x; uv=(t-.5)/uZoom+uMid+uShift; uv+=uShear*(uv.y-.5); gl_Position=vec4(p,0,1); }`;
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o;
uniform sampler2D uSrc; uniform sampler3D uLut;
uniform vec2 uPx; uniform float uDpr;
uniform int uBase,uZeb,uFalse,uPeak;
uniform vec2 uZebR; uniform float uPeakT; uniform vec3 uPeakC;
uniform float uBlack,uGamma,uCon,uSat,uTemp,uTint,uRoll;
const vec3 W=vec3(.2126,.7152,.0722);
float Y(vec2 q){return dot(texture(uSrc,q).rgb,W);}
vec3 slog(vec3 y){return mix(219.*(pow(vec3(10.),(y-.646596)/.432699)-.037584)/155.,(y-.0300012)/3.5388128,vec3(lessThan(y,vec3(.0300012))))*.9;}
vec3 oetf(vec3 x){x=max(x,0.);return mix(1.099*pow(x,vec3(.45))-.099,4.5*x,vec3(lessThan(x,vec3(.018))));}
vec3 knee(vec3 x,float k){return mix(x,k+(1.-k)*(1.-exp(-(x-k)/(1.-k))),vec3(greaterThan(x,vec3(k))));}
const mat3 SG=mat3(1.8779,-.1768,-.0262,-.7942,1.351,-.1484,-.0837,-.1742,1.1746);
vec3 look(vec3 c){
  if(uBase==1) c=knee(oetf(SG*slog(c)),.65);
  else if(uBase==2) c=texture(uLut,c*(32./33.)+.5/33.).rgb;
  c*=vec3(1.+.18*uTemp,1.-.12*uTint,1.-.18*uTemp);
  c=c*(1.-uBlack)+uBlack; c=pow(max(c,0.),vec3(1./uGamma)); c=(c-.42)*uCon+.42;
  if(uRoll>0.) c=knee(c,1.-.5*uRoll);
  return clamp(mix(vec3(dot(c,W)),c,uSat),0.,1.);
}
vec3 falseC(float y){
  bool s=uBase==1; float g=s?.32:.41;
  if(y<.02)return vec3(.42,.1,.6); if(y<(s?.07:.10))return vec3(.1,.3,.85);
  if(abs(y-g)<.03)return vec3(.2,.7,.25); if(abs(y-g-(s?.08:.14))<.025)return vec3(.95,.55,.65);
  if(y>=.98)return vec3(.95,.12,.1); if(y>=.92)return vec3(.98,.85,.15);
  return vec3(y);
}
void main(){
  vec3 s=texture(uSrc,uv).rgb; float y=dot(s,W); vec3 c=uFalse==1?falseC(y):look(s);
  if(uPeak==1){
    float a=Y(uv-vec2(uPx.x,0)),b=Y(uv+vec2(uPx.x,0)),d=Y(uv-vec2(0,uPx.y)),e=Y(uv+vec2(0,uPx.y));
    float a2=Y(uv-vec2(2.*uPx.x,0)),b2=Y(uv+vec2(2.*uPx.x,0)),d2=Y(uv-vec2(0,2.*uPx.y)),e2=Y(uv+vec2(0,2.*uPx.y));
    float fine=max(abs(2.*y-a-b),abs(2.*y-d-e)), wide=max(abs(2.*y-a2-b2),abs(2.*y-d2-e2));
    // Sharp edges carry most of their energy in the finest detail; soft ones do not.
    if(fine>uPeakT && fine>.45*wide) c=uPeakC;
  }
  if(uZeb==1 && y>=uZebR.x && y<=uZebR.y){
    float m=mod((gl_FragCoord.x+gl_FragCoord.y)/uDpr,9.);
    c=m<4.?vec3(.04):mix(c,vec3(1.),.35);
  }
  o=vec4(c,1);
}`;
const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(x)); return x; };
let U, lut, lutData = null, pics = new Map();
let wrap;
function init() {
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); gl.useProgram(pr);
  U = new Proxy({}, { get: (o, k) => k in o ? o[k] : (o[k] = gl.getUniformLocation(pr, k)) });
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  wrap = t => { for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(t, a, b); };
  pics = new Map();
  lut = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, lut); wrap(gl.TEXTURE_3D); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  gl.uniform1i(U.uSrc, 0); gl.uniform1i(U.uLut, 1);
  if (lutData) setLut(lutData);
}
function setLut(f) {
  lutData = f; const a = new Float32Array(33 ** 3 * 4); for (let i = 0; i < 33 ** 3; i++) { a[i * 4] = f[i * 3]; a[i * 4 + 1] = f[i * 3 + 1]; a[i * 4 + 2] = f[i * 3 + 2]; a[i * 4 + 3] = 1; }
  gl.activeTexture(gl.TEXTURE1); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 33, 33, 33, 0, gl.RGBA, gl.FLOAT, a);
}
function upload(id, src, w, h) {
  let p = pics.get(id); gl.activeTexture(gl.TEXTURE0);
  if (!p) { pics.set(id, p = { t: gl.createTexture() }); gl.bindTexture(gl.TEXTURE_2D, p.t); wrap(gl.TEXTURE_2D); } else gl.bindTexture(gl.TEXTURE_2D, p.t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src); p.w = w; p.h = h;
}
function drop(id) { const p = pics.get(id); if (p) { gl.deleteTexture(p.t); pics.delete(id); } }
function draw(s, tiles) {
  if (gl.isContextLost()) return;
  gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  const L = s.look; gl.uniform1f(U.uDpr, s.dpr); gl.uniform1f(U.uFlip, s.flip ? 1 : 0);
  gl.uniform1i(U.uBase, L.base === 'slog2' ? 1 : L.base === 'lut' && lutData ? 2 : 0); gl.uniform1i(U.uFalse, s.false ? 1 : 0);
  gl.uniform1f(U.uBlack, L.black / 200); gl.uniform1f(U.uGamma, Math.pow(2, L.gamma / 100)); gl.uniform1f(U.uCon, Math.pow(2, L.contrast / 100)); gl.uniform1f(U.uSat, 1 + L.sat / 100);
  gl.uniform1f(U.uTemp, L.temp / 100); gl.uniform1f(U.uTint, L.tint / 100); gl.uniform1f(U.uRoll, L.roll / 100);
  gl.uniform1i(U.uZeb, s.zebra ? 1 : 0); gl.uniform2f(U.uZebR, s.zebraLo, s.zebraHi);
  gl.uniform1i(U.uPeak, s.peak ? 1 : 0); gl.uniform1f(U.uPeakT, s.peakT); gl.uniform3fv(U.uPeakC, s.peakC);
  gl.activeTexture(gl.TEXTURE0);
  for (const t of tiles) {
    const p = pics.get(t.id); if (!p) continue;
    gl.bindTexture(gl.TEXTURE_2D, p.t); gl.viewport(t.x, canvas.height - t.y - t.h, t.w, t.h);
    gl.uniform2f(U.uPx, 1 / p.w, 1 / p.h); gl.uniform1f(U.uZoom, t.zoom); gl.uniform2f(U.uMid, t.mid[0], t.mid[1]); gl.uniform2fv(U.uShift, t.shift || [0, 0]); gl.uniform2fv(U.uShear, t.shear || [0, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
canvas.addEventListener('webglcontextlost', e => e.preventDefault());
canvas.addEventListener('webglcontextrestored', init);
init();
return { upload, draw, drop, setLut, gl };
};
