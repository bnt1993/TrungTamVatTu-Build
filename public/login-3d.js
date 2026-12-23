// Warehouse scene for the sign-in page. Plain WebGL2, no libraries.
const steps = ['đang lấy hàng', 'đang chuyển xuống', 'đã lên băng tải'];
const phone = matchMedia('(max-width: 850px)');

// Draws into host. Returns null when the poster should stay instead.
export function mount(host, button) {
  const canvas = document.createElement('canvas'), tag = document.createElement('div');
  const code = document.createElement('b'), step = document.createElement('span');
  const label = document.createElement('div');
  tag.className = 'scene-tag'; label.append(code, ' ', step); tag.append(label);
  host.append(canvas, tag);
  const events = new AbortController(), on = { signal: events.signal };
  let done = false;
  const remove = () => {
    if (done) return;
    done = true; events.abort(); scene?.stop();
    canvas.remove(); tag.remove();
    host.classList.remove('rendered'); button.hidden = true;
  };
  const options = {
    onSlow: remove,
    onTag(t) {
      tag.style.transform = 'translate(' + t.x.toFixed(1) + 'px,' + t.y.toFixed(1) + 'px)';
      tag.classList.toggle('on', t.on);
      if (code.textContent !== t.n) code.textContent = t.n;
      if (step.textContent !== steps[t.st]) step.textContent = steps[t.st];
    },
  };
  // On a wide window the camera leaves room for the form on the right.
  const frame = () => Object.assign(options, phone.matches ? { shift: 0, zoom: .92, lift: .02 } : { shift: .3, zoom: 1, lift: 0 });
  frame();
  let scene;
  try { scene = warehouse(canvas, options); } catch { scene = null; }
  if (!scene) { remove(); return null; }
  phone.addEventListener('change', frame, on);
  canvas.addEventListener('webglcontextlost', remove, on);
  window.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch') scene.point(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1);
  }, on);
  button.hidden = false;
  const pause = value => {
    scene.paused = value;
    button.setAttribute('aria-pressed', String(value));
    button.textContent = value ? 'Chạy hiệu ứng' : 'Tạm dừng';
  };
  pause(false);
  button.addEventListener('click', () => pause(!scene.paused), on);
  scene.start();
  host.classList.add('rendered');
  return { launch: value => scene.launch(value), remove };
}

function warehouse(cv, o) {
const gl = cv.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });
if (!gl) return null;
const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error('shader'); return x; };
const prog = (v, f) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, v)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f)); ['aS', 'aN', 'iP', 'iH', 'iC', 'iR'].forEach((n, i) => gl.bindAttribLocation(p, i, n)); gl.linkProgram(p); const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i).name; u[a] = gl.getUniformLocation(p, a); } return { p, u }; };
const H = '#version 300 es\nprecision highp float;\n';
const VERT = H + `in vec3 aS,aN,iP,iH;in vec4 iC;in vec2 iR;uniform mat4 uV,uL;uniform float uM;out vec3 vW,vN,vL,vH,vO;out vec4 vC;out vec4 vS;
void main(){float r=min(iR.y,min(iH.x,min(iH.y,iH.z)));vec3 p=aS*(iH-r)+aN*r;float c=cos(iR.x),s=sin(iR.x);mat2 m=mat2(c,-s,s,c);vL=p;vO=aN;vH=iH;vec3 q=p,n=aN;q.xz=m*q.xz;n.xz=m*n.xz;vW=q+iP;vN=n;vC=iC;vS=uL*vec4(vW+n*.02,1.);vec3 w=vW;w.y*=uM;gl_Position=uV*vec4(w,1.);}`;
const LIB = `uniform sampler2D uT;uniform vec3 uE,uK,uP;uniform vec2 uR;uniform float uI,uG;out vec4 F;
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
vec3 bg(){vec2 u=gl_FragCoord.xy/uR;float d=length((u-vec2(uG,.62))*vec2(uR.x/uR.y,1.)*vec2(.75,1.));return mix(vec3(.020,.135,.108),vec3(.0022,.017,.0145),smoothstep(.0,1.05,d));}
float hash(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
float shade(vec4 s){vec3 p=s.xyz/s.w*.5+.5;if(p.x<0.||p.x>1.||p.y<0.||p.y>1.||p.z>1.)return 1.;float a=hash(gl_FragCoord.xy)*6.2832,k=0.;for(int i=0;i<14;i++){float r=sqrt((float(i)+.5)/14.)*.0026,t=a+float(i)*2.39996;k+=step(p.z-.0016,texture(uT,p.xy+vec2(cos(t),sin(t))*r).r);}return k/14.;}
vec3 tone(vec3 x){x*=.74;return pow(clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.),vec3(1./2.2));}`;
const FRAG = H + `in vec3 vW,vN,vL,vH,vO;in vec4 vC,vS;` + LIB + `
void main(){vec3 n=normalize(vN),v=normalize(uE-vW),b=lin(vC.rgb);float m=vC.a;float ro=.62,sp=.035;
if(m>.5&&m<1.5){vec3 h=vL/vH;float g=fract(sin(dot(floor(vL.xy*90.),vec2(12.9,78.2)))*43758.5);b*=.95+.07*g;
if(abs(vL.x)<.05&&(vO.y>.6||(abs(vO.z)>.6&&h.y>.62))){b=mix(b,lin(vec3(.93,.82,.62)),.75);ro=.3;sp=.05;}
if(vO.z>.7&&h.x>.12&&h.x<.76&&h.y>-.66&&h.y<-.02){b=vec3(.82);float x=(h.x-.18)/.5;if(h.y<-.3&&h.y>-.58&&x>0.&&x<1.&&step(.45,fract(x*9.+sin(floor(x*9.)*3.)*.3))>.5)b=vec3(.03);if(h.y>-.2&&h.y<-.12&&x>0.&&x<.7)b=vec3(.05);}}
if(m>1.5&&m<2.5){ro=.28;sp=.35;}
if(m>3.5){float k=step(.5,fract((vL.x+vL.y+vL.z)*3.2));b=mix(vec3(.02),b,k);}
float nl=max(dot(n,uK),0.),s=nl>0.?shade(vS):0.;
float io=1.;if(vW.z<.52&&vW.z>-.55&&abs(vW.x)<3.85)io=mix(.16,1.,smoothstep(-.5,.5,vW.z));
float ao=io*mix(.6,1.,smoothstep(0.,.4,vW.y));
vec3 am=mix(vec3(.03,.075,.065),vec3(.25,.36,.36),n.y*.5+.5)*ao;
vec3 h=normalize(uK+v);float a=ro*ro,d=max(dot(n,h),0.),q=d*d*(a*a-1.)+1.;float D=a*a/(3.1416*q*q);
vec3 key=vec3(3.5,3.05,2.5);
vec3 c=b*am+b*key*nl*s*.62+key*D*sp*nl*s*.5;
vec3 lp=uP-vW;float ld=dot(lp,lp);c+=(b+.02)*vec3(1.,.42,.10)*3.4*max(dot(n,normalize(lp)),0.)/(1.+ld*2.2)*ao;
float fr=pow(1.-max(dot(n,v),0.),4.);c+=vec3(.12,.42,.34)*fr*.35*ao;
if(m>2.5&&m<3.5)c=b*3.4;
float ds=length(vW.xz-vec2(0.,.6));c=mix(c,bg(),smoothstep(5.2,9.,ds)*.96);
c=mix(c,bg(),smoothstep(-1.6,-4.2,vW.z)*.72);
F=vec4(tone(c),1.);}`;
const FV = H + `in vec3 aS;uniform mat4 uV,uL;out vec3 vW;out vec4 vS;void main(){vW=vec3(aS.x*16.,0.,aS.z*16.);vS=uL*vec4(vW,1.);gl_Position=uV*vec4(vW,1.);}`;
const FF = H + `in vec3 vW;in vec4 vS;` + LIB + `
float ln(float x,float w){float f=fwidth(x)*1.2;return 1.-smoothstep(w,w+f,abs(x));}
void main(){vec3 b=vec3(.019,.075,.064);vec2 g=abs(fract(vW.xz/1.5)-.5)*1.5;float f=fwidth(vW.x)+fwidth(vW.z);b*=1.-.22*(1.-smoothstep(0.,.012+f,min(.75-g.x,.75-g.y)));
float y=max(ln(vW.z-3.55,.035),ln(vW.z-5.05,.035))*step(abs(vW.x),7.);y=max(y,ln(vW.z-.92,.03)*step(abs(vW.x),4.2));b=mix(b,vec3(.72,.36,.05),y*.85);
float s=shade(vS);float r=exp(-max(0.,abs(vW.z)-.5)*3.)*step(abs(vW.x),3.9);
vec3 c=b*(vec3(.36,.5,.46)*(1.-.55*r)+vec3(3.0,2.72,2.28)*uK.y*s*.62);
vec3 lp=uP-vW;c+=b*vec3(1.,.48,.12)*5./(1.+dot(lp,lp)*1.6);
float ds=length(vW.xz-vec2(0.,.6));float e=smoothstep(4.2,9.5,ds);vec3 v=normalize(uE-vW);float fr=pow(1.-max(v.y,0.),3.);
c=mix(c,bg(),e);F=vec4(tone(c),mix(mix(.86,.62,fr),1.,smoothstep(3.,7.,ds)));}`;
const BV = H + `in vec3 aS;void main(){gl_Position=vec4(aS.x,aS.z,.9999,1.);}`, BF = H + LIB + `void main(){F=vec4(tone(bg()+(hash(gl_FragCoord.xy)-.5)*.0016),1.);}`;
const SF = H + 'void main(){}';
const P = prog(VERT, FRAG), S = prog(VERT, SF), G = prog(FV, FF), B = prog(BV, BF);
// rounded box: corner sign plus normal, so every size keeps an even bevel
const vs = [], ix = [], gr = [-1, -.5, 0, 0, .5, 1], sg = [-1, -1, -1, 1, 1, 1];
for (let ax = 0; ax < 3; ax++) for (const d of [-1, 1]) { const st = vs.length / 6; for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { const n = [0, 0, 0], s = [0, 0, 0], u = (ax + 1) % 3, w = (ax + 2) % 3; n[ax] = d; s[ax] = d; n[u] = gr[i]; s[u] = sg[i]; n[w] = gr[j]; s[w] = sg[j]; const l = Math.hypot(...n); vs.push(...s, n[0] / l, n[1] / l, n[2] / l); }
for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) { const a = st + i * 6 + j, b = a + 6; d > 0 ? ix.push(a, b, b + 1, a, b + 1, a + 1) : ix.push(a, b + 1, b, a, a + 1, b + 1); } }
const MAX = 900, ST = 12, data = new Float32Array(MAX * ST);
const vb = gl.createBuffer(), ib = gl.createBuffer(), nb = gl.createBuffer(), va = gl.createVertexArray();
gl.bindVertexArray(va); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vs), gl.STATIC_DRAW);
[[0, 3, 0], [1, 3, 12]].forEach(([l, n, f]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 24, f); });
gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
[[2, 3, 0], [3, 3, 12], [4, 4, 24], [5, 2, 40]].forEach(([l, n, f]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 48, f); gl.vertexAttribDivisor(l, 1); });
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW);
const qa = gl.createVertexArray(); gl.bindVertexArray(qa); const qb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, qb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 0, -1, 1, 0, -1, -1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
const SZ = 2048, tx = gl.createTexture(), fb = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, tx); gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, SZ, SZ, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(([a, b]) => gl.texParameteri(gl.TEXTURE_2D, a, b));
gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tx, 0); gl.drawBuffers([gl.NONE]);
// matrices, column major
const mul = (a, b) => { const r = new Float32Array(16); for (let c = 0; c < 4; c++) for (let l = 0; l < 4; l++) for (let k = 0; k < 4; k++) r[c * 4 + l] += a[k * 4 + l] * b[c * 4 + k]; return r; };
const nrm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); }, crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const look = (e, t) => { const z = nrm(e.map((x, i) => x - t[i])), x = nrm(crs([0, 1, 0], z)), y = crs(z, x); return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, e), -dot(y, e), -dot(z, e), 1]); };
const K = nrm([.62, 1.05, .82]), Lm = mul(new Float32Array([1 / 7.2, 0, 0, 0, 0, 1 / 6, 0, 0, 0, 0, -2 / 26, 0, 0, 0, -1, 1]), look(K.map((x) => x * 13), [0, 1.4, 1]));
// scene
let seed = 11; const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647, hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const C = { up: hex('#e4efeb'), beam: hex('#12806a'), deck: hex('#c9d8d2'), dark: hex('#17352d'), steel: hex('#b9c8c3'), org: hex('#f0700a'), glow: hex('#ffb45c'), green: hex('#46e0b0'), lamp: hex('#fff1d8'), tote: hex('#2fae90'), tote2: hex('#dfe9e5'), k: ['#c99a63', '#b98650', '#d6ab78', '#c08f5a'].map(hex) };
const fixed = [], LV = [.3, 1.36, 2.42, 3.48], BX = [-3, -1.5, 0, 1.5, 3];
const HERO = [{ b: 1, l: 2, n: 'A02-03' }, { b: 3, l: 1, n: 'A04-02' }, { b: 0, l: 1, n: 'A01-02' }, { b: 2, l: 2, n: 'A03-03' }];
const put = (d, x, y, z, a, b, c, col, m = 0, rot = 0, r = .02, k = 0) => fixed.push({ d, x, y, z, a, b, c, col, m, rot, r, k });
const rack = (z, dl, hero) => {
for (let i = 0; i < 6; i++) for (const s of [-1, 1]) put(dl + i * .05, -3.75 + i * 1.5, 2.2, z + s * .48, .045, 2.2, .045, C.up, 0, 0, .012, 1);
for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) put(dl + .3 + i * .05, -3.75 + i * 1.5, .75 + j * 1.06, z, .018, .018, .46, C.steel, 0, 0, .01, 1);
LV.forEach((y, l) => { for (const s of [-1, 1]) put(dl + .35 + l * .12, 0, y - .06, z + s * .48, 3.72, .055, .028, C.beam, 0, 0, .012, 2); for (const x of BX) put(dl + .45 + l * .12, x, y - .015, z, .69, .015, .46, C.deck, 0, 0, .008, 2);
BX.forEach((x, b) => { if (hero && HERO.some((h) => h.b === b && h.l === l)) { const w = .19; put(dl + .9 + R() * .8, x - .5, y + w, z + .1, .17, w, .3, R() > .5 ? C.tote : C.tote2, 0, 0, .03, 3); return; }
let p = x - .64; const e = x + .64; while (p < e - .3) { const w = Math.min(.18 + R() * .2, (e - p) / 2 - .01), h = .16 + R() * .24, dp = .26 + R() * .14; if (w < .13) break; if (R() > .1) { const t = R(), crate = t > .8; put(dl + .9 + R() * .9, p + w, y + h, z + .42 - dp, w, h, dp, crate ? (t > .9 ? C.tote : C.tote2) : C.k[(R() * 4) | 0], crate ? 0 : 1, (R() - .5) * .06, crate ? .035 : .015, 3); if (!crate && h < .26 && R() > .45) { const a = w * .75, q = .11 + R() * .07; put(dl + 1.2 + R() * .8, p + w, y + h * 2 + q, z + .42 - dp, a, q, dp * .8, C.k[(R() * 4) | 0], 1, (R() - .5) * .2, .015, 3); } } p += w * 2 + .05; } }); });
};
rack(0, 0, true); rack(-3.4, .3, false);
// crane rails, conveyor, scanner arch, pallets, lamps
put(.5, 0, .025, 1.55, 4.9, .025, .05, C.steel, 2, 0, .01); put(.6, 0, 4.86, 1.55, 4.9, .05, .06, C.up, 0, 0, .02);
const CY = .74, CZ = 2.72;
for (const s of [-1, 1]) put(.8, 3.7, CY - .06, CZ + s * .44, 4.1, .085, .035, C.up, 0, 0, .015);
for (let i = 0; i < 38; i++) put(.9 + i * .015, -.28 + i * .215, CY - .055, CZ, .05, .05, .41, C.steel, 2, 0, .05);
for (let i = 0; i < 6; i++) for (const s of [-1, 1]) put(.8, -.2 + i * 1.55, .32, CZ + s * .42, .035, .32, .035, C.up, 0, 0, .01);
for (const s of [-1, 1]) put(1.1, 3.1, .86, CZ + s * .62, .09, .86, .06, C.dark, 0, 0, .025); put(1.2, 3.1, 1.76, CZ, .1, .08, .68, C.dark, 0, 0, .025);
[[-3.3, 2.85, .1], [-2.2, 3.0, -.14]].forEach(([x, z, r], i) => { for (const k of [-.36, 0, .36]) put(1 + i * .1, x, .06, z + k, .52, .06, .06, hex('#a87a48'), 0, r * 0, .01); put(1.05 + i * .1, x, .14, z, .54, .025, .46, hex('#bd8c55'), 0, 0, .01); const n = i ? 2 : 3; for (let l = 0; l < n; l++) for (const a of [-1, 1]) for (const b of [-1, 1]) { if (l === n - 1 && a + b > (i ? 1 : -1)) continue; put(1.3 + l * .2 + R() * .3, x + a * .25, .165 + .21 + l * .42, z + b * .22, .235, .205, .205, C.k[(R() * 4) | 0], 1, 0, .015, 3); } });
for (const x of [-2.6, .4, 3.4]) { put(.2, x, 5.75, 1.3, .85, .03, .07, C.lamp, 3, 0, .02); put(.2, x, 5.8, 1.3, .88, .035, .1, C.dark, 0, 0, .02); }
const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); }, back = (x) => { x = Math.min(1, Math.max(0, x)); return 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2); };
const seg = (t, a, b) => ease((t - a) / (b - a)), mix = (a, b, k) => a + (b - a) * k;
let n = 0; const add = (x, y, z, a, b, c, col, m = 0, rot = 0, r = .02) => { if (n < MAX) data.set([x, y, z, a, b, c, col[0], col[1], col[2], m, rot, r], n++ * ST); };
const T = 13, DX = .75, T0 = 2.7; let lamp = [0, 3, 1.5], tag = null, cyc = -1;
const build = (t) => { n = 0;
for (const f of fixed) { const p = Math.min(1, Math.max(0, (t - f.d) / .75)); if (p <= 0) continue; if (p >= 1) { add(f.x, f.y, f.z, f.a, f.b, f.c, f.col, f.m, f.rot, f.r); continue; } const e = back(p), q = ease(p);
if (f.k === 1) add(f.x, f.y * q, f.z, f.a, f.b * q, f.c, f.col, f.m, f.rot, f.r); else if (f.k === 2) add(f.x, f.y, f.z, f.a * q, f.b, f.c, f.col, f.m, f.rot, f.r); else if (f.k === 3) add(f.x, f.y + (1 - q) * .55, f.z, f.a * e, f.b * e, f.c * e, f.col, f.m, f.rot, f.r); else add(f.x, f.y, f.z, f.a * q, f.b * q, f.c * q, f.col, f.m, f.rot, f.r); }
const a = Math.max(0, t - T0), ci = Math.floor(a / T), u = a - ci * T, h = HERO[ci % 4], pv = HERO[(ci + 3) % 4]; const hx = BX[h.b] + .14, hy = LV[h.l];
let cx = u < 7 ? mix(DX, hx, seg(u, .2, 2.4)) : hx, y = u < 7 ? mix(CY, hy, seg(u, .4, 2.6)) : hy, fz = 0; if (u >= 4.6) { cx = mix(hx, DX, seg(u, 4.6, 6.7)); y = mix(hy, CY, seg(u, 4.8, 7)); }
if (u < 4.6) fz = -1.42 * (seg(u, 2.7, 3.5) - seg(u, 3.8, 4.6)); else fz = 1.17 * (seg(u, 7.1, 7.9) - seg(u, 8.2, 9));
const lift = u < 4.6 ? .04 * seg(u, 3.5, 3.8) : .04 * (1 - seg(u, 7.9, 8.2)), up = Math.min(1, Math.max(0, (t - .7) / 1)), q = ease(up);
if (up > 0) { const z = 1.55; add(cx, .17, z, .95 * q, .11, .2, C.org, 0, 0, .05); for (const s of [-1, 1]) { add(cx + s * .72, .1, z, .1, .1, .06, C.dark, 0, 0, .1); add(cx + s * .74, 2.45 * q, z, .06, 2.3 * q, .1, C.up, 0, 0, .025); } add(cx, 4.74 * q, z, .82, .07, .13, C.org, 0, 0, .03); add(cx - .98, .62 * q, z, .15, .36 * q, .17, C.dark, 0, 0, .03); add(cx - .98, .82 * q, z + .175, .09, .06, .01, C.green, 3, 0, .01);
const yy = y * q; add(cx, yy - .16, z, .7, .035, .3, C.dark, 0, 0, .02); for (const s of [-1, 1]) add(cx + s * .64, yy + .06, z, .035, .24, .22, C.org, 0, 0, .02); add(cx, yy + .3, z - .2, .66, .02, .02, C.green, 3, 0, .02);
const ext = Math.abs(fz); for (const s of [-1, 1]) add(cx + s * .2, yy - .085 + lift, z + fz * .5, .045, .02, .26 + ext * .5, C.steel, 2, 0, .01); lamp = [cx, yy + .5, z + fz * .4 + .1]; add(cx, 4.9 * q, z, .07, .06, .07, C.glow, 3, 0, .05); }
// other targets rest on the shelf; the active one travels
HERO.forEach((g, i) => { const act = i === ci % 4; if (act && u > 3.5) return; const since = i === (ci + 3) % 4 && ci > 0 ? u - 1 : 9, s = act ? 1 : 1, e = Math.min(back(Math.min(1, Math.max(0, since / .8))), back(Math.min(1, Math.max(0, (t - 1.9 - i * .15) / .7)))); if (e <= .01) return; add(BX[g.b] + .14, LV[g.l] + .27 * e, .13, .33 * e * s, .27 * e, .3 * e, C.org, 1, 0, .018); });
let bp = [hx, hy + .27, .13]; if (u > 3.5) { const by = y + lift + .27; if (u < 8) bp = [cx, by, 1.55 + fz]; else { const w = Math.max(0, u - 8.4), d = w < 1 ? w * w * .55 : .55 + (w - 1) * 1.1; bp = [DX + d, CY + .27 + .0, CZ]; } add(bp[0], bp[1], bp[2], .33, .27, .3, C.org, 1, 0, .018); }
const scan = Math.max(0, 1 - Math.abs(bp[0] - 3.1) * 1.7) * (u > 8 ? 1 : 0); for (const s of [-1, 1]) if (t > 1.6) add(3.1, .95, CZ + s * .555, .03, .62, .012, scan > .05 ? C.glow : C.green, 3, 0, .01);
// two shuttle robots with pallets
for (let i = 0; i < 2; i++) { if (t < 2) break; const w = ((t - 2) * .62 + i * 7.4) % 15 - 7.5, x = i ? -w : w, z = i ? 4.72 : 3.95; add(x, .14, z, .46, .085, .3, C.up, 0, 0, .06); add(x, .24, z, .4, .02, .26, C.dark, 0, 0, .02); add(x + (i ? -.45 : .45), .15, z, .02, .025, .2, C.green, 3, 0, .015); for (const s of [-1, 1]) add(x + s * .26, .07, z, .07, .07, .27, C.dark, 0, 0, .07); add(x - .08, .26 + .19, z, .24, .19, .21, C.k[i + 1], 1, 0, .015); if (!i) add(x - .08, .64 + .13, z, .17, .13, .16, C.tote, 0, .2, .03); }
tag = { p: [bp[0], bp[1] + .27, bp[2]], n: h.n, on: t > T0 + .2 && u > .5 && bp[0] < 4.6, st: u < 3.6 ? 0 : u < 8.2 ? 1 : 2 };
if (ci !== cyc) cyc = ci; };
const mouse = [0, 0, 0, 0]; let go = 0, goT = 0, raf = 0, last = 0, clock = 0, dead = false;
const frame = () => {
const dp = Math.min(o.dpr || 1.75, window.devicePixelRatio || 1), W = Math.max(2, Math.round(cv.clientWidth * dp)), Hh = Math.max(2, Math.round(cv.clientHeight * dp)); if (cv.width !== W || cv.height !== Hh) { cv.width = W; cv.height = Hh; }
const t = clock; build(t); mouse[2] += (mouse[0] - mouse[2]) * .05; mouse[3] += (mouse[1] - mouse[3]) * .05; go += (goT - go) * .035;
const as = W / Hh, intro = 1 - ease(t / 3.2), wide = o.shift || 0, usable = as * (1 - Math.abs(wide)); let rad = (usable < 1.2 ? 15.2 / Math.max(.8, usable) : 12.9) * (o.zoom || 1); rad = rad * (1 + intro * .5) * (1 - go * .55);
const an = .52 + Math.sin(t * .13) * .1 + mouse[2] * .16 - intro * .7 - go * .42, el = .34 + mouse[3] * .06 + intro * .25 - go * .16, tg = [mix(.45, .2, go), mix(2.15, 2.0, go), .9];
const E = [tg[0] + Math.sin(an) * Math.cos(el) * rad, tg[1] + Math.sin(el) * rad, tg[2] + Math.cos(an) * Math.cos(el) * rad], f = 1 / Math.tan(.29), nr = .3, fr = 60, V = look(E, tg);
const pr = new Float32Array([f / as, 0, 0, 0, 0, f, 0, 0, wide, o.lift || 0, (fr + nr) / (nr - fr), -1, 0, 0, 2 * fr * nr / (nr - fr), 0]), M = mul(pr, V);
gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * ST);
const set = (q) => { gl.useProgram(q.p); const u = q.u; if (u.uV) gl.uniformMatrix4fv(u.uV, false, M); if (u.uL) gl.uniformMatrix4fv(u.uL, false, Lm); if (u.uM) gl.uniform1f(u.uM, 1); if (u.uE) gl.uniform3fv(u.uE, E); if (u.uK) gl.uniform3fv(u.uK, K); if (u.uP) gl.uniform3fv(u.uP, lamp); if (u.uR) gl.uniform2f(u.uR, W, Hh); if (u.uG) gl.uniform1f(u.uG, .5 - wide * .5); if (u.uT) gl.uniform1i(u.uT, 0); }, boxes = () => { gl.bindVertexArray(va); gl.drawElementsInstanced(gl.TRIANGLES, ix.length, gl.UNSIGNED_SHORT, 0, n); };
gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true);
gl.bindTexture(gl.TEXTURE_2D, null); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, SZ, SZ); gl.clear(gl.DEPTH_BUFFER_BIT); set(S); gl.uniformMatrix4fv(S.u.uV, false, Lm); gl.cullFace(gl.BACK); boxes();
gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, tx); gl.viewport(0, 0, W, Hh); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
gl.disable(gl.CULL_FACE); gl.depthMask(false); set(B); gl.bindVertexArray(qa); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.depthMask(true); gl.enable(gl.CULL_FACE);
set(P); gl.uniform1f(P.u.uM, -1); gl.cullFace(gl.FRONT); boxes();
gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); set(G); gl.bindVertexArray(qa); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.BLEND); gl.enable(gl.CULL_FACE);
set(P); boxes();
if (o.onTag && tag) { const p = tag.p, c = [0, 1, 3].map((i) => M[i] * p[0] + M[4 + i] * p[1] + M[8 + i] * p[2] + M[12 + i]); o.onTag({ x: (c[0] / c[2] * .5 + .5) * cv.clientWidth, y: (.5 - c[1] / c[2] * .5) * cv.clientHeight, n: tag.n, on: tag.on && go < .3, st: tag.st }); } };
let slow = 0, seen = 0;
const loop = (now) => { if (dead) return; raf = requestAnimationFrame(loop); const raw = now - last; const d = Math.min(.05, raw / 1000 || 0); last = now;
if (api.paused && Math.abs(goT - go) <= .01) return;
// Judge only steady frames: a hidden tab or a busy start must not count.
if (++seen > 12 && raw < 1000) { slow = slow * .9 + raw * .1; if (slow > 48 && seen > 40) { slow = seen = 0; if ((o.dpr || 1.75) > .8) o.dpr = Math.max(.7, Math.min(o.dpr || 1.75, window.devicePixelRatio || 1) * .65); else return o.onSlow(); } }
if (!api.paused) clock += d; frame(); };
const api = { paused: false, seek(t) { clock = t; go = goT; frame(); }, launch(v) { goT = v ? 1 : 0; }, point(x, y) { mouse[0] = x; mouse[1] = y; }, start() { raf = requestAnimationFrame(loop); }, stop() { dead = true; cancelAnimationFrame(raf); const l = gl.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); }, redraw: frame, replay() { clock = 0; } };
return api; }
