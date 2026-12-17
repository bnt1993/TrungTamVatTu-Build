import * as T from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
const white=0xf4fcff, ice=0xc4e2e9,grey=0x88a8bc, navy=0x173449, rail=0x25536a, green=0x008880, light=0x25cab1, amber=0xffad16, dark=0x142533, tape=0xffdfab;
const PI=Math.PI;
export function createWarehouse(){
 const rig=new T.Group(),base=new T.Group(),truck=new T.Group(),lift=new T.Group(),belt=[],wheels=[];
 rig.add(base,truck);truck.add(lift)
 const mat=new T.MeshStandardMaterial({vertexColors:true,roughness:.62,metalness:.045});
 const parts=new Map();
 function solid(g,geo,x,y,z,col,rx=0,ry=0,rz=0){
   let shape=geo.index?geo.toNonIndexed():geo;
   shape.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x,y,z)
   let c=new T.Color(col),n=shape.attributes.position.count,v=new Float32Array(n*3)
   for(let i=0;i<n;i++)c.toArray(v,3*i)
   shape.setAttribute('color',new T.BufferAttribute(v,3));
   if(!parts.has(g))parts.set(g,[])
   parts.get(g).push(shape)
 }
 function box(g,x,y,z,w,h,d,col,r=0,rz=0,ry=0){
   solid(g,r?new RoundedBoxGeometry(w,h,d,r>.15?3:1,r):new T.BoxGeometry(w,h,d),x,y,z,col,0,ry,rz)
 }
 const b=(...p)=>box(base,...p),cyl=(g,x,y,z,r,len,col,axis='y')=>solid(g,new T.CylinderGeometry(r,r,len,24),x,y,z,col,axis==='z'?PI/2:0,0,axis==='x'?PI/2:0);
 function texture(w,h,draw){
   let canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;draw(canvas.getContext('2d'));
   let tex=new T.CanvasTexture(canvas);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=4;return tex;
 }
 function label(text,bg,fg,size=101){
   return new T.MeshBasicMaterial({map:texture(512,160,ctx=>{
    ctx.fillStyle=bg;ctx.fillRect(0,0,512,160);ctx.fillStyle=fg;ctx.font='bold '+size+'px Arial';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,256,87)
   })});
 }
 function decal(g,material,x,y,z,w,h,ry=0,rx=0){
   let mesh=new T.Mesh(new T.PlaneGeometry(w,h),material);mesh.rotation.set(rx,ry,0);mesh.position.set(x,y,z);g.add(mesh);return mesh
 }
 const shade=new T.MeshBasicMaterial({map:texture(256,256,ctx=>{
   let grad=ctx.createRadialGradient(128,128,0,128,128,127);
   grad.addColorStop(0,'#113c53b0');grad.addColorStop(.5,'#15495b66');grad.addColorStop(1,'#0f516300');ctx.fillStyle=grad;ctx.fillRect(0,0,256,256)
 }),transparent:true,depthWrite:false});
 const ao=(g,x,y,z,w,d)=>decal(g,shade,x,y+.006,z,w,d,0,-PI/2)
 // A chamfered base and the painted floor.
 ao(base,.22,-.75,.22,15.8,11.3);ao(base,.1,-.68,.04,13.5,9.8)
 b(0,-.415,0,10.32,.46,7.12,rail,.21)
 b(0,-.275,0,10.42,.17,7.2,green,.075)
 b(0,-.154,0,10.53,.31,7.3,white,.145)
 b(0,-.053,0,10.4,.112,7.19,0xc0d4de,.055)
 for(let i=-4;i<=4;i+=2)b(i,.004,.01,.011,.005,6.97,0xb1cdd5)
 for(let j=-2;j<=2;j+=2)b(0,.004,j,10.13,.005,.011,0xb1cdd5)
 for(let x of [-4.2,-3.7,-3.2,3.2,3.7,4.2])b(x,-.42,3.562,.31,.075,.012,ice)
 for(let i=0;i<8;i++)b(-4.45+i*.77,.012,2.97,.46,.012,.087,white)
 for(let x of [1.58,4.44])b(x,.012,.06,.078,.012,6.36,amber)
 for(let k=0;k<3;k++){
   for(let side of [-1,1])b(.35+k*.41,.016,1.48+side*.17,.12,.016,.4,white,0,0,side*-.51)
 }
 const shipping=new T.MeshBasicMaterial({map:texture(256,156,ctx=>{
   ctx.fillStyle='#fffdf4';ctx.fillRect(0,0,256,156);ctx.fillStyle='#25384a'
   ctx.fillRect(16,15,72,23);ctx.fillRect(174,15,60,9);ctx.fillRect(174,30,42,7)
   for(let j=16;j<240;j+=7)ctx.fillRect(j,53,1+(j*19)%6,72)
   ctx.fillRect(16,132,121,7)
 })})
 function parcel(g,x,y,z,w,h,d,k=0){
   let col=[0xe4a463,0xf1b979,0xd79355,0xffca8c][k%4]
   box(g,x,y+h/2,z,w,h,d,col,.039)
   box(g,x,y+h+.002,z,w*.169,.011,d-.038,tape,.005)
   for(let s of [1,-1])box(g,x,y+h*.865,z+s*(d*.5+.002),w*.17,h*.24,.01,tape,.004)
   decal(g,shipping,x-w*.214,y+h*.4,z+d*.5+.008,w*.38,w*.217)
   if(w>1)decal(g,shipping,x+w*.5+.008,y+h*.52,z-.1,d*.37,d*.22,PI/2)
   for(let i=0;i<2;i++)box(g,x+w*.31+i*.066,y+h*.25,z+d*.5+.008,.022,.105,.01,0x88522a)
 }
 function bin(x,y,z,w,h,col){
   b(x,y+h*.5,z,w,h,1.12,col,.06);b(x,y+h-.05,z,w+.046,.11,1.18,col,.035)
   b(x,y+h*.72,z+.563,.31,.089,.014,navy,.007)
   for(let side of [-1,1])b(x+side*w*.39,y+h*.46,z+.56,.033,h*.76,.04,col)
   decal(base,shipping,x-.01,y+h*.31,z+.569,.32,.175)
 }
 // Two full bays with individual shelf contents, location codes and steel ties.
 ao(base,-1.52,.01,-1.95,9.6,3.9)
 for(let x of [-4.72,-1.78,1.16]){
   for(let z of [-3.06,-1.29]){
     b(x,2.175,z,.16,4.35,.16,rail,.034)
     b(x,.21,z,.242,.42,.24,amber,.025)
     b(x,4.31,z,.18,.09,.18,light,.018)
     for(let j=0;j<10;j++)b(x,.64+.37*j,z+.082,.049,.078,.008,navy)
   }
   for(let y of [.28,1.69,3.10,4.20])b(x,y,-2.17,.128,.13,1.79,rail,.016)
   for(let k=0;k<3;k++)solid(base,new T.BoxGeometry(.078,.085,2.08),x,.97+1.35*k,-2.17,grey,k%2?-.62:.62)
 }
 for(let i=0;i<3;i++){
   let y=.275+1.405*i
   b(-1.78,y,-2.165,5.84,.14,1.71,grey,.026)
   b(-1.78,y,-1.26,5.86,.195,.155,green,.03)
   for(let j=0;j<2;j++){
     let x=-3.25+2.94*j
     decal(base,label((j?'B':'A')+'-0'+(i+1),'#f6fffd','#153347',116),x-.965,y,-1.179,.47,.14)
     for(let s of [1,-1])b(x+s*1.32,y,-1.17,.05,.052,.012,ice)
     let p=y+.085
     if(i===1&&j===0||i===0&&j===1){
       for(let s of [-1,1])bin(x+s*.652,p,-2.077,1.22,.86,s===1?0x0a9489:0x52bcaf);
     } else if(i===2&&j===1){
       for(let m=0;m<3;m++)parcel(base,x+(m-1)*.87,p,-2.13,.835,.84+.12*(m%2),1.27,m)
     }else{
       parcel(base,x-.65,p,-2.156,1.31,1.01,1.46,i+j)
       for(let k=0;k<2;k++)parcel(base,x+.68,p+.49*k,-2.04,1.2,.47,1.22,1+k)
     }
   }
 }
 // Motorized loading door with ribbed sections and a backlit sign.
 ao(base,3,.01,-2.33,5.9,3.1)
 b(3,2.03,-2.71,3.58,4.06,1.15,green,.17)
 b(3,1.66,-2.104,2.96,3.29,.16,navy,.038)
 for(let x of [1.52,4.48]){
   b(x,1.63,-2.005,.17,3.26,.22,ice,.04)
   b(x,.38,-1.99,.205,.74,.27,amber,.03)
 }
 for(let i=0;i<6;i++)b(3,1.98+i*.204,-1.975,2.82,.193,.095,ice,.023)
 b(3,1.87,-1.969,2.8,.078,.11,rail)
 b(3,3.65,-2.08,3.27,.775,.23,green,.108)
 decal(base,label('LX02','#167d75','#f4ffff',145),3,3.65,-1.955,1.99,.622)
 for(let s of [-1,1])for(let j=0;j<3;j++)b(3+s*1.29,3.55+j*.093,-1.96,.285,.042,.03,light)
 b(3,3.235,-1.935,2.42,.062,.07,0xb5fff1,.028)
 for(let j=0;j<3;j++)b(3.03+j*.32,4.077,-2.55,.164,.061,.14,light,.019)
 // Conveyor to the scan gate.
 ao(base,3,.01,.73,3.03,7.2)
 for(let x of [2.04,3.96]){
   b(x,.61,.45,.146,.28,4.98,rail,.035)
   b(x,.738,.45,.15,.069,4.96,light,.018)
   for(let z of [-1.32,.56,2.66]){
     b(x,.27,z,.168,.53,.16,rail,.015);b(x,.067,z,.28,.125,.26,green,.024)
   }
 }
 for(let i=0;i<23;i++)cyl(base,3,.657,-1.94+.213*i,.099,1.8,i%2?white:ice,'x')
 b(3,.56,2.925,2.05,.27,.135,rail,.04)
 for(let i=0;i<6;i++)b(2.32+i*.271,.567,2.996,.131,.201,.011,amber,0,-.44)
 for(let x of [1.984,4.016]){
   b(x,1.22,.47,.224,1.96,.43,green,.063)
   b(x,1.39,.697,.076,1.45,.018,light)
   b(x,.27,.47,.32,.54,.55,navy,.052)
 }
 b(3,2.196,.47,2.248,.36,.53,green,.094)
 b(3,2.19,.748,1.03,.16,.029,navy,.013)
 b(3,2.19,.769,.88,.064,.021,0x62ffe6)
 let beam=decal(base,new T.MeshBasicMaterial({color:0x00ffcd,transparent:true,opacity:.18,depthWrite:false,side:T.DoubleSide}),3,1.39,.47,1.83,1.242)
 for(let i=0;i<2;i++){
   const item=new T.Group();rig.add(item);belt.push(item);
   parcel(item,0,0,0,1.23,.93,1.07,1+i)
   item.position.set(3,.758,0)
 }
 // A compact electric forklift. Its carriage, wheels and chassis move independently.
 const f=(...p)=>box(truck,...p)
 ao(truck,-.1,.012,0,4.04,2.2);ao(truck,.7,.012,0,3,1.8)
 f(-.18,.51,0,2.38,.52,1.49,navy,.2)
 f(-.21,.86,0,2.36,.66,1.55,amber,.19)
 f(-1.047,1.16,0,.749,.62,1.49,amber,.195)
 f(-1.29,1.32,0,.24,.15,1.22,0xffcf58,.067)
 f(.11,1.154,0,1.25,.158,1.33,rail,.07)
 f(-.275,1.313,0,.66,.196,.847,dark,.091)
 f(-.55,1.57,0,.151,.68,.828,dark,.071,.085)
 f(.503,1.505,0,.118,.79,.12,navy,.035,.34)
 cyl(truck,.4,1.83,0,.27,.069,dark)
 for(let side of [-1,1]){
   for(let x of [-.829,.676]){
     let wheel=new T.Group();truck.add(wheel);wheels.push(wheel);wheel.position.set(x,.396,side*.719)
     cyl(wheel,0,0,0,.399,.284,dark,'z')
     cyl(wheel,0,0,side*.148,.257,.04,grey,'z')
     cyl(wheel,0,0,side*.177,.151,.051,rail,'z')
     for(let k=0;k<5;k++)cyl(wheel,.107*Math.cos(k*PI*.4),.107*Math.sin(k*PI*.4),side*.206,.021,.018,white,'z')
   }
   f(-.804,1.826,side*.657,.116,1.49,.107,rail,.031,-.053)
   f(.675,1.824,side*.657,.105,1.45,.107,rail,.03,.109)
   f(1.002,1.39,side*.54,.157,2.689,.145,navy,.024)
   f(1.097,1.42,side*.54,.058,2.61,.11,grey,.014)
   f(-1.397,1.059,side*.524,.09,.116,.287,0xff543a,.04)
   box(lift,1.223,.47,side*.44,.118,1.025,.112,rail,.015)
   box(lift,2.01,.014,side*.44,1.638,.108,.159,rail,.025)
 }
 f(-.075,2.575,0,1.9,.215,1.638,amber,.105)
 f(-.075,2.458,0,1.765,.084,1.491,navy,.037)
 cyl(truck,-.679,2.719,.42,.126,.11,rail)
 cyl(truck,-.679,2.827,.42,.101,.154,0xff6500)
 f(.986,1.37,0,.108,2.3,.144,grey)
 f(1.002,2.674,0,.146,.143,1.19,navy)
 decal(truck,label('02','#173449','#ffffff',143),-.211,.923,.785,.503,.201)
 for(let z of [-.59,0,.59])box(lift,2.031,.137,z,1.454,.132,.151,0xb87949,.021)
 for(let x of [1.454,1.749,2.044,2.339,2.634])box(lift,x,.232,0,.269,.08,1.395,0xe7ab6a,.018)
 parcel(lift,2.027,.276,0,1.286,1.13,1.211,1)
 truck.position.set(-2.92,0,1.38);lift.position.y=.435
 // Corner bollards with two reflective bands.
 for(let [x,z] of [[4.64,2.98],[4.64,1.95],[-4.77,2.936],[1.403,2.931]]){
   ao(base,x,.012,z,.85,.85);b(x,.087,z,.324,.15,.324,rail,.04)
   cyl(base,x,.436,z,.109,.673,amber)
   for(let y of [.37,.58])cyl(base,x,y,z,.112,.092,navy)
   cyl(base,x,.79,z,.108,.05,0xffcb39)
 }
 for(let [g,geos] of parts){
   let mesh=new T.Mesh(mergeGeometries(geos),mat);mesh.castShadow=true;mesh.receiveShadow=true;g.add(mesh);
   for(let geo of geos)geo.dispose();
 }
 return {rig,truck,lift,belt,beam,wheels}
}
