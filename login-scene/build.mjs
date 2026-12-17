// npm ci && npm run build in this directory. Cargo embeds the checked-in module.
import {build} from 'esbuild';
import {readFileSync,existsSync} from 'node:fs';
const licenses=[];
for(const pkg of ['three','react','react-dom','react-reconciler','scheduler','@react-three/fiber','react-use-measure','suspend-react','its-fine','zustand','gsap','@gsap/react']){
  const dir='node_modules/'+pkg+'/';
  if(!existsSync(dir+'package.json'))continue;
  const meta=JSON.parse(readFileSync(dir+'package.json','utf8'));
  const license=['LICENSE','LICENSE.md','LICENSE.txt'].find(f=>existsSync(dir+f));
  licenses.push(pkg+' '+meta.version+'\n'+(license?readFileSync(dir+license,'utf8'):meta.license));
}
await build({
  entryPoints:['scene.jsx'],outfile:'../public/login-3d.js',format:'esm',
  minify:true,bundle:true,target:'es2020',legalComments:'inline',
  define:{'process.env.NODE_ENV':'"production"'},
  banner:{js:'// Generated from login-scene/scene.jsx. Run npm run build in login-scene.'},
  footer:{js:'/*!\n'+licenses.join('\n\n').replaceAll('*/','* /')+'\n*/'}
});
