import React,{useRef,useMemo,useEffect,useLayoutEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {Canvas,useThree,useFrame} from '@react-three/fiber'
import {MathUtils,PCFSoftShadowMap} from 'three'
import {gsap} from 'gsap'
import {useGSAP} from '@gsap/react'
import {createWarehouse} from './warehouse'
gsap.registerPlugin(useGSAP)
function Model({playing,ready,tilt}){
 const {camera,size,invalidate}=useThree()
 const {rig,truck,lift,belt,beam,wheels}=useMemo(createWarehouse,[])
 const progress=useRef({t:0}),root=useRef(),clock=useRef()
 useLayoutEffect(()=>{
   camera.zoom=Math.min(size.width/14.35,size.height/10.05)
   camera.position.set(9.1,10.9,14.7);camera.lookAt(0,1.79,0);camera.updateProjectionMatrix()
   invalidate()
 },[size,camera])
 useEffect(()=>()=>{
   const resources=new Set();
   rig.traverse(o=>{if(o.isMesh){resources.add(o.geometry);resources.add(o.material);if(o.material.map)resources.add(o.material.map)}});
   resources.forEach(resource=>resource.dispose())
 },[rig])
 useGSAP(()=>{
   let previous=0
   const tl=gsap.timeline({repeat:-1,paused:true,defaults:{ease:'sine.inOut'},onUpdate(){
     const now=performance.now()
     if(now-previous>=32){previous=now;invalidate()}
   }})
   tl.to(progress.current,{t:1,duration:12,ease:'none'},0)
     .to(truck.position,{x:-1.72,duration:3.75},0)
     .to(lift.position,{y:1.17,duration:2.05},2.85)
     .to(truck.position,{x:-2.92,duration:3.75},6)
     .to(lift.position,{y:.435,duration:1.98},9.4)
   clock.current=tl
 },{scope:root})
 useEffect(()=>{clock.current?.paused(!playing);invalidate()},[playing])
 useEffect(()=>{let h=requestAnimationFrame(()=>{invalidate();ready(true)});return()=>cancelAnimationFrame(h)},[])
 useFrame((state,dt)=>{
   const t=progress.current.t
   rig.rotation.y=MathUtils.damp(rig.rotation.y,.075*Math.sin(t*2*Math.PI)+tilt.current.x,5,dt)
   rig.rotation.x=MathUtils.damp(rig.rotation.x,tilt.current.y,5,dt)
   for(let wheel of wheels)wheel.rotation.z=-(truck.position.x+2.92)/.397
   belt.forEach((pkg,i)=>{
     let f=(i*.5+t*2+.215)%1, scale=Math.min(1,MathUtils.smoothstep(f,0,.125),1-MathUtils.smoothstep(f,.886,1))
     pkg.position.z=-1.84+f*4.41
     pkg.scale.set(scale,scale,scale)
   })
   beam.material.opacity=.12+.24*Math.pow(Math.cos(4*Math.PI*t),8)
 })
 return <>
   <hemisphereLight args={['#fffefa','#c8deff',1.66]}/>
   <directionalLight castShadow position={[3,10,5]} intensity={1.77} color="#fff4de" shadow-mapSize-width={1024} shadow-mapSize-height={1024} shadow-camera-left={-7.7} shadow-camera-right={7.7} shadow-camera-top={7.7} shadow-camera-bottom={-7.7} shadow-bias={-.00032} shadow-normalBias={.026} />
   <directionalLight position={[-6,4,-6]} color="#e5fffe" intensity={1.55}/>
   <group ref={root}><primitive object={rig}/></group>
 </>
}
class WebGLGuard extends React.Component{
 state={error:false}
 static getDerivedStateFromError(){return {error:true}}
 componentDidCatch(){this.props.onError()}
 render(){return this.state.error?null:this.props.children}
}

// This module owns only the decorative scene. The native form stays usable even
// if WebGL is missing, the device loses its context, or the module cannot load.
export function mount(host,button){
 const art=host.parentElement
 const root=createRoot(host)
 const tilt={current:{x:0,y:0}}
 let paused=false,closed=false,failed=false
 const ready=()=>{
   if(closed||failed)return
   host.classList.add('rendered')
   button.hidden=false
 }
 const fallback=()=>{
   failed=true
   button.hidden=true
   host.classList.remove('rendered')
   queueMicrotask(()=>{if(!closed)root.render(null)})
 }
 const render=()=>{
   if(closed||failed)return
   root.render(<WebGLGuard onError={fallback}>
     <Canvas orthographic flat shadows={{type:PCFSoftShadowMap}} frameloop="demand"
       dpr={[1,1.5]} camera={{near:.1,far:90}} gl={{alpha:true,antialias:true,powerPreference:'low-power'}}
       onCreated={({gl})=>gl.domElement.addEventListener('webglcontextlost',fallback,{once:true})}>
       <Model playing={!paused&&!document.hidden} ready={ready} tilt={tilt}/>
     </Canvas>
   </WebGLGuard>)
 }
 const move=e=>{
   if(paused||e.pointerType!=='mouse')return
   const r=art.getBoundingClientRect()
   tilt.current={x:(.5-(e.clientX-r.left)/r.width)*.32,y:((e.clientY-r.top)/r.height-.5)*.078}
 }
 const reset=()=>{tilt.current={x:0,y:0}}
 const toggle=()=>{
   paused=!paused
   button.title=paused?'Tiếp tục hiệu ứng':'Tạm dừng hiệu ứng'
   button.setAttribute('aria-label',button.title)
   button.setAttribute('aria-pressed',String(paused))
   render()
 }
 button.addEventListener('click',toggle)
 art.addEventListener('pointermove',move)
 art.addEventListener('pointerleave',reset)
 document.addEventListener('visibilitychange',render)
 render()
 return ()=>{
   closed=true
   document.removeEventListener('visibilitychange',render)
   art.removeEventListener('pointermove',move)
   art.removeEventListener('pointerleave',reset)
   button.removeEventListener('click',toggle)
   button.hidden=true
   button.setAttribute('aria-pressed','false')
   button.title='Tạm dừng hiệu ứng'
   button.setAttribute('aria-label',button.title)
   host.classList.remove('rendered')
   root.unmount()
 }
}
