const J={chars:".:-=+*ozxadbhk8&$#%BMW@",glyph:6.4,spacing:5.6,density:1,speed:1,movement:1,reach:30,hover:1,depth:1,tilt:1,ink:null,fill:null},ie=`#version 300 es
precision highp float;
in vec2 aPos;        // place on the shape, CSS px from the top-left corner
in vec4 aData;       // rim (0 or 1), random a, random b, depth inside the edge (px)
uniform vec2 uSize;
uniform float uRadius;
uniform float uPad;
uniform vec2 uCanvas;
uniform float uDpr;
uniform vec2 uTilt;
uniform float uTime;
uniform float uMove;   // swell amount (0 when still)
uniform float uDepth;
uniform vec3 uLevel;   // front x (px, below 0 = none), wave height (px), front speed (0 to 1)
uniform vec3 uRipple[4];
uniform float uReach;
uniform vec4 uLight;   // x, y, strength, radius
uniform vec4 uQuiet;   // label box x, y, w, h (w 0 = none)
uniform vec4 uBlock;   // a raised block on the surface: x, y, w, h (w 0 = none)
uniform float uBlockR; // its corner radius
uniform float uBase;   // how domed the whole shape is: 1 for a button, 0 for a flat track
uniform int uFilled;
uniform float uGlyphPx;
uniform float uCount;
out float vIdx;
out float vAlpha;
out float vFill;

// Distance to the component's own outline (negative inside).
float edge(vec2 q){
  vec2 d = abs(q - uSize * 0.5) - uSize * 0.5 + uRadius;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - uRadius;
}
// Distance to the raised block's outline (negative inside).
float blockEdge(vec2 q){
  vec2 hs = uBlock.zw * 0.5;
  vec2 d = abs(q - uBlock.xy - hs) - hs + uBlockR;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - uBlockR;
}
float frontAt(vec2 q){
  return uLevel.x + sin(q.y * 0.19 + uTime * 5.0) * uLevel.y + sin(q.y * 0.07 - uTime * 3.1) * 0.6 * uLevel.y;
}
float ringAt(vec2 q){
  float ring = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uRipple[i].z;
    if (age < 0.0) continue;
    float away = length(q - uRipple[i].xy) - age * uReach;
    ring += exp(-away * away / 140.0) * pow(1.0 - age, 1.5);
  }
  return ring;
}
float lensAt(vec2 q){
  vec2 d = q - uLight.xy;
  return exp(-dot(d, d) / (2.0 * uLight.w * uLight.w)) * uLight.z;
}
// The real surface: a rounded dome over the shape, with every effect as a true bump on it.
float height(vec2 q){
  float H = uSize.y;
  float t = clamp(-edge(q) / (H * 0.5), 0.0, 1.0);
  float z = H * 0.34 * uDepth * uBase * sqrt(max(1.0 - (1.0 - t) * (1.0 - t), 0.0));
  if (uBlock.z > 0.0) {
    float bt = clamp(-blockEdge(q) / (uBlock.w * 0.5), 0.0, 1.0);
    z += uBlock.w * 0.36 * uDepth * sqrt(max(1.0 - (1.0 - bt) * (1.0 - bt), 0.0));
  }
  // A slow swell that travels across, instead of each character twitching on its own.
  z += uMove * (sin(q.x * 0.045 + uTime * 1.1) * cos(q.y * 0.11 - uTime * 0.7) + 0.5 * sin(q.x * 0.021 - uTime * 0.6)) * H * 0.03 * smoothstep(0.0, 0.5, t);
  if (uLevel.x >= 0.0) { float df = q.x - frontAt(q); z += exp(-df * df / 110.0) * H * 0.22 * uLevel.z * uDepth; }
  z += ringAt(q) * H * 0.2 * uDepth;
  z += lensAt(q) * H * 0.2;
  return z;
}
void main(){
  vec2 p = aPos;
  float rim = aData.x, rb = aData.z;
  float H = uSize.y;
  float z = height(p);
  float fill = uLevel.x >= 0.0 ? smoothstep(2.0, -2.0, p.x - frontAt(p)) : 0.0;
  float ring = ringAt(p), lit = lensAt(p);

  // Light the surface like a real object: slope gives the normal, the normal gives light and shadow,
  // and light and shadow choose the character. That is how ASCII shading works.
  float e = 1.5;
  vec2 slope = vec2(height(p + vec2(e, 0.0)) - height(p - vec2(e, 0.0)), height(p + vec2(0.0, e)) - height(p - vec2(0.0, e))) / (2.0 * e);
  slope = clamp(slope, -2.5, 2.5);
  vec3 n = normalize(vec3(-slope, 1.0));
  vec3 sun = normalize(vec3(-0.42 + uTilt.y * 1.6, -0.58 - uTilt.x * 1.6, 0.68));          // from the top left, leaning with the tilt
  vec3 lamp = normalize(vec3(uLight.xy - p, H * 1.1));                                      // the cursor is a small lamp
  vec3 L = normalize(mix(sun, lamp, 0.65 * clamp(uLight.z, 0.0, 1.0)));
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 26.0);
  float bright = clamp(diff * 0.9 + spec * 0.7, 0.0, 1.0);

  // The outline never moves. Only the raised inside shifts a touch towards the tilt, which reads as depth.
  vec2 par = vec2(sin(uTilt.y), -sin(uTilt.x)) * z * 0.55 * (1.0 - rim);
  float f = 1.0 + z / (H * 7.0);
  vec2 s = p + par + uPad;
  gl_Position = vec4(s / uCanvas * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;

  float zn = clamp(z / (H * 0.5), 0.0, 1.0);
  // Around the label the surface softens: lighter, thinner characters, so the words read cleanly.
  float calm = 1.0;
  if (uQuiet.z > 0.0) {
    vec2 c = uQuiet.xy + uQuiet.zw * 0.5;
    vec2 q = (p - c) / (uQuiet.zw * 0.5 + 6.0);
    calm = smoothstep(0.75, 1.35, length(q));
  }
  // Shadow = dense characters, light = thin ones. A pinch of grain keeps it from looking printed.
  float dens = mix(0.98, 0.26, bright) + (rb - 0.5) * 0.08;
  if (uFilled == 1 && rim < 0.5) dens *= mix(1.0, 0.5, fill);       // behind the progress wave, lighter characters
  if (uFilled == 0 && rim < 0.5) dens = mix(dens, dens * 0.8 + 0.2, fill);
  if (rim < 0.5) dens *= mix(0.3, 1.0, calm);
  // A raised block (a marker): solid inside it, a quiet track around it.
  float inside = uBlock.z > 0.0 ? smoothstep(1.2, -1.2, blockEdge(p)) : 0.0;
  if (uBlock.z > 0.0) dens *= mix(0.42, 1.0, inside);
  vIdx = clamp(dens, 0.0, 1.0) * (uCount - 1.0);
  gl_PointSize = uGlyphPx * (0.92 + 0.22 * zn + 0.2 * ring + 0.15 * lit) * mix(0.82, 1.0, calm) * f * uDpr;

  float a;
  if (uFilled == 1) a = mix(1.0, 0.72, bright) * mix(0.2, 1.0, max(calm, rim)) * mix(1.0, 0.7, fill);
  else a = rim > 0.5 ? mix(0.95, 0.5, bright) : max(fill * (0.45 + 0.55 * zn), max(lit, ring) * 0.7) * mix(0.25, 1.0, calm);
  if (uBlock.z > 0.0) {
    if (uFilled == 1) a *= mix(0.3, 1.0, inside);
    else if (rim < 0.5) a = max(a, inside * mix(1.0, 0.7, bright));
  }
  vAlpha = a;
  vFill = fill;
}`,oe=`#version 300 es
precision highp float;
in float vIdx;
in float vAlpha;
in float vFill;
uniform sampler2D uGlyphs;
uniform vec2 uGrid;
uniform float uCount;
uniform vec4 uInk;
uniform vec4 uFillInk;
out vec4 o;
float glyph(float i){
  vec2 cell = vec2(mod(i, uGrid.x), floor(i / uGrid.x));
  return texture(uGlyphs, (cell + clamp(gl_PointCoord, 0.02, 0.98)) / uGrid).r;
}
void main(){
  // One character melts into the next as the light changes, so nothing ever pops.
  float i0 = floor(vIdx), i1 = min(i0 + 1.0, uCount - 1.0);
  float g = mix(glyph(i0), glyph(i1), smoothstep(0.2, 0.8, vIdx - i0));
  vec3 ink = mix(uInk.rgb, uFillInk.rgb, vFill * uFillInk.a);
  float a = g * vAlpha * uInk.a;
  if (a < 0.003) discard;
  o = vec4(ink * a, a);
}`;let S=null;function Z(){if(S!==null)return S||null;S=!1;try{const n=document.createElement("canvas"),a=n.getContext("webgl2",{premultipliedAlpha:!0,antialias:!1,depth:!1,stencil:!1,powerPreference:"low-power"});if(!a)return null;const i=a.createProgram();for(const[c,o]of[[a.VERTEX_SHADER,ie],[a.FRAGMENT_SHADER,oe]]){const m=a.createShader(c);if(a.shaderSource(m,o),a.compileShader(m),!a.getShaderParameter(m,a.COMPILE_STATUS))throw new Error(a.getShaderInfoLog(m));a.attachShader(i,m)}if(a.linkProgram(i),!a.getProgramParameter(i,a.LINK_STATUS))throw new Error(a.getProgramInfoLog(i));const f=Object.fromEntries(["uSize","uRadius","uPad","uCanvas","uDpr","uTilt","uTime","uMove","uDepth","uLevel","uRipple","uReach","uLight","uQuiet","uBlock","uBlockR","uBase","uFilled","uGlyphPx","uCount","uGlyphs","uGrid","uInk","uFillInk"].map(c=>[c,a.getUniformLocation(i,c)]));a.enable(a.BLEND),a.blendFunc(a.ONE,a.ONE_MINUS_SRC_ALPHA),S={canvas:n,gl:a,p:i,u:f,sheets:new Map,lost:!1,aPos:a.getAttribLocation(i,"aPos"),aData:a.getAttribLocation(i,"aData")},n.addEventListener("webglcontextlost",c=>{c.preventDefault(),S.lost=!0}),n.addEventListener("webglcontextrestored",()=>{S=null})}catch(n){console.warn("ascii surface:",n),S=!1}return S||null}function ne(n,a){if(n.sheets.has(a))return n.sheets.get(a);const{gl:i}=n,f=[...a],c=8,o=Math.max(1,Math.ceil(f.length/c)),m=64,e=document.createElement("canvas");e.width=c*m,e.height=o*m;const x=e.getContext("2d");x.fillStyle="#fff",x.textAlign="center",x.textBaseline="middle",x.font=`700 ${m*.74}px ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace`,f.forEach((b,E)=>x.fillText(b,E%c*m+m/2,Math.floor(E/c)*m+m*.54));const R=i.createTexture();i.activeTexture(i.TEXTURE0),i.bindTexture(i.TEXTURE_2D,R),i.texImage2D(i.TEXTURE_2D,0,i.RGBA,i.RGBA,i.UNSIGNED_BYTE,e),i.generateMipmap(i.TEXTURE_2D),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MIN_FILTER,i.LINEAR_MIPMAP_LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MAG_FILTER,i.LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_S,i.CLAMP_TO_EDGE),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_T,i.CLAMP_TO_EDGE);const k={tex:R,grid:[c,o],count:f.length};return n.sheets.size>12&&n.sheets.clear(),n.sheets.set(a,k),k}const U=typeof document<"u"?document.createElement("canvas").getContext("2d",{willReadFrequently:!0}):null,G=new Map;function ee(n){if(G.has(n))return G.get(n);U.clearRect(0,0,1,1),U.fillStyle="#0000",U.fillStyle=n,U.fillRect(0,0,1,1);const[a,i,f,c]=U.getImageData(0,0,1,1).data,o=c?[a/255,i/255,f/255,c/255]:[0,0,0,0];return G.size>100&&G.clear(),G.set(n,o),o}function le(n,a,i,f,c){const o=Math.min(i,a/2,n/2),m=(l,t)=>{const r=Math.abs(l-n/2)-n/2+o,s=Math.abs(t-a/2)-a/2+o;return Math.hypot(Math.max(r,0),Math.max(s,0))+Math.min(Math.max(r,s),0)-o};let e=7;const x=()=>(e=e*16807%2147483647)/2147483647,R=[],k=[],b=(l,t,r)=>{R.push(l,t),k.push(r,x(),x(),Math.max(0,-m(l,t)))},E=f*1.2,g=Math.max(1,Math.floor(n/f)),L=Math.max(1,Math.floor(a/E)),B=(n-(g-1)*f)/2,_=(a-(L-1)*E)/2;for(let l=0;l<L;l++)for(let t=0;t<g;t++){const r=B+t*f,s=_+l*E,p=x();m(r,s)<-f*.8&&p<c&&b(r,s,0)}const v=f*.5,d=Math.max(0,o-v),H=Math.max(0,n-2*o),O=Math.max(0,a-2*o),I=Math.PI/2*d,F=[H,I,O,I,H,I,O,I],q=F.reduce((l,t)=>l+t,0),T=Math.max(12,Math.round(q/(f*.85))),h=(l,t,r,s)=>[l+Math.cos(r+s/Math.max(d,.001))*d,t+Math.sin(r+s/Math.max(d,.001))*d];for(let l=0;l<T;l++){let t=l/T*q,r=0;for(;r<7&&t>F[r];)t-=F[r],r++;let s,p;r===0?[s,p]=[o+t,v]:r===1?[s,p]=h(n-o,o,-Math.PI/2,t):r===2?[s,p]=[n-v,o+t]:r===3?[s,p]=h(n-o,a-o,0,t):r===4?[s,p]=[n-o-t,a-v]:r===5?[s,p]=h(o,a-o,Math.PI/2,t):r===6?[s,p]=[v,a-o-t]:[s,p]=h(o,o,Math.PI,t),b(s,p,1)}return{pos:new Float32Array(R),data:new Float32Array(k),count:R.length/2}}function re(n,a,i={}){const f=Z();if(!f)return null;const c=22,o=document.createElement("canvas");o.className="ui-liquid",o.setAttribute("aria-hidden","true"),Object.assign(o.style,{position:"absolute",left:-c+"px",top:-c+"px",zIndex:"-1",pointerEvents:"none"}),n.prepend(o);const m=o.getContext("2d"),{gl:e}=f,x=e.createVertexArray(),R=e.createBuffer(),k=e.createBuffer();let b=null,E="",g=0,L=!1,B=!0,_=0;const v={x:0,y:0},d={x:-999,y:-999,s:0},H=()=>({...J,...i});function O(T,h,l,t){const r=[T,h,l,t.spacing,t.density].join("|");r!==E&&(E=r,b=le(T,h,l,Math.max(2.5,t.spacing),Math.min(1,Math.max(.1,t.density))),e.bindVertexArray(x),e.bindBuffer(e.ARRAY_BUFFER,R),e.bufferData(e.ARRAY_BUFFER,b.pos,e.STATIC_DRAW),e.enableVertexAttribArray(f.aPos),e.vertexAttribPointer(f.aPos,2,e.FLOAT,!1,0,0),e.bindBuffer(e.ARRAY_BUFFER,k),e.bufferData(e.ARRAY_BUFFER,b.data,e.STATIC_DRAW),e.enableVertexAttribArray(f.aData),e.vertexAttribPointer(f.aData,4,e.FLOAT,!1,0,0),e.bindVertexArray(null))}let I=performance.now();function F(T=performance.now()){g=0;const h=Z();if(!h||h.lost||!n.offsetWidth)return;const l=H(),t=a(),r=Math.min(.05,(T-I)/1e3);I=T,t.still||(_+=r*l.speed);const s=n.offsetWidth,p=n.offsetHeight,Y=parseFloat(getComputedStyle(n).borderTopLeftRadius)||0;O(s,p,Y,l);const X=ne(h,l.chars||J.chars),W=Math.min(2,devicePixelRatio||1),Q=s+c*2,j=p+c*2,w=Math.round(Q*W),A=Math.round(j*W);(o.width!==w||o.height!==A)&&(o.width=w,o.height=A,o.style.width=Q+"px",o.style.height=j+"px"),(h.canvas.width<w||h.canvas.height<A)&&(h.canvas.width=Math.max(h.canvas.width,w),h.canvas.height=Math.max(h.canvas.height,A));const C=1-Math.exp(-r*5.5*Math.max(.3,l.speed)),te=t.light?(t.light[1]/p-.5)*-.34:Math.sin(_*.53)*.06,ae=t.light?(t.light[0]/s-.5)*.4:Math.sin(_*.38)*.09;v.x+=((t.still?0:te*l.tilt)-v.x)*C,v.y+=((t.still?0:ae*l.tilt)-v.y)*C;const $=t.light&&!t.still&&l.hover>0;$&&(d.s<.01&&(d.x=t.light[0],d.y=t.light[1]),d.x+=(t.light[0]-d.x)*Math.min(1,C*1.6),d.y+=(t.light[1]-d.y)*Math.min(1,C*1.6)),d.s+=(($?l.hover:0)-d.s)*C;const K=getComputedStyle(o),N=ee(l.ink||K.color);let M=ee(l.fill||K.outlineColor);(!t.filled||l.fill)&&(M=[M[0],M[1],M[2],M[3]>0?1:0]),e.viewport(0,h.canvas.height-A,w,A),e.enable(e.SCISSOR_TEST),e.scissor(0,h.canvas.height-A,w,A),e.clearColor(0,0,0,0),e.clear(e.COLOR_BUFFER_BIT);const u=h.u;e.useProgram(h.p),e.uniform2f(u.uSize,s,p),e.uniform1f(u.uRadius,Math.min(Y,p/2,s/2)),e.uniform1f(u.uPad,c),e.uniform2f(u.uCanvas,Q,j),e.uniform1f(u.uDpr,W),e.uniform2f(u.uTilt,v.x,v.y),e.uniform1f(u.uTime,_),e.uniform1f(u.uMove,t.still?0:l.movement),e.uniform1f(u.uDepth,l.depth),e.uniform3f(u.uLevel,t.level==null?-1:t.level,t.levelWave??0,t.frontSpeed??0);const V=new Float32Array(12);for(let z=0;z<4;z++){const D=(t.ripples||[])[z];V[z*3]=D?D.x:0,V[z*3+1]=D?D.y:0,V[z*3+2]=D?D.age:-1}e.uniform3fv(u.uRipple,V),e.uniform1f(u.uReach,t.reach??Math.max(120,s)),e.uniform4f(u.uLight,d.x,d.y,d.s,Math.max(6,l.reach));const P=t.quiet;e.uniform4f(u.uQuiet,P?P.x:0,P?P.y:0,P?P.w:0,P?P.h:0);const y=t.block;e.uniform4f(u.uBlock,y?y.x:0,y?y.y:0,y?y.w:0,y?y.h:0),e.uniform1f(u.uBlockR,y?Math.min(y.r??0,y.w/2,y.h/2):0),e.uniform1f(u.uBase,t.flat?0:1),e.uniform1i(u.uFilled,t.filled?1:0),e.uniform1f(u.uGlyphPx,l.glyph),e.uniform1f(u.uCount,X.count),e.activeTexture(e.TEXTURE0),e.bindTexture(e.TEXTURE_2D,X.tex),e.uniform1i(u.uGlyphs,0),e.uniform2f(u.uGrid,X.grid[0],X.grid[1]),e.uniform4f(u.uInk,N[0],N[1],N[2],N[3]),e.uniform4f(u.uFillInk,M[0],M[1],M[2],M[3]),e.bindVertexArray(x),e.drawArrays(e.POINTS,0,b.count),e.bindVertexArray(null),m.clearRect(0,0,w,A),m.drawImage(h.canvas,0,0,w,A,0,0,w,A),L&&B&&!t.still&&(g=requestAnimationFrame(F))}const q=new IntersectionObserver(([T])=>{B=T.isIntersecting,B&&L&&!g&&(g=requestAnimationFrame(F))});return q.observe(n),{start(){L=!0,g||(I=performance.now(),g=requestAnimationFrame(F))},redraw(){g||(g=requestAnimationFrame(F))},remove(){L=!1,cancelAnimationFrame(g),q.disconnect(),o.remove(),e.deleteVertexArray(x),e.deleteBuffer(R),e.deleteBuffer(k)}}}export{J as ASCII_DEFAULTS,re as asciiSurface};
