'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),XLSX=require('xlsx'),bcrypt=require('bcryptjs'),Database=require('better-sqlite3');
const rustBin=process.env.RUST_SERVER_BIN||path.resolve(__dirname,'../target/release/lx02-server'+(process.platform==='win32'?'.exe':''));
if(!fs.existsSync(rustBin))throw new Error('Chạy npm test để biên dịch máy chủ Rust trước.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lx02-test-'));
process.env.DB_FILE=path.join(dir,'legacy.db');
// Cấu trúc DB tương thích với v1: kiểm tra migration không làm mất stock.
const legacy=new Database(process.env.DB_FILE);
legacy.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT NOT NULL,hash TEXT NOT NULL,role TEXT NOT NULL,scope TEXT NOT NULL DEFAULT '',active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE sessions(token TEXT PRIMARY KEY,uid TEXT NOT NULL,exp INTEGER NOT NULL);
CREATE TABLE stock(material TEXT,plant TEXT,sloc TEXT,cat TEXT,batch TEXT,sp TEXT,spno TEXT,descr TEXT,stype TEXT,bin TEXT,qty REAL,uom TEXT,gr TEXT);
CREATE TABLE imports(id INTEGER PRIMARY KEY AUTOINCREMENT,file TEXT,rows INTEGER,uid TEXT,at TEXT);
INSERT INTO stock VALUES('OLD','P1','S1','','','','','Kept before import','001','0101-OLD',1,'EA','2020-01-01');`);
legacy.prepare('INSERT INTO users(id,name,hash,role) VALUES(?,?,?,?)').run('admin','Admin test',bcrypt.hashSync('AdminTest!1',4),'admin');
legacy.prepare('INSERT INTO sessions(token,uid,exp) VALUES(?,?,?)').run('a'.repeat(64),'admin',Date.now()+3600000);
legacy.close();
let db;
const passwd='TempPass!123',changed='Changed!1234';
const hdr=['Material','Plant','Storage Location','Material Description','Storage Type','Storage Bin','Available stock','Base Unit of Measure','GR Date'];
const mk=(rows,headers=hdr)=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([headers,...rows]),'LX02');return XLSX.write(wb,{type:'buffer',bookType:'xlsx'});};
const row=(id,bin,qty,unit='EA',gr='2021-01-01',desc='Test material')=>[id,'P1','S1',desc,'001',bin,qty,unit,gr];
test('Luồng HTTP thật: database cũ, tài khoản, nhập/xuất, phân quyền, nhật ký',async t=>{
  let base,child;
  t.after(async()=>{
    if(child&&!child.killed){child.kill();await new Promise(r=>{if(child.exitCode!==null||child.signalCode!==null)r();else child.once('exit',r);});}
    if(db)db.close();fs.rmSync(dir,{recursive:true,force:true});
  });
  {
    const net=require('node:net'),probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
    base='http://127.0.0.1:'+port;
    const {spawn,execFileSync}=require('node:child_process');
    const keyFile=path.join(dir,'vapid.key');
    execFileSync(path.resolve(rustBin),['--generate-web-push-key',keyFile]);
    child=spawn(path.resolve(rustBin),[],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',COOKIE_SECURE:'1',APP_ORIGIN:'https://warehouse.example',WEB_PUSH_KEY_FILE:keyFile,LX02_IMPORT_SCAN_MS:'200'},stdio:['ignore','pipe','pipe']});
    let errors='';child.stderr.on('data',b=>errors+=String(b));child.stdout.on('data',()=>{});
    let spawnErr;child.on('error',e=>spawnErr=e);
    let ready=false;for(let i=0;i<150;i++){if(spawnErr||child.exitCode!==null)break;try{const r=await fetch(base+'/health');if(r.ok&&((await r.json()).edition==='rust')){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100));}
    assert.ok(ready,'Rust server failed to start: '+(spawnErr||errors));db=new Database(process.env.DB_FILE);
  }
  function client(){
    let cookie='';
    return {async request(url,{method='GET',body,bytes,extra={},headers={}}={}){
      const h={...(method!=='GET'?{'X-LX02-Request':'1'}:{}),...headers,...(cookie?{cookie}:{})};let payload;
      if(bytes){const f=new FormData();for(const [index,file] of (Array.isArray(bytes)?bytes:[bytes]).entries())f.append('file',new Blob([file]),'LX02-'+(index+1)+'.xlsx');for(const [k,v] of Object.entries(extra))f.append(k,String(v));payload=f;}
      else if(body!==undefined){h['Content-Type']='application/json';payload=JSON.stringify(body);}
      const r=await fetch(base+url,{method,headers:h,body:payload});
      const c=r.headers.get('set-cookie');if(c)cookie=c.split(';')[0];
      let data;
      if(r.headers.get('content-type')?.includes('json'))data=await r.json();
      else data=Buffer.from(await r.arrayBuffer());
      return {status:r.status,data,headers:r.headers};
    }};
  }
  const admin=client(),keeper=client(),scoped=client(),viewer=client(),visitor=client();
  const raw=(c,u,b)=>c.request(u,{method:'POST',body:b});
  // Like the page, resend a single request once the balance has been shown.
  const post=async(c,u,b)=>{
    const r=await raw(c,u,b);
    return u==='/api/requests'&&b?.action==='create'&&r.status===409&&r.data.available!==undefined
      ?raw(c,u,{...b,accept_over:true,balance:r.data.available}):r;
  };
  const login=(c,id,password)=>post(c,'/api/login',{id,password});
  const upload=(c,u,b,extra)=>c.request(u,{method:'POST',bytes:b,extra});
  const status=(r,n)=>{assert.equal(r.status,n,JSON.stringify(r.data));return r.data;};
  const confirm=(c,bytes,p)=>upload(c,'/api/import',bytes,{digest:p.digest,revision:p.revision,scopeToken:p.scopeToken});
  await t.test('V3.7.7 · Nén tài nguyên, xác thực cache và kiểm tra phiên trước multipart',async()=>{
    const asset=await visitor.request('/app.js',{headers:{'Accept-Encoding':'gzip'}});
    assert.equal(asset.headers.get('content-encoding'),'gzip');
    assert.equal(asset.headers.get('cache-control'),'no-cache');
    const plain=await visitor.request('/app.js',{headers:{'Accept-Encoding':'gzip;q=0'}});
    assert.equal(plain.headers.get('content-encoding'),null);
    assert.deepEqual(plain.data,asset.data);
    assert.equal((await visitor.request('/app.js',{headers:{'If-None-Match':asset.headers.get('etag')}})).status,304);
    const auth=await visitor.request('/api/import',{method:'POST',headers:{'Content-Type':'multipart/form-data'}});
    status(auth,401);
    assert.equal(auth.headers.get('cache-control'),'no-store');
  });
  await t.test('Nhà phát hành và biểu tượng trên web',async()=>{
    const home=await visitor.request('/');
    assert.match(status(home,200).toString(),/<meta name="author" content="BNT Works">/);
    const manifest=await visitor.request('/manifest.webmanifest');
    assert.match(manifest.headers.get('content-type'),/application\/manifest\+json/);
    const {icons}=status(manifest,200);
    for(const entry of icons){
      const icon=await visitor.request(entry.src);
      assert.equal(icon.headers.get('content-type'),'image/png');
      const bytes=status(icon,200);
      const size=Number(entry.sizes.split('x')[0]);
      assert.equal(bytes.readUInt32BE(16),size);
      assert.equal(bytes.readUInt32BE(20),size);
    }
    const ico=await visitor.request('/favicon.ico');
    assert.equal(ico.headers.get('content-type'),'image/vnd.microsoft.icon');
    assert.equal(status(ico,200).readUInt16LE(2),1);
  });
  await t.test('Migration giữ nguyên dữ liệu và chặn khách',async()=>{
    status(await visitor.request('/api/stock'),401);
    status(await login(admin,'admin','AdminTest!1'),200);
    const q=status(await admin.request('/api/stock'),200);assert.equal(q.rows[0].material,'OLD');
    assert.equal(q.sum.n,1);
    status(await post(admin,'/api/users',{id:'bad',role:'viewer',scope:'01*,%',password:passwd}),400);
    for(const [id,role,scope] of [['keeper','keeper',''],['scoped','keeper','0101'],['viewer','viewer','0201']]){
      status(await post(admin,'/api/users',{id,name:id,role,scope,password:passwd}),200);
    }
  });
  await t.test('Bắt đổi MK, phân quyền server, bảo vệ yêu cầu cross-site',async()=>{
    for(const [c,id] of [[keeper,'keeper'],[scoped,'scoped'],[viewer,'viewer']]){
      status(await login(c,id,passwd),200);assert.equal(status(await c.request('/api/me'),200).must,1);
      assert.equal(status(await c.request('/api/stock'),403).must,1);
      status(await post(c,'/api/password',{old:passwd,new:changed}),200);
    }
    status(await admin.request('/api/imports'),200);
    status(await viewer.request('/api/users'),403);
    status(await viewer.request('/api/audit'),403);
    status(await viewer.request('/api/imports'),403);
    status(await visitor.request('/api/login',{method:'POST',body:{id:'admin',password:'AdminTest!1'},headers:{Origin:'https://other.example'}}),403);
  });
  await t.test('Quên mật khẩu · gộp yêu cầu, phân quyền, xử lý một lần',async()=>{
    const id='forgot-test',account=client();
    status(await post(admin,'/api/users',{id,role:'viewer',password:passwd}),200);
    const request=uid=>post(visitor,'/api/password-request',{id:uid});
    const pending=async()=>status(await admin.request('/api/users/password-requests'),200);
    assert.deepEqual(status(await request('invalid-user'),200),status(await request(id),200));
    status(await request(id.toUpperCase()),200);
    const list=await pending();assert.equal(list.length,1);assert.equal(list[0].uid,id);
    status(await visitor.request('/api/users/password-requests'),401);
    status(await keeper.request('/api/users/password-requests'),403);
    status(await login(account,id,passwd),200);
    const reject='/api/users/password-requests/reject',reset='/api/users/'+id+'/reset';
    status(await post(admin,reject,{requestId:list[0].id}),200);
    assert.equal((await pending()).length,0);
    status(await request(id),200);
    const requestId=(await pending())[0].id;
    status(await post(admin,reset,{requestId,verified:false}),400);
    const action=()=>post(admin,reset,{requestId,verified:true});
    const results=await Promise.all([action(),action()]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.equal(results.find(r=>r.status===200).data.activation,undefined);
    status(await account.request('/api/me'),401);
    status(await login(account,id,results.find(r=>r.status===200).data.issued[0].password),200);
    assert.equal((await pending()).length,0);
    status(await post(admin,reject,{requestId}),409);
  });
  await t.test('Mật khẩu tạm mặc định và quy tắc mật khẩu mới',async()=>{
    const account=client();
    const id='password-policy';
    const created=status(await post(admin,'/api/users',{id,role:'viewer',scope:'0201'}),200);
    assert.equal(created.activation,undefined);
    assert.equal(created.issued[0].password,'00000000');
    const deadline=()=>db.prepare('SELECT temp_until FROM users WHERE id=?').get(id).temp_until;
    assert.equal(deadline(),null);
    const secret=created.issued[0].password;
    status(await login(account,id,secret),200);
    assert.equal(status(await account.request('/api/me'),200).must,1);
    status(await account.request('/api/stock'),403);
    for(const weak of ['lowercase1!','MissingNumber!','MissingSpecial1','A1!abcd','A1!'+'Ă'.repeat(35)]){
      status(await post(account,'/api/password',{old:secret,new:weak}),400);
    }
    status(await post(account,'/api/password',{old:secret,new:'ĐổiMậtKhẩu1!'}),200);
    assert.equal(status(await account.request('/api/me'),200).must,0);
    const reset=status(await post(admin,'/api/users/'+id+'/reset',{}),200);
    status(await account.request('/api/me'),401);
    {
      assert.equal(reset.activation,undefined);
      assert.equal(reset.issued[0].password,secret);
      assert.equal(deadline(),null);
      // Legacy default with a stale deadline must still require a password change.
      db.prepare('UPDATE users SET temp_until=1 WHERE id=?').run(id);

    }
    status(await login(account,id,reset.issued[0].password),200);
    assert.equal(deadline(),null);
    status(await account.request('/api/stock'),403);
    status(await post(admin,'/api/users/'+id+'/reset',{password:passwd}),200);
    assert.ok(deadline()>Date.now());
    db.prepare('UPDATE users SET temp_until=1 WHERE id=?').run(id);
    status(await login(account,id,passwd),401);
    status(await login(account,id,'00000000'),401);
    status(await post(admin,'/api/users/'+id+'/reset',{}),200);
    assert.equal(deadline(),null);
    status(await login(account,id,'00000000'),200);
    assert.equal(status(await account.request('/api/me'),200).must,1);
  });
  await t.test('Cookie phiên được băm, làm mới khi đổi mật khẩu và thu hồi khi đăng xuất',async()=>{
    const cookie=r=>r.headers.get('set-cookie').split(';')[0];
    const credential=c=>c.slice('sid='.length);
    const requestWithCookie=(c,path='/api/me',options={})=>visitor.request(path,{
      ...options,headers:{Cookie:c,...options.headers}
    });
    status(await requestWithCookie('sid='+'a'.repeat(64)),401);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE length(token)=64').get().n,0);
    const first=client(),second=client();
    const normal = await login(first,'viewer',changed);
    assert.doesNotMatch(normal.headers.get('set-cookie'), /Max-Age=/);
    const before=cookie(normal);
    const another=cookie(await login(second,'viewer',changed));
    const digest=require('node:crypto').createHash('sha256').update(credential(before)).digest('hex');
    assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token=?').get('sha256:'+digest));
    assert.equal(db.prepare('SELECT 1 FROM sessions WHERE token=?').get(credential(before)),undefined);
    status(await requestWithCookie(before,'/api/logout',{method:'POST',headers:{'X-LX02-Request':''}}),403);
    status(await requestWithCookie(before,'/api/logout',{method:'POST',headers:{Origin:'http://sibling.example'}}),403);
    status(await requestWithCookie(before,'/api/logout',{method:'POST',headers:{'Sec-Fetch-Site':'same-site'}}),403);
    status(await requestWithCookie(before),200);
    const response=await post(first,'/api/password',{old:changed,new:'Changed!5678'});
    status(response,200);
    const after=cookie(response);
    assert.notEqual(after,before);
    status(await requestWithCookie(before),401);
    status(await requestWithCookie(another),401);
    status(await requestWithCookie(after),200);
    status(await post(first,'/api/password',{old:'Changed!5678',new:changed}),200);
    const remembered=await post(first,'/api/login',{id:'viewer',password:changed,remember:true});
    assert.match(remembered.headers.get('set-cookie'), /HttpOnly.*Max-Age=604800/);
    const current=cookie(remembered);
    status(await requestWithCookie(current),200);
    const digestRemembered=require('node:crypto').createHash('sha256').update(credential(current)).digest('hex');
    const expiry=db.prepare('SELECT exp FROM sessions WHERE token=?').get('sha256:'+digestRemembered).exp;
    assert.ok(expiry-Date.now() > 6 * 24 * 3600000);
    status(await post(first,'/api/logout',{}),200);
    status(await requestWithCookie(current),401);
    status(await login(viewer,'viewer',changed),200);
  });
  await t.test('Web Push chỉ cho thủ kho đăng ký và tắt thiết bị Chrome hợp lệ',async()=>{
    const {createECDH,randomBytes}=require('node:crypto');
    const device=createECDH('prime256v1');device.generateKeys();
    const config=status(await keeper.request('/api/push/config'),200);
    assert.equal(Buffer.from(config.publicKey,'base64url').length,65);
    status(await viewer.request('/api/push/config'),403);
    const endpoint='https://fcm.googleapis.com/fcm/send/test:device';
    const keys={p256dh:device.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')};
    const upsert=(client,action,data={})=>post(client,'/api/push/device',{action,endpoint,keys,...data});
    status(await upsert(viewer,'enable'),403);
    status(await upsert(keeper,'enable',{endpoint:'https://other.example/fcm/send/token'}),400);
    status(await upsert(keeper,'enable',{keys:{}}),400);
    assert.equal(status(await upsert(keeper,'enable'),200).active,true);
    assert.equal(status(await upsert(scoped,'status'),200).active,false);
    assert.equal(status(await upsert(keeper,'status'),200).active,true);
    assert.equal(status(await upsert(keeper,'disable'),200).active,false);
    const worker=await visitor.request('/push-sw.js');
    status(worker,200);
    assert.match(worker.headers.get('content-type'),/javascript/);
    assert.match(worker.data.toString(),/showNotification/);
  });
  const initial=mk([row('000123','0101-A',12.5),row('200','0201-B',3,'KG','2026-11-01'),row('300','0201-C',0,'EA','','=2+2')]);
  await t.test('Preview không ghi, sai file không ghi, chỉ thủ kho được nhập, commit hợp lệ',async()=>{
    status(await upload(admin,'/api/import/preview',initial),200);
    status(await upload(viewer,'/api/import/preview',initial),403);
    const invalid=mk([row('ERR','0101-A','oops')]);
    const bad=status(await upload(keeper,'/api/import/preview',invalid),400);assert.equal(bad.errorCount,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM stock').get().n,1);
    const pv=status(await upload(keeper,'/api/import/preview',initial),200);assert.equal(pv.rows,3);assert.equal(pv.sample[0].material,'000123');assert.equal(pv.current,1);assert.equal(pv.added,3);assert.equal(pv.zeroed,1);assert.equal(pv.warnings.length,1);
    status(await confirm(keeper,invalid,pv),409);assert.equal(db.prepare('SELECT COUNT(*) n FROM stock').get().n,1);
    const result=status(await confirm(keeper,initial,pv),200);assert.equal(result.added,3);assert.equal(result.zeroed,1);assert.equal(result.rows,3);
    status(await confirm(keeper,initial,pv),409);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM stock').get().n,4);
  });
  await t.test('Tra cứu nhiều mã, phân trang, tuổi tồn, tổng theo ĐVT và phạm vi',async()=>{
    const s=status(await keeper.request('/api/stock?sap=000123%2C200&exact=1&size=25&page=99'),200);
    assert.equal(s.sum.n,2);assert.equal(s.sum.m,2);assert.equal(s.page,1);assert.equal(s.size,25);assert.equal(s.units.length,2);
    const v=status(await viewer.request('/api/stock?sort=constructor'),200);assert.equal(v.sum.n,2);assert.equal(v.bands.unknown,0);
    assert.ok(v.rows.every(r=>r.bin.startsWith('0201')));
    assert.equal(status(await viewer.request('/api/stock?bin=0101'),200).sum.n,0);
    assert.equal(status(await keeper.request('/api/stock?old=365'),200).sum.n,1);
    assert.equal(status(await keeper.request('/api/stock?qty=zero'),200).sum.n,2);
    const csv=status(await viewer.request('/api/stock.csv'),200).toString();
    assert.ok(!csv.includes('000123'));assert.ok(csv.includes('"\'=2+2"'));
    const ex=status(await keeper.request('/api/stock.xlsx?sap=000123&exact=1'),200);
    const wb=XLSX.read(ex,{type:'buffer'});const ws=wb.Sheets[wb.SheetNames[0]];assert.equal(ws.A2.v,'000123');assert.equal(ws.A2.t,'s');const qty=ws.E2;assert.equal(qty.v,12.5);assert.equal(qty.t,'n');assert.equal(ws.J1.v,'BM No');assert.equal(ws.N1,undefined);assert.ok(!csv.includes('Ngày nhập (GR)'));
  });
  await t.test('Nguồn History và Materials used: preview, gộp, phân quyền, mã máy và xuất lịch sử',async()=>{
    const hh=['Plant','Storage Location','Material Document','Material Doc.Item','Posting Date','Movement Type','Material','Qty in unit of entry','Unit of Entry','Cost Center','Purchase order'];
    const history=mk([
      ['P1','S1','510','1','2026-11-04','201','000123',-5,'EA','C1',''],
      ['P1','S1','511','1','2026-11-02','101','000123',8,'EA','','PO1'],
      ['P1','S1','512','1','2026-11-02','202','000123',1,'EA','C1',''],
      ['P2','S2','513','1','2026-11-03','201','000123',-11,'EA','C2',''],
      ['P1','S1','514','1','2026-11-02','201','200',-3,'KG','C1',''],
      ['P1','S1','515','1','2026-11-02','101','',1,'EA','','']
    ],hh);
    const mh=['EQUIPMENT','MAIN_NO_DESC','MATERIAL','COST_CENTER','REPAIR_ID','CLOSED_ON','QUANTITY','REPAIR_TEXT'];
    const repairBook=XLSX.utils.book_new(),repairWs=XLSX.utils.aoa_to_sheet([...Array.from({length:18},(_,i)=>i===0?['Materials used in repairs']:[]),mh,
      ['00010001','Test machine','000123','C1','R001','2026-11-04',5,'Test repair'],
      ['00010002','Machine B','000123','C1','R002','2026-11-05',1,'Test repair'],
      ['00010003','Machine C','200','C1','R003','2026-11-05',3,'Test repair']]);
    XLSX.utils.book_append_sheet(repairBook,repairWs,'Report');
    const repairs=XLSX.write(repairBook,{type:'buffer',bookType:'xlsx'});
    const route='/api/usage/import/';
    const doImport=async(c,kind,bytes)=>{
      const p=status(await upload(c,route+kind+'/preview',bytes),200);
      const d=status(await upload(c,route+kind,bytes,{digest:p.digest,revision:p.revision}),200);return {p,d};
    };
    status(await upload(scoped,route+'history/preview',history),403);
    status(await upload(viewer,route+'history/preview',history),403);
    status(await visitor.request('/api/usage/material?material=000123'),401);
    status(await upload(admin,route+'machines/preview',history),400);
    const first=status(await upload(admin,route+'history/preview',history),200);
    assert.equal(first.rows,5);assert.equal(first.sample[0].material,'000123');assert.equal(first.added,5);assert.equal(first.warnings.length,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_history').get().n,0);
    status(await upload(admin,route+'history',repairs,{digest:first.digest,revision:first.revision}),409);
    status(await upload(admin,route+'history',history,{digest:first.digest,revision:first.revision}),200);
    status(await upload(admin,route+'history',history,{digest:first.digest,revision:first.revision}),409);
    assert.equal((await doImport(admin,'history',history)).d.unchanged,5);
    const r=await doImport(keeper,'machines',repairs);
    assert.equal(r.p.header,19);assert.equal(r.d.added,3);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM stock').get().n,4);
    const full=status(await admin.request('/api/usage/material?material=000123'),200);
    assert.deepEqual(full.counts,{in:1,out:2,other:1});assert.equal(full.machineCount,2);
    assert.equal(full.groups.find(x=>x.kind==='out').qty,16);
    assert.equal(full.repairs[1].equipment,'00010001');
    assert.equal(full.material,'000123');assert.ok(full.name);
    assert.equal(full.name,db.prepare("SELECT descr FROM stock WHERE material='000123'").get().descr);
    const range=status(await admin.request('/api/usage/material?material=000123&from=2026-11-03&movement=201'),200);
    {assert.ok(full.forecast.units.length);assert.deepEqual(range.forecast,full.forecast);}
    assert.equal(range.historyPage.total,2);assert.equal(range.counts.in,0);assert.equal(range.machineCount,2);
    status(await admin.request('/api/usage/material?material=000123&from=2026-02-30'),400);
    const restricted=status(await scoped.request('/api/usage/material?material=000123'),200);
    assert.deepEqual(restricted.counts,{in:1,out:1,other:1});assert.equal(restricted.machineCount,2);
    status(await viewer.request('/api/usage/material?material=000123'),403);
    const dates=material=>'/api/usage/latest-dates?material='+material;
    {
      assert.deepEqual(status(await admin.request(dates('000123')),200),{last_in:'2026-11-02',last_out:'2026-11-04'});
      assert.deepEqual(status(await scoped.request(dates('000123')),200),{last_in:'2026-11-02',last_out:'2026-11-04'});
      assert.deepEqual(status(await viewer.request(dates('200')),200),{last_in:null,last_out:'2026-11-02'});
      status(await viewer.request(dates('000123')),403);
    }
    const found=status(await keeper.request('/api/stock?equipment=00010001'),200);
    assert.equal(found.sum.n,1);assert.deepEqual(found.rows[0].machines,['00010001','00010002']);
    assert.equal(status(await viewer.request('/api/stock?equipment=00010001'),200).sum.n,0);
    const x=status(await scoped.request('/api/usage/history.xlsx?material=000123&movement=201'),200),ws=XLSX.read(x,{type:'buffer'}).Sheets['Lich su SAP'];
    assert.equal(ws.C2.v,'Xuất');assert.equal(ws.E2.v,-5);assert.equal(ws.E2.t,'n');assert.equal(ws.A3,undefined);
    const stockX=status(await keeper.request('/api/stock.xlsx?equipment=00010001'),200);
    assert.equal(XLSX.read(stockX,{type:'buffer'}).Sheets['Ton kho LX02']['J2'].v,'00010001, 00010002');
    db.prepare("INSERT INTO stock(material,plant,sloc,bin,qty) VALUES('000123','P1','S1','0201-AMBIG',1)").run();
    try{
      const ambiguous=status(await scoped.request('/api/usage/material?material=000123'),200);
      assert.deepEqual(status(await scoped.request(dates('000123')),200),{last_in:null,last_out:null});
      assert.equal(ambiguous.historyPage.total,0);assert.equal(ambiguous.machineCount,0);
      assert.equal(status(await scoped.request('/api/stock?equipment=00010001'),200).sum.n,0);
    }finally{db.prepare("DELETE FROM stock WHERE bin='0201-AMBIG'").run();}
    const updated=mk([['P1','S1','510','1','2026-11-04','201','000123',-6,'EA','C1','']],hh);
    assert.equal((await doImport(admin,'history',updated)).d.updated,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM usage_history').get().n,5);
    const src=status(await admin.request('/api/usage/sources'),200);assert.equal(src.history.total,5);assert.equal(src.machines.total,3);
    status(await scoped.request('/api/usage/sources'),403);
  });
  await t.test('Thủ kho chỉ đối chiếu trong phạm vi, giữ dòng vắng về 0 và chặn stale preview',async()=>{
    const bad=status(await upload(scoped,'/api/import/preview',initial),400);assert.equal(bad.errorCount,2);
    const bytes=mk([row('NEW','0101-N',9)]);
    const p=status(await upload(scoped,'/api/import/preview',bytes),200);assert.equal(p.current,2);assert.equal(p.zeroed,1);
    const all=status(await upload(keeper,'/api/import/preview',initial),200);
    status(await confirm(keeper,initial,all),200);
    status(await confirm(scoped,bytes,p),409);
    const fresh=status(await upload(scoped,'/api/import/preview',bytes),200);
    status(await confirm(scoped,bytes,fresh),200);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM stock WHERE bin LIKE '0201%'").get().n,2);
    assert.equal(db.prepare("SELECT qty FROM stock WHERE material='NEW'").get().qty,9);assert.equal(db.prepare("SELECT qty FROM stock WHERE material='000123'").get().qty,0);assert.equal(db.prepare("SELECT qty FROM stock WHERE material='OLD'").get().qty,0);
    assert.equal(status(await scoped.request('/api/imports'),200).length,1);
    assert.equal(status(await admin.request('/api/imports'),200).length,3);
  });
  await t.test('Database giữ baseline, lần nhập LX02 cũ, lịch sử sửa đổi và giới hạn tải phiên',async()=>{
    const d=status(await admin.request('/api/database'),200);
    assert.equal(d.file,'legacy.db');assert.ok(d.sum.batches>=8);
    const baseline=d.rows.find(r=>r.baseline&&r.source==='stock');assert.ok(baseline);
    const previous=d.rows.filter(r=>r.source==='stock'&&!r.baseline).sort((a,b)=>a.id-b.id)[0];
    const stockX=status(await admin.request('/api/database/batch/'+previous.id+'.xlsx'),200),stockSheet=XLSX.read(stockX,{type:'buffer'}).Sheets['Du lieu phien'];
    assert.equal(stockSheet.A2.v,'000123');assert.equal(stockSheet.K2.v,12.5);
    const historyBatches=d.rows.filter(r=>r.source==='history').sort((a,b)=>a.id-b.id);
    assert.equal(historyBatches.length,3);const histX=status(await admin.request('/api/database/batch/'+historyBatches[0].id+'.xlsx'),200),histSheet=XLSX.read(histX,{type:'buffer'}).Sheets['Du lieu phien'];
    assert.equal(histSheet.J2.v,-5);assert.equal(db.prepare("SELECT qty FROM usage_history WHERE doc='510'").get().qty,-6);
    assert.ok(d.sum.payloads<d.sum.batches);
    status(await scoped.request('/api/database/batch/'+previous.id+'.xlsx'),404);
    const s=status(await scoped.request('/api/database'),200);assert.ok(s.rows.every(r=>r.uid==='scoped'&&r.scope==='0101'&&r.source==='stock'));
    assert.equal(s.rows.length,1);status(await scoped.request('/api/database/batch/'+s.rows[0].id+'.xlsx'),200);
    status(await viewer.request('/api/database'),403);
    const repeat=mk([row('000123','0101-A',7),row('NEW','0101-N',3)]);
    const p=status(await upload(scoped,'/api/import/preview',repeat),200);
    assert.equal(p.added,0);assert.equal(p.updated,2);assert.equal(p.zeroed,0);
    status(await confirm(scoped,repeat,p),200);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM stock WHERE material='000123'").get().n,1);
    assert.equal(db.prepare("SELECT qty FROM stock WHERE material='000123'").get().qty,7);
  });
  await t.test('Giữ mã Excel định dạng 0 ở đầu khi kiểm tra LX02',async()=>{
    const wb=XLSX.utils.book_new(),ws=XLSX.utils.aoa_to_sheet([hdr,row(123,101,5)]);
    ws.A2.z='000000';ws.F2.z='0000';
    XLSX.utils.book_append_sheet(wb,ws,'LX02');
    const bytes=XLSX.write(wb,{type:'buffer',bookType:'xlsx'});
    const p=status(await upload(keeper,'/api/import/preview',bytes),200);
    assert.equal(p.sample[0].material,'000123');assert.equal(p.sample[0].bin,'0101');
  });
  await t.test('V3.7 · Giỏ nhiều dòng, giới hạn Bin, mã QR và kiểm tra phiên bản trước khi xác nhận',async()=>{
    const item={material:'CART-TEST',bin:'0101-A',uom:'EA',request_type:'receive',qty:2};
    const other={...item,material:'CART-TEST2',request_type:'loan'};
    for(const row of [item,other])db.prepare("INSERT INTO stock(material,bin,qty,uom) VALUES(?,?,3,'EA')").run(row.material,row.bin);
    const cart=(overrides={})=>post(scoped,'/api/requests/cart',{client_id:'c'.repeat(32),note:'QA',items:[item,other],...overrides});
    const count=()=>db.prepare("SELECT COUNT(*) n FROM material_requests WHERE material LIKE 'CART-TEST%'").get().n;
    status(await cart({items:[item,{...other,bin:'0201-B'}]}),403);
    status(await cart({items:[item,{...other,qty:0}]}),400);
    assert.deepEqual(status(await cart({items:[item,{...other,qty:4}]}),200).stock,[3,3]);
    assert.equal(count(),0);
    const {id}=status(await cart(),200);
    assert.equal(status(await cart(),200).replayed,true);
    assert.equal(count(),2);
    const slip=status(await keeper.request('/api/requests/slip?id='+id),200);
    assert.equal(slip.number,'G'+id);
    assert.ok(slip.approve && slip.qr.length>=21);
    assert.equal(status(await keeper.request('/api/requests/list?id=LX02-G'+id),200).length,2);
    const pending=slip.rows.map(r=>[r.id,r.revision]);
    const confirm=(client,items)=>post(client,'/api/requests/confirm-cart',{cart:id,pending:items});
    status(await confirm(viewer,pending),403);
    status(await viewer.request('/api/requests/slip?id='+id),404);
    status(await confirm(keeper,pending.slice(1)),409);
    status(await confirm(keeper,pending),200);
    status(await confirm(keeper,pending),409);
    for(const [key,revision] of pending)status(await post(keeper,'/api/requests',{action:'delete',id:key,revision:revision+1,reason:'Đã đối chiếu phiếu'}),200);
    db.prepare("DELETE FROM stock WHERE material IN ('CART-TEST','CART-TEST2')").run();
    const ping=status(await post(scoped,'/api/presence',{}),200);
    status(await scoped.request('/api/online'),403);
    assert.ok(status(await admin.request('/api/online'),200).some(row=>row.id===ping.id));
  });
  await t.test('V3.6.2 · Gửi lại cùng phiếu chỉ ghi một lần, kể cả khi gửi đồng thời',async()=>{
    const item=db.prepare("SELECT material,bin,uom FROM stock WHERE bin='0101-A' LIMIT 1").get();
    const payload={...item,action:'create',qty:2,client_id:'a'.repeat(32)};
    const create=overrides=>post(scoped,'/api/requests',{...payload,...overrides});
    const results=await Promise.all([create(),create()]);
    const pair=results.map(r=>status(r,200));
    const id=pair[0].id;
    assert.ok(Number.isInteger(id));
    assert.equal(pair[1].id,id);
    assert.equal(pair.filter(r=>r.replayed).length,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM request_events WHERE request_id=?').get(id).n,1);
    status(await create({qty:3}),409);
    status(await create({client_id:''}),400);
    const another=status(await create({client_id:'b'.repeat(32)}),200);
    assert.notEqual(another.id,id);
    for(const key of [id,another.id]){
      const {revision}=db.prepare('SELECT revision FROM material_requests WHERE id=?').get(key);
      status(await post(scoped,'/api/requests',{action:'delete',id:key,revision,reason:'Thử gửi lại'}),200);
    }
    status(await create(),409);
  });
  await t.test('Yêu cầu vật tư riêng tư và khóa sau xác nhận',async()=>{
    const item=db.prepare("SELECT material,bin,uom FROM stock WHERE bin='0101-A' LIMIT 1").get();
    const create=()=>post(scoped,'/api/requests',{...item,action:'create',qty:2});
    status(await create(),200);
    const [request]=status(await scoped.request('/api/requests'),200);
    const change=(client,action)=>post(client,'/api/requests',{reason:'Đã đối chiếu thực tế',id:request.id,action,qty:3,revision:request.revision});
    assert.deepEqual(status(await admin.request('/api/requests'),200),[]);
    status(await change(admin,'delete'),409);
    status(await change(scoped,'edit'),200);
    status(await change(admin,'confirm'),403);
    status(await change(keeper,'confirm'),409);
    request.revision++;
    status(await change(keeper,'confirm'),200);
    status(await change(scoped,'edit'),409);
    status(await change(scoped,'delete'),409);
    status(await create(),200);
    const [pending]=status(await scoped.request('/api/requests'),200);
    status(await post(scoped,'/api/requests',{reason:'Đã đối chiếu thực tế',id:pending.id,action:'delete',revision:pending.revision}),200);
  });
  await t.test('Nhập bổ sung lưu dòng hợp lệ và bỏ các dòng lỗi hoặc xung đột',async()=>{
    const historyHeaders=['Plant','Storage Location','Material Document','Material Doc.Item','Posting Date','Movement Type','Material','Qty in unit of entry','Unit of Entry'];
    const valid=['P1','S1','900','1','2026-11-04','201','PARTIAL-HISTORY',-2,'EA'];
    const invalid=['','S1','901','1','2026-11-04','201','PARTIAL-HISTORY',-3,'EA'];
    const history=mk([valid,invalid],historyHeaders);
    const route='/api/usage/import/';
    status(await upload(admin,route+'history/preview',history),400);
    const saved=status(await upload(admin,route+'history',history,{mode:'direct'}),200);
    assert.equal(saved.rows,1);assert.equal(saved.errorCount,1);assert.equal(saved.errors[0].line,3);
    assert.equal(db.prepare("SELECT qty FROM usage_history WHERE doc='900'").get().qty,-2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM usage_history WHERE doc='901'").get().n,0);
    status(await upload(admin,route+'history',mk([invalid],historyHeaders),{mode:'direct'}),400);
    const machineHeaders=['EQUIPMENT','MATERIAL','REPAIR_ID','CLOSED_ON','QUANTITY'];
    const first=['00010001','000123','R001','2026-11-04',99];
    const conflict=['00010001','000123','R001','2026-11-04',98];
    const good=['00019999','PARTIAL-MACHINE','PARTIAL-R','2026-11-04',3];
    const merged=status(await upload(admin,route+'machines',mk([first,first,conflict,good],machineHeaders),{mode:'direct'}),200);
    assert.equal(merged.rows,1);assert.equal(merged.errorCount,3);
    assert.equal(db.prepare("SELECT qty FROM repair_usage WHERE repair='R001'").get().qty,5);
    assert.equal(db.prepare("SELECT qty FROM repair_usage WHERE repair='PARTIAL-R'").get().qty,3);
    const original=db.prepare("SELECT qty FROM stock WHERE material='000123' AND bin='0101-A'").get().qty;
    status(await upload(keeper,'/api/import',mk([row('000123','0101-A',1),row('BROKEN','0101-B','oops')]),{mode:'direct'}),400);
    assert.equal(db.prepare("SELECT qty FROM stock WHERE material='000123' AND bin='0101-A'").get().qty,original);
  });
  await t.test('Thủ kho sửa và xóa yêu cầu đang chờ trong phạm vi',async()=>{
    status(await post(viewer,'/api/requests',{action:'create',material:'200',bin:'0201-B',uom:'KG',qty:1}),200);
    const [request]=status(await viewer.request('/api/requests'),200);
    const action=(client,op)=>post(client,'/api/requests',{reason:'Đã đối chiếu thực tế',action:op,id:request.id,qty:4,revision:request.revision});
    status(await action(scoped,'edit'),409);
    status(await action(scoped,'delete'),409);
    status(await action(admin,'edit'),409);
    status(await action(keeper,'edit'),200);
    assert.equal(status(await viewer.request('/api/requests'),200)[0].qty,4);
    request.revision++;
    status(await action(keeper,'transfer_on'),200);
    request.revision++;
    status(await action(viewer,'delete'),409);
    status(await action(keeper,'edit'),409);
    status(await action(keeper,'cancel'),409);
    status(await action(keeper,'transfer_off'),200);
    request.revision++;
    status(await action(keeper,'delete'),200);
    const log=status(await admin.request('/api/request-events?id='+request.id),200);
    const filter=new URLSearchParams({page:'1',id:String(request.id),search:'0201-b',action:'Xóa',actor:'KEEPER',status:'Đã xóa'});
    const found=status(await admin.request('/api/request-events?'+filter),200);
    assert.equal(found.total,1);
    assert.equal(found.rows[0].seq,log[0].seq);
    filter.set('status','Đã hủy');
    assert.equal(status(await admin.request('/api/request-events?'+filter),200).total,0);
    status(await admin.request('/api/request-events?page=1&id=invalid'),400);
    status(await viewer.request('/api/request-events?page=1'),403);
    assert.equal(log.length,5);
    assert.equal(JSON.parse(log[0].previous).qty,4);
    assert.equal(JSON.parse(log[0].current).status,'Đã xóa');
    assert.equal(log[0].reason,'Đã đối chiếu thực tế');
    status(await viewer.request('/api/request-events'),403);
    const [deleted]=status(await viewer.request('/api/requests?status=deleted'),200);
    assert.equal(deleted.delete_reason,log[0].reason);
    assert.equal(deleted.deleted_by,'keeper');
    assert.ok(deleted.deleted_at);
    assert.equal(deleted.revision,request.revision+1);
    assert.equal(status(await viewer.request('/api/requests?status=pending&id='+request.id),200).length,0);
    assert.ok(!status(await keeper.request('/api/requests/inbox'),200).some(r=>r.id===request.id));
    request.revision++;
    status(await action(viewer,'edit'),409);
    status(await action(keeper,'confirm'),409);
    status(await action(keeper,'delete'),409);
    status(await action(keeper,'transfer_on'),409);
  });
  await t.test('V3.6 · chủ phiếu đặt transfer, kho xác nhận riêng, nhận luôn và quyền đọc',async()=>{
    const route='/api/requests';
    status(await post(viewer,route,{action:'create',material:'200',bin:'0201-B',uom:'KG',qty:1,request_type:'loan',note:'Phiếu gốc'}),200);
    const [row]=status(await viewer.request(route),200);
    const act=async(c,action,expected=200)=>{
      const body={id:row.id,revision:row.revision,action,qty:5};
      status(await post(c,route,body),expected);
      if(expected===200){status(await post(c,route,body),409);row.revision++;}
    };
    await act(viewer,'receive_loan',409);
    await act(keeper,'confirm');
    await act(viewer,'edit',409);
    await act(scoped,'edit',409);
    await act(keeper,'receive_loan',403);
    await act(keeper,'transfer_on');
    const [marked]=status(await keeper.request(route+'/list?id='+row.id),200);
    assert.equal(marked.transfer_changed_by,'keeper');
    assert.equal(marked.transfer_verified_by,null);
    assert.equal(marked.transferred,1);
    await act(scoped,'transfer_off',404);
    await act(keeper,'transfer_off');
    await act(viewer,'transfer_on');
    await act(viewer,'verify_transfer',403);
    await act(scoped,'verify_transfer',404);
    await act(keeper,'verify_transfer');
    for(const op of ['edit','confirm','return','verify_transfer','transfer_off'])await act(keeper,op,409);
    await act(keeper,'cancel',409);
    await act(viewer,'receive_loan');
    const [owned]=status(await viewer.request(route),200);
    assert.equal(owned.request_type,'receive');assert.equal(owned.transfer_verified_by,null);
    await act(keeper,'return',409);
    await act(viewer,'transfer_off');
    await act(keeper,'edit');
    await act(keeper,'cancel');
    const logs=status(await admin.request('/api/request-events?id='+row.id),200);
    assert.equal(JSON.parse(logs[0].previous).note,'Phiếu gốc');
    assert.equal(JSON.parse(logs[0].previous).qty,5);
    assert.equal(logs[0].reason,'');
    const all=route+'?all=1&page=1';
    status(await viewer.request(all),403);
    const permission=async value=>{
      status(await admin.request('/api/users/viewer',{method:'PUT',body:{role:'viewer',active:true,view_all_requests:value}}),200);
      status(await login(viewer,'viewer',changed),200);
    };
    const excel=route+'.xlsx';
    const readExport=async query=>{
      const bytes=status(await viewer.request(excel+query),200);
      const book=XLSX.read(bytes,{type:'buffer'});
      return XLSX.utils.sheet_to_json(book.Sheets['Yêu cầu']);
    };
    status(await viewer.request(excel+'?all=1'),403);
    status(await viewer.request(route+'/list.xlsx'),403);
    status(await viewer.request(excel+'?type=unknown'),400);
    const insert=db.prepare(`INSERT INTO material_requests
      (owner,owner_label,material,bin,uom,qty,created,search_text)
      VALUES(?,?,'000987','0101-A','EA',1,?,'history-test')`);
    const seed=(owner,created)=>insert.run(owner,owner,created).lastInsertRowid;
    const selected=Array.from({length:51},()=>seed('viewer','2026-12-15T17:00:00Z')).reverse();
    const excluded=seed('viewer','2026-12-15T16:59:59Z');
    const foreign=seed('keeper','2026-12-16T16:59:59Z');
    const filters='?from=2026-12-16&to=2026-12-16&sap=0987&type=receive&status=pending&transfer=pending&search=HISTORY-TEST';
    const ids=async query=>(await readExport(query)).map(r=>r.ID);
    try{
      const history=status(await viewer.request(route+filters+'&page=2'),200);
      assert.equal(history.total,51);
      assert.deepEqual(history.rows.map(r=>r.id),selected.slice(50));
      assert.deepEqual(await ids(filters+'&page=2'),selected);
      assert.deepEqual(await ids(filters+'&id='+foreign),[]);
      await permission(true);
      assert.deepEqual(await ids(filters),selected);
      assert.deepEqual(await ids(filters+'&all=1'),[foreign,...selected]);
      assert.deepEqual(await ids(filters+'&all=1&id=keeper'),[foreign]);
      const other=status(await viewer.request(all),200).rows.find(r=>r.id===foreign);
      assert.ok(other && !other.deleted_by);
      status(await post(viewer,route,{id:other.id,action:'transfer_on',revision:other.revision}),403);
    }finally{
      const remove=db.prepare('DELETE FROM material_requests WHERE id=?');
      for(const id of [...selected,excluded,foreign])remove.run(id);
    }
    await permission(false);status(await viewer.request(all),403);
    status(await viewer.request(excel+'?all=1'),403);
  });
  await t.test('Ghim, đếm lượt, xóa lịch sử riêng theo tài khoản',async()=>{
    const history='/api/search-history',save=(body,who=viewer)=>post(who,history,body);
    status(await save({sap:'0012'}),200);
    const [item]=status(await viewer.request(history),200);
    status(await save({action:'delete',id:item.id},keeper),404);
    status(await save({action:'pin',id:item.id}),200);
    status(await save({sap:'0012'}),200);
    status(await save({sap:'0022'}),200);
    status(await save({action:'clear'}),200);
    const rows=status(await viewer.request(history),200);
    assert.equal(rows.length,1);assert.equal(rows[0].uses,2);assert.equal(rows[0].pinned,1);
    status(await save({action:'unpin',id:item.id}),200);
    status(await save({action:'delete',id:item.id}),200);
    assert.deepEqual(status(await viewer.request(history),200),[]);
  });
  await t.test('V3.7.8 · Hết hạn sau 30 ngày kể cả mục ghim, tìm lại được tính từ lần mới',async()=>{
    const route='/api/search-history';
    const seed=db.prepare('INSERT INTO stock_searches(owner,filters,searched,pinned,uses) VALUES(?,?,?,?,?)');
    const ago=days=>new Date(Date.now()-days*86400000).toISOString();
    const add=(owner,sap,days,pin)=>seed.run(owner,JSON.stringify({sap,exact:false}),ago(days),pin,3);
    add('viewer','HIST-EXPIRED',31,0);
    add('viewer','HIST-PIN',31,1);
    add('keeper','HIST-OLD',31,1);
    add('viewer','HIST-FRESH',29,1);
    try{
      const read=async()=>status(await viewer.request(route),200);
      const before=await read();
      assert.deepEqual(before.map(r=>JSON.parse(r.filters).sap),['HIST-FRESH']);
      status(await post(viewer,route,{sap:'HIST-FRESH'}),200);
      const [recent]=await read();
      assert.equal(recent.uses,4);assert.equal(recent.pinned,1);
      assert.ok(recent.searched>ago(1));
      assert.equal(db.prepare("SELECT COUNT(*) n FROM stock_searches WHERE filters LIKE '%HIST-%'").get().n,1);
      status(await post(viewer,route,{sap:'HIST-EXPIRED'}),200);
      assert.equal((await read()).find(r=>JSON.parse(r.filters).sap==='HIST-EXPIRED').uses,1);
    }finally{db.prepare("DELETE FROM stock_searches WHERE filters LIKE '%HIST-%'").run();}
  });
  await t.test('Total.xlsx ghép theo mã SAP, giữ số 0 và bỏ qua mã xung đột',async()=>{
    const headers=['Mã SAP','Type order(Z1 orPD)','Min lot size','Reorder point','Part No'];
    const totalRows=[
      ['000123','z1',0,12.5,'00077'],
      ['200','PD','',0,'P-200'],
      ['300','PD',3,5,'P-300'],
      ['300','Z1',4,5,'P-300'],
      ['BAD','PD',-1,0,''],
    ];
    const route='/api/usage/import/total';
    const opts={mode:'direct'};
    status(await upload(scoped,route,mk(totalRows,headers),opts),403);
    status(await upload(viewer,route,mk(totalRows,headers),opts),403);
    const saved=status(await upload(admin,route,mk(totalRows,headers),opts),200);
    assert.equal(saved.rows,2);
    assert.equal(saved.errorCount,3);
    const result=async(c,material)=>status(await c.request('/api/stock?view=lookup&exact=1&sap='+material),200).rows;
    const items=await result(admin,'000123');
    assert.ok(items.length>=1);
    for(const item of items){
      assert.equal(item.order_type,'Z1');
      assert.equal(item.min_lot_size,0);
      assert.equal(item.reorder_point,12.5);
      assert.equal(item.part_no,'00077');
    }
    assert.deepEqual(await result(viewer,'000123'),[]);
    const [item]=await result(viewer,'200');
    assert.equal(item.order_type,'PD');
    assert.equal(item.min_lot_size,null);
    assert.equal(item.reorder_point,0);
    assert.equal((await result(viewer,'300'))[0].part_no,null);
    for(const [dir,expected] of [['asc',['200','000123']],['desc',['000123','200']]]){
      const ordered=status(await admin.request('/api/stock?view=lookup&sap=200%2C000123&exact=1&sort=reorder_point&dir='+dir),200).rows;
      assert.deepEqual([...new Set(ordered.map(r=>r.material))],expected);
    }
    status(await scoped.request('/api/stock?view=lookup&sort=machine'),200);
    status(await scoped.request('/api/stock.csv?sort=machine'),200);
    const archive=await admin.request('/api/database/batch/'+saved.batch+'.xlsx');
    status(archive,200);
    const workbook=XLSX.read(archive.data,{type:'buffer'});
    const exported=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    assert.equal(exported[0].Material,'000123');
    status(await upload(keeper,route,mk([['000123','PD',1,2,'00099']],headers),opts),200);
    assert.equal((await result(admin,'000123'))[0].part_no,'00099');
    assert.equal((await result(viewer,'200'))[0].part_no,'P-200');
  });
  await t.test('V3.7.5 · Danh sách Excel, mã phụ tùng và phạm vi tra cứu',async()=>{
    const filter={part_no:'00099\r\np-200\nP-200',sap:'000123\n200',exact:'1',view:'lookup'};
    const search=async(c,fields)=>status(await post(c,'/api/stock',fields),200).rows;
    const codes=rows=>[...new Set(rows.map(r=>r.material))].sort();
    assert.deepEqual(codes(await search(admin,filter)),['000123','200']);
    assert.deepEqual(codes(await search(viewer,filter)),['200']);
    assert.deepEqual(codes(await search(admin,{...filter,equipment:'00010001\n00010002',name:'Test material\nNo match'})),['000123']);
    assert.deepEqual(await search(admin,{...filter,part_no:'%_'}),[]);
    const long=Array.from({length:99},(_,i)=>'Z'.repeat(100)+i).concat('00099').join('\n');
    assert.deepEqual(codes(await search(admin,{part_no:long})),['000123']);
    status(await post(admin,'/api/stock',{part_no:long+'\nextra'}),400);
    const csv=status(await post(admin,'/api/stock.csv',{part_no:long}),200).toString();
    assert.match(csv,/00099/);assert.doesNotMatch(csv,/P-200/);
  });

  await t.test('V3.7.5 · Giá theo SAP, quyền xem, nhập và xuất',async()=>{
    const route='/api/usage/import/prices',headers=['Mã SAP','Giá'];
    const opts={mode:'direct'},file=mk([['000123',100],['200',0],['000123',100]],headers);
    const template='/api/prices/template.xlsx';
    const sheet=(bytes,name)=>XLSX.read(bytes,{type:'buffer'}).Sheets[name];
    const model=sheet(status(await admin.request(template),200),'Gia vat tu');
    assert.deepEqual([model.A1.v,model.B1.v],headers);assert.equal(model.C1,undefined);
    status(await keeper.request(template),200);
    for(const user of [scoped,viewer]){
      status(await user.request(template),403);
      status(await upload(user,route,file,opts),403);
      status(await upload(user,route+'/preview',file),403);
    }
    const saved=status(await upload(admin,route,file,opts),200);
    assert.equal(saved.added,2);
    const batch='/api/database/batch/'+saved.batch+'.xlsx';
    status(await keeper.request(batch),404);
    assert.equal(sheet(status(await admin.request(batch),200),'Du lieu phien').B2.v,100);
    const source=status(await keeper.request('/api/usage/sources'),200).prices;
    assert.equal(source.total,2);
    assert.equal(source.last.unchanged,undefined);
    const preview=status(await upload(keeper,route+'/preview',file),200);
    assert.equal(preview.rows,2);
    assert.equal(preview.sample,undefined);assert.equal(preview.unchanged,undefined);
    status(await upload(keeper,route,mk([['200',-1]],headers),opts),400);
    for(const bad of [
      [['000123',25],['200',-1]],
      [['000123',20],['000123',21]],
      [['200','']]
    ])status(await upload(admin,route,mk(bad,headers),opts),400);
    const lookup=async(c,sap)=>status(await c.request('/api/stock?exact=1&view_prices=1&sort=unit_price&sap='+sap),200).rows;
    assert.equal((await lookup(admin,'000123'))[0].unit_price,100);
    assert.equal((await lookup(admin,'300'))[0].unit_price,null);
    assert.ok(!('unit_price' in (await lookup(keeper,'000123'))[0]));
    const exportStock=async c=>sheet(status(await c.request('/api/stock.xlsx?part_no=00099'),200),'Ton kho LX02');
    assert.equal((await exportStock(keeper)).K1,undefined);
    assert.doesNotMatch(status(await keeper.request('/api/stock.csv'),200).toString(),/Giá\/ĐVT|Tổng giá trị/);
    const out=await exportStock(admin);
    assert.equal(out.K1.v,'Giá/ĐVT');assert.equal(out.L1.v,'Tổng giá trị');
    assert.equal(out.K2.v,100);assert.equal(out.L2.v,out.E2.v*100);
    const grant=async view_prices=>{
      status(await admin.request('/api/users/viewer',{method:'PUT',body:{role:'viewer',active:true,view_prices}}),200);
      status(await viewer.request('/api/stock'),401);
      status(await login(viewer,'viewer',changed),200);
    };
    await grant(true);
    try{
      assert.deepEqual(await lookup(viewer,'000123'),[]);
      assert.equal((await lookup(viewer,'200'))[0].unit_price,0);
      const updated=status(await upload(keeper,route,mk([['200',12.25]],['SAP','Unit Price']),opts),200);
      assert.equal(updated.rows,1);assert.equal(updated.updated,undefined);
      status(await keeper.request('/api/database/batch/'+updated.batch+'.xlsx'),404);
      assert.ok(!('unit_price' in (await lookup(keeper,'200'))[0]));
      assert.equal((await lookup(admin,'200'))[0].unit_price,12.25);
      assert.equal((await lookup(viewer,'200'))[0].unit_price,12.25);
      assert.match(status(await viewer.request('/api/stock.csv?sap=200'),200).toString(),/Tổng giá trị/);
      status(await upload(viewer,route,file,opts),403);
    }finally{await grant(false);}
    assert.ok(!('unit_price' in (await lookup(viewer,'200'))[0]));
  });

  await t.test('Mượn vật tư: ghi chú, xác nhận, hoàn trả và phân quyền',async()=>{
    const item={material:'200',bin:'0201-B',uom:'KG',qty:2};
    const baseRequest={action:'create',...item,request_type:'loan',note:'Dùng thử máy'};
    status(await post(viewer,'/api/requests',{...baseRequest,note:'x'.repeat(501)}),400);
    status(await post(viewer,'/api/requests',baseRequest),200);
    const [loan]=status(await viewer.request('/api/requests'),200);
    assert.equal(loan.request_type,'loan');
    assert.equal(loan.note,'Dùng thử máy');
    status(await admin.request('/api/push/config'),403);
    const matches=status(await admin.request('/api/requests/list?page=1&search='+encodeURIComponent('DÙNG THỬ MÁY')),200);
    assert.equal(matches.rows[0].id,loan.id);
    assert.equal(matches.rows[0].owner_label,'viewer');
    assert.equal(matches.rows[0].descr,'Test material');
    const named=status(await keeper.request('/api/requests/list?page=1&search=test%20material&id='+loan.id),200);
    assert.equal(named.rows[0].id,loan.id);
    status(await viewer.request('/api/requests/list?page=1'),403);
    const op=(client,action,fields={})=>post(client,'/api/requests',{reason:'Đã đối chiếu thực tế',id:loan.id,revision:loan.revision,action,...fields});
    status(await op(keeper,'return'),409);
    status(await op(viewer,'edit',{qty:3,note:'Trả vào thứ Hai'}),200);loan.revision++;
    status(await op(scoped,'confirm'),404);
    status(await op(keeper,'confirm'),200);loan.revision++;
    status(await op(viewer,'edit',{qty:1}),409);
    status(await op(viewer,'return'),403);
    status(await op(scoped,'return'),404);
    const filtered=status(await keeper.request('/api/requests/list?type=loan&status=loaned'),200);
    assert.equal(filtered[0].note,'Trả vào thứ Hai');
    assert.equal(filtered[0].qty,3);
    assert.equal(filtered[0].transferred,0);
    assert.equal(filtered[0].descr,'Test material');
    status(await op(admin,'transfer_on'),403);
    status(await op(scoped,'transfer_on'),404);
    status(await op(viewer,'transfer_on'),200);loan.revision++;
    const [transferred]=status(await keeper.request('/api/requests/list?type=loan&transfer=done'),200);
    assert.equal(transferred.id,loan.id);
    assert.equal(transferred.transfer_changed_by,'viewer');
    assert.ok(transferred.transfer_changed_at);
    status(await op(keeper,'return'),200);loan.revision++;
    status(await op(keeper,'return'),409);
    assert.deepEqual(status(await keeper.request('/api/requests/list?type=loan&status=loaned'),200),[]);
    const [returned]=status(await keeper.request('/api/requests/list?type=loan&status=returned'),200);
    assert.equal(returned.returned_by,'keeper');
    assert.ok(returned.returned_at);
    const download=await keeper.request('/api/requests/list.xlsx?type=loan&status=returned');
    status(download,200);
    const workbook=XLSX.read(download.data,{type:'buffer'});
    const [exported]=XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    assert.equal(exported['Trạng thái'],'Đã hoàn trả');
    assert.equal(exported['Ghi chú'],'Trả vào thứ Hai');
    assert.equal(exported['Transfer'],'Đã transfer');
    assert.equal(exported['Tên vật tư'],'Test material');
    assert.deepEqual(Object.keys(exported).slice(4,7),['Mã SAP','Tên vật tư','Bin']);
    status(await op(viewer,'transfer_off'),200);
    assert.deepEqual(status(await keeper.request('/api/requests/list?type=loan&transfer=done'),200),[]);
    assert.equal(status(await keeper.request('/api/requests/list?type=loan&transfer=pending'),200)[0].id,loan.id);
  });
  await t.test('Xóa sau xác nhận transfer yêu cầu lý do, giữ lịch sử và Excel',async()=>{
    const route='/api/requests';
    const {id}=status(await post(viewer,route,{action:'create',material:'200',bin:'0201-B',uom:'KG',qty:2,note:'Ghi chú gốc'}),200);
    const act=(c,action,revision,reason)=>post(c,route,{id,revision,action,reason,qty:7});
    status(await act(keeper,'confirm',1),200);
    status(await act(viewer,'transfer_on',2),200);
    status(await act(keeper,'verify_transfer',3),200);
    status(await act(keeper,'edit',4),409);
    const why='Nhập trùng mã SAP';
    for(const reason of [undefined,'   ','x'.repeat(501)])status(await act(keeper,'delete',4,reason),400);
    status(await act(scoped,'delete',4,why),409);
    status(await act(keeper,'delete',3,why),409);
    status(await act(keeper,'delete',4,'  '+why+'  '),200);
    status(await act(viewer,'transfer_off',5),409);
    const query='?status=deleted&id='+id;
    const [line]=status(await viewer.request(route+query),200);
    assert.equal(line.qty,2);assert.equal(line.note,'Ghi chú gốc');
    assert.equal(line.delete_reason,why);assert.equal(line.transfer_verified_by,'keeper');
    assert.equal(status(await viewer.request(route+'?status=confirmed&id='+id),200).length,0);
    assert.equal(status(await viewer.request(route+'/slip?id='+id),200).rows[0].delete_reason,why);
    const workbook=XLSX.read(status(await viewer.request(route+'.xlsx'+query),200),{type:'buffer'});
    const [entry]=XLSX.utils.sheet_to_json(workbook.Sheets['Yêu cầu']);
    assert.equal(entry['Trạng thái'],'Đã xóa');
    assert.equal(entry['Lý do xóa'],why);
  });
  await t.test('Trạng thái thư mục ảnh theo quyền và nguồn ảnh máy chính',async()=>{
    assert.equal(status(await admin.request('/api/storage'),200).database,process.env.DB_FILE);
    status(await keeper.request('/api/storage'),403);
    status(await viewer.request('/api/storage'),403);
    status(await post(admin,'/api/storage',{folder:dir}),404);
    const route='/api/stock/photo-folder';
    status(await viewer.request(route),403);
    const folder=path.join(dir,'Anh vat tu'),config=path.join(dir,'photo-folder.txt');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'000123_01.jpg'),'fixture');
    fs.writeFileSync(config,folder);
    try{
      const info=status(await admin.request(route),200);
      assert.deepEqual(info,{custom:true,readable:true,path:folder});
      assert.deepEqual(status(await keeper.request(route),200),{custom:true,readable:true});
      assert.deepEqual(status(await scoped.request('/api/stock/photos?material=000123'),200).photos,['000123_01.jpg']);
      status(await post(admin,route,{path:dir}),404);
      assert.equal(fs.readFileSync(config,'utf8'),folder);
    }finally{fs.unlinkSync(config);}
    assert.equal(status(await admin.request(route),200).custom,false);
  });
  await t.test('V3.6.1 · Xóa tài khoản thu hồi phiên, giữ phiếu cũ và bảo vệ ID',async()=>{
    const id='retired-361',path='/api/users/'+id,account=client();
    const remove=(c,target=path)=>c.request(target,{method:'DELETE'});
    const book=uid=>mk([[uid,'0101','Người dùng']],['ID','Khu vực','Phân quyền']);
    const imported=status(await upload(admin,'/api/users/upload',book(id)),200);
    assert.equal(imported.created,1);
    assert.equal(imported.activations,undefined);
    assert.equal(imported.issued[0].password,'00000000');
    assert.equal(db.prepare('SELECT temp_until FROM users WHERE id=?').get(id).temp_until,null);
    status(await login(account,id,imported.issued[0].password),200);
    status(await post(account,'/api/password',{old:imported.issued[0].password,new:changed}),200);
    status(await remove(visitor),401);
    status(await remove(keeper),403);
    status(await remove(account),403);
    status(await remove(admin,'/api/users/admin'),400);
    status(await remove(admin,'/api/users/ADMIN'),400);
    let requestId;
    {
      status(await post(visitor,'/api/password-request',{id}),200);
      assert.equal(db.prepare('SELECT count(*) n FROM password_requests WHERE uid=?').get(id).n,1);
      status(await post(account,'/api/search-history',{sap:'000123'}),200);
      status(await post(account,'/api/requests',{action:'create',material:'000123',bin:'0101-A',qty:1,uom:'EA'}),200);
      const [row]=status(await account.request('/api/requests'),200);
      requestId=row.id;
      db.prepare('INSERT INTO push_subscriptions(endpoint,uid,p256dh,auth) VALUES(?,?,?,?)').run('test-device',id,'test','test');
    }
    status(await remove(admin),200);
    status(await remove(admin),404);
    status(await account.request('/api/me'),401);
    status(await login(account,id,changed),401);
    assert.ok(!status(await admin.request('/api/users'),200).some(u=>u.id===id));
    assert.equal(db.prepare('SELECT count(*) n FROM sessions WHERE uid=?').get(id).n,0);
    assert.ok(status(await admin.request('/api/audit'),200).some(x=>x.action==='Xóa tài khoản'&&x.uid==='admin'&&x.target===id));
    {
      assert.equal(db.prepare('SELECT owner FROM material_requests WHERE id=?').get(requestId).owner,id);
      assert.ok(db.prepare('SELECT seq FROM request_events WHERE request_id=?').get(requestId));
      for(const sql of ['SELECT uid FROM password_requests WHERE uid=?','SELECT uid FROM push_subscriptions WHERE uid=?','SELECT owner FROM stock_searches WHERE owner=?'])assert.equal(db.prepare(sql).get(id),undefined);
    }
    status(await post(admin,'/api/users',{id:id.toUpperCase(),role:'viewer'}),400);
    const retry=status(await upload(admin,'/api/users/upload',book(id.toUpperCase())),200);
    assert.equal(retry.created,0);
    assert.equal(retry.errorCount,1);
  });
  await t.test('Nhập quyền Excel / đặt lại MK / khóa tài khoản / nhật ký admin',async()=>{
    const sheet=mk([['emp','Nhân viên','Kỹ thuật','0201','Người dùng',passwd],['invalid','Sai scope','','%','Người dùng',passwd]],['ID','Tên','Chức danh','Khu vực','Phân quyền','Mật khẩu mặc định']);
    const r=status(await upload(admin,'/api/users/upload',sheet),200);
    assert.equal(r.created,1);assert.equal(r.errorCount,1);assert.equal(db.prepare("SELECT COUNT(*) n FROM users WHERE id='invalid'").get().n,0);
    const readEmp=()=>db.prepare("SELECT name,title,scope,hash,defhash FROM users WHERE id='emp'").get();
    const old=readEmp();
    const partial=mk([['EMP','','','','Người dùng','IgnoredPassword!2']],['ID','Tên','Chức danh','Khu vực','Phân quyền','Mật khẩu mặc định']);
    const saved=status(await upload(admin,'/api/users/upload',partial),200);
    assert.equal(saved.updated,1);assert.deepEqual(saved.issued,[]);
    assert.deepEqual(readEmp(),old);assert.equal(old.defhash,'');
    status(await keeper.request('/api/users/upload',{method:'POST',headers:{'Content-Type':'multipart/form-data'}}),403);
    status(await admin.request('/api/users/admin',{method:'PUT',body:{role:'viewer',active:true,scope:''}}),400);
    status(await post(admin,'/api/users/viewer/reset',{password:'NewTempPass!12'}),200);
    status(await viewer.request('/api/stock'),401);
    status(await login(viewer,'viewer','NewTempPass!12'),200);status(await viewer.request('/api/stock'),403);
    status(await admin.request('/api/users/viewer',{method:'PUT',body:{role:'viewer',active:false}}),200);
    assert.equal(db.prepare("SELECT scope FROM users WHERE id='viewer'").get().scope,'0201');
    status(await viewer.request('/api/me'),401);
    const a=status(await admin.request('/api/audit'),200);assert.ok(a.some(x=>x.action==='Nhập LX02'));assert.ok(a.some(x=>x.action==='Đặt lại mật khẩu'));
  });
  await t.test('Nhật ký lọc trước phân trang, theo ngày Việt Nam và ký tự tìm kiếm nguyên văn',async()=>{
    const add=db.prepare('INSERT INTO audit(uid,action,target,at) VALUES(?,?,?,?)');
    add.run('Filter-Test','Cập nhật tài khoản','Mã_A%','2026-12-18T17:00:00.000Z');
    add.run('Filter-Test','Cập nhật tài khoản','Mã_A%','2026-12-19T17:00:00.000Z');
    for(let i=0;i<101;i++)add.run('Filter-Test','Nhập LX02',String(i),'2026-12-19T16:59:59.999Z');
    const url='/api/audit?actor=filter-test&from=2026-12-19&to=2026-12-19';
    const result=status(await admin.request(url+'&page=3'),200);
    assert.equal(result.total,102);
    assert.equal(result.pages,3);
    assert.equal(result.rows.length,2);
    assert.equal(result.rows[1].target,'Mã_A%');
    const args=new URLSearchParams({action:'Cập nhật tài khoản',search:'_A%',page:'1'});
    const filtered=status(await admin.request(url+'&'+args),200);
    assert.equal(filtered.total,1);
    assert.equal(filtered.rows[0].at,'2026-12-18T17:00:00.000Z');
    assert.ok(filtered.actions.some(a=>a.label==='Nhập LX02'));
    status(await admin.request('/api/audit?page=1&from=2026-02-29'),400);
    status(await admin.request('/api/audit?page=1&from=2026-12-19&to=2026-12-18'),400);
    status(await keeper.request('/api/audit?page=1'),403);
  });
  await t.test('Admin nhập nhiều tệp LX02, đối chiếu chung và giữ dữ liệu khi tệp trùng khóa',async()=>{
    const update=mk([['scoped','','Thủ kho']],['ID','Khu vực','Vai trò']);
    status(await upload(admin,'/api/users/upload',update),200);
    assert.equal(status(await scoped.request('/api/me'),200).scope,'0101');
    const first=mk([row('MULTI-A','0101-X',7)]);
    const second=mk([row('MULTI-B','0201-Y',9)]);
    const route='/api/import';
    const preview=status(await upload(admin,route+'/preview',[first,second]),200);
    assert.equal(preview.rows,2);
    status(await upload(admin,route,[second,first],{digest:preview.digest,revision:preview.revision,scopeToken:preview.scopeToken}),409);
    const book=XLSX.utils.book_new();
    for(const [name,file] of [['A',first],['B',second]]){
      const src=XLSX.read(file,{type:'buffer'});
      XLSX.utils.book_append_sheet(book,src.Sheets[src.SheetNames[0]],name);
    }
    const two=XLSX.write(book,{type:'buffer',bookType:'xlsx'});
    assert.equal(status(await upload(admin,route+'/preview',two),200).rows,2);
    status(await upload(admin,route,mk([row('Z','A',1),row('Z','A',1)]),{mode:'direct'}),400);
    status(await upload(admin,route,first,{mode:'direct'}),409);
    const saved=status(await upload(admin,route,[first,second],{digest:preview.digest,revision:preview.revision,scopeToken:preview.scopeToken}),200);
    assert.equal(saved.rows,2);
    const quantities=()=>db.prepare("SELECT qty FROM stock WHERE material LIKE 'MULTI-%' ORDER BY material").all().map(r=>r.qty);
    assert.deepEqual(quantities(),[7,9]);
    status(await upload(admin,route,[first,first],{mode:'direct'}),400);
    assert.deepEqual(quantities(),[7,9]);
  });
  await t.test('Lọc tồn theo điểm đặt hàng lại và xuất đúng kết quả',async()=>{
    for(const [code,quantity,point] of [['RP-A',11,10],['RP-E',10,10],['RP-B',9,10],['RP-Z',0,0],['RP-U',5,null]]){
      db.prepare("INSERT INTO stock(material,bin,qty,uom) VALUES(?,'0101-REORDER',?,'EA')").run(code,quantity);
      if(point!==null)db.prepare("INSERT INTO material_planning(key,order_type,reorder_point,part_no) VALUES(?,'PD',?,'')").run(code,point);
    }
    for(const [filter,code] of [['above','RP-A'],['equal','RP-E'],['below','RP-B'],['zero','RP-Z'],['unset','RP-U']]){
      const data=status(await scoped.request('/api/stock?view=lookup&sap=RP-&reorder='+filter),200);
      assert.equal(data.sum.n,1);
      assert.deepEqual(data.rows.map(row=>row.material),[code]);
    }
    const csv=status(await scoped.request('/api/stock.csv?sap=RP-&reorder=below'),200).toString();
    assert.match(csv,/RP-B/);
    assert.doesNotMatch(csv,/RP-(?:A|E|Z|U)/);
    status(await scoped.request('/api/stock?reorder=bad'),400);
    status(await post(scoped,'/api/search-history',{reorder:'zero'}),200);
    const history=status(await scoped.request('/api/search-history'),200);
    assert.equal(JSON.parse(history[0].filters).reorder,'zero');
  });
  await t.test('V3.6 · 150.000 dòng LX02 và tra cứu đồng thời',async()=>{
    db.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<150000)
      INSERT INTO stock(material,bin,qty,uom,descr)
      SELECT 'PERF-'||i,'0101-TEST',i,'EA',CASE WHEN i=1 THEN 'Vòng bi' ELSE 'Mẫu' END FROM seq`);
    const start=Date.now();
    const list=await Promise.all([1,2,3,4].map(page=>keeper.request('/api/stock?view=lookup&sap=PERF-&page='+page)));
    for(const r of list)assert.equal(status(r,200).sum.n,150000);
    console.log('150k / 4 clients (ms)',Date.now()-start);
    assert.equal(status(await keeper.request('/api/stock?view=lookup&sap=PERF-&name=V%C3%92NG'),200).sum.n,1);
  });
  await t.test('V3.4 · 10.000 yêu cầu, 20 lượt đọc đồng thời',async()=>{
    db.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<10000)
      INSERT INTO material_requests(owner,material,bin,uom,qty,created,search_text)
      SELECT 'load','LOAD-'||i,'0201-TEST','EA',1,'2026-01-01','load' FROM seq`);
    const start=Date.now();
    const get=async page=>status(await keeper.request('/api/requests/list?sap=LOAD-&page='+page),200);
    for(let i=0;i<5;i++){
      const pages=await Promise.all([1,2,100,200].map(get));
      for(const page of pages){assert.equal(page.total,10000);assert.equal(page.rows.length,50);}
      assert.equal(new Set(pages.flatMap(p=>p.rows.map(r=>r.id))).size,200);
    }
    console.log('V3.4 · 20 reads (ms)',Date.now()-start);
    assert.equal(status(await scoped.request('/api/requests/list?sap=LOAD-&page=1'),200).total,0);
  });
  await t.test('V3.7.4 · Duyệt trước khi xác nhận transfer và xử lý phiếu kẹt V3.7.3',async()=>{
    const route='/api/requests';
    const item={material:'V374-T',bin:'0101-A',uom:'EA',qty:1,request_type:'receive'};
    db.prepare("INSERT INTO stock(material,bin,uom,qty) VALUES(?,?,?,10)").run(item.material,item.bin,item.uom);
    const act=(who,id,revision,action)=>post(who,route,{id,revision,action});
    const {id}=status(await post(scoped,route,{...item,action:'create'}),200);
    status(await act(scoped,id,1,'transfer_on'),200);
    status(await act(keeper,id,2,'verify_transfer'),409);
    status(await act(keeper,id,2,'confirm'),200);
    status(await act(keeper,id,3,'verify_transfer'),200);
    status(await act(keeper,id,4,'confirm'),409);
    const old=status(await post(scoped,route+'/cart',{client_id:'1'.repeat(32),items:[item],note:''}),200);
    const legacy=status(await post(scoped,route,{...item,action:'create'}),200);
    for(const key of [old.id,legacy.id]){
      status(await act(scoped,key,1,'transfer_on'),200);
      db.prepare("UPDATE material_requests SET transfer_verified_by='keeper',revision=3 WHERE id=?").run(key);
    }
    status(await act(keeper,legacy.id,2,'confirm'),409);
    status(await act(keeper,legacy.id,3,'confirm'),200);
    status(await post(keeper,route+'/confirm-cart',{cart:old.id,pending:[[old.id,3]]}),200);
    for(const key of [old.id,legacy.id]){
      const [line]=status(await scoped.request(route+'?id='+key+'&status=confirmed'),200);
      assert.equal(line.transfer_verified_by,'keeper');
      assert.equal(line.revision,4);
      status(await act(keeper,key,4,'confirm'),409);
    }
  });
  async function cartOwner(id){
    const account=client();
    status(await post(admin,'/api/users',{id,role:'viewer',scope:'0201',password:passwd}),200);
    status(await login(account,id,passwd),200);
    status(await post(account,'/api/password',{old:passwd,new:changed}),200);
    return account;
  }
  await t.test('V3.7.4 · Tổng theo Bin không phụ thuộc lô, kiểm tra lại khi tồn thay đổi',async()=>{
    const viewer=await cartOwner('lots374');
    const route='/api/requests/cart',bin='0201-X',material='V374-L';
    const add=db.prepare("INSERT INTO stock(material,bin,uom,qty,batch) VALUES(?,?,?,?,?)");
    const item={material,bin,uom:'EA',qty:5,request_type:'receive'};
    const send=(key,qty,extras={})=>post(viewer,route,{client_id:key.repeat(32),items:[{...item,qty}],note:'',...extras});
    add.run(material,bin,'KG',20,'A');
    add.run(material,'0201-Y','EA',30,'B');
    // Each accepted cart holds 5, so the free balance drops from 10 to 5 to 0.
    for(const [key,a,b,free] of [['2',0,10,5],['3',10,0,0]]){
      db.prepare("DELETE FROM stock WHERE material=? AND bin=? AND uom='EA'").run(material,bin);
      add.run(material,bin,'EA',a,a?'X':'Y');
      add.run(material,bin,'EA',b,b?'X':'Y');
      const lookup=status(await viewer.request('/api/stock?view=lookup&sap='+material+'&bin='+bin+'&qty=positive'),200);
      assert.equal(lookup.rows.find(r=>r.uom==='EA').bin_qty,10);
      assert.equal(lookup.rows.find(r=>r.uom==='KG').bin_qty,20);
      assert.ok(status(await send(key,5),200).id);
      assert.deepEqual(status(await send('4',11),200).stock,[free]);
    }
    assert.deepEqual(status(await send('4',11,{accept_over:true,balances:[12]}),200).stock,[0]);
    assert.ok(status(await send('4',11,{accept_over:true,balances:[0]}),200).id);
  });
  await t.test('V3.7.4 · Giữ mã giỏ khi xóa dòng đầu, không báo gửi thành công cho giỏ đã xóa',async()=>{
    const route='/api/requests';
    const viewer=await cartOwner('slip374');
    const items=['V374-A','V374-B'].map(material=>({material,bin:'0201-Z',uom:'EA',qty:1,request_type:'receive'}));
    for(const r of items)db.prepare("INSERT INTO stock(material,bin,uom,qty) VALUES(?,?,?,5)").run(r.material,r.bin,r.uom);
    const send=()=>post(viewer,route+'/cart',{client_id:'5'.repeat(32),items,note:''});
    const {id}=status(await send(),200);
    assert.equal(status(await send(),200).replayed,true);
    const slip=(who,key)=>who.request(route+'/slip?id='+key);
    const before=status(await slip(viewer,'G'+id),200);
    status(await post(viewer,route,{action:'delete',id,revision:1}),200);
    for(const key of [id,'G'+id,before.rows[1].id]){
      const after=status(await slip(viewer,key),200);
      assert.deepEqual(after.qr,before.qr);
      assert.deepEqual(after.rows.map(r=>r.material),['V374-B']);
      status(await slip(scoped,key),404);
    }
    status(await send(),409);
    status(await post(keeper,route,{action:'delete',id:before.rows[1].id,revision:1,reason:'Kiểm tra'}),200);
    status(await send(),409);
    assert.equal(status(await slip(viewer,'G'+id),200).rows[0].delete_reason,'Kiểm tra');
    assert.equal(status(await viewer.request(route+'?id=G'+id+'&status=pending'),200).length,0);
  });
  await t.test('V3.7.7 · Giới hạn phiếu, giữ phân trang và tóm tắt',async()=>{
    const insert=db.prepare("INSERT INTO material_requests(owner,material,bin,uom,qty,created) VALUES('admin','DEMO377','0101-A','EA',1,'2026-12-01')");
    db.transaction(()=>{for(let i=0;i<20001;i++)insert.run();})();
    for(const route of ['/api/requests','/api/requests/list','/api/requests.xlsx','/api/requests/list.xlsx']){
      status(await admin.request(route),413);
    }
    status(await keeper.request('/api/requests/inbox'),413);
    const page=status(await admin.request('/api/requests/list?page=1'),200);
    assert.equal(page.rows.length,50);assert.ok(page.total>=20001);
    assert.equal(status(await keeper.request('/api/requests/inbox?summary=1'),200).requests.length,10);
  });
  await t.test('V3.9 · Phiếu giữ tồn, phiếu lẻ kiểm tra vượt tồn và nhả khi có LX02 mới',async()=>{
    const route='/api/requests',owner=await cartOwner('hold39');
    const item={material:'V39-H',bin:'0201-H',uom:'EA'};
    db.prepare("INSERT INTO stock(material,bin,uom,qty) VALUES(?,?,?,10)").run(item.material,item.bin,item.uom);
    const make=(qty,extra={})=>raw(owner,route,{...item,action:'create',qty,...extra});
    const free=async()=>{
      const [r]=status(await owner.request('/api/stock?view=lookup&sap=V39-H'),200).rows;
      assert.equal(r.bin_qty,10);assert.equal(r.available_qty,10-r.held_qty);
      return r.available_qty;
    };
    const {id}=status(await make(4),200);
    assert.equal(await free(),6);
    assert.equal(status(await make(7),409).available,6);
    status(await make(7,{accept_over:true,balance:10}),409);
    const over=status(await make(7,{accept_over:true,balance:6}),200);
    assert.equal(await free(),-1);
    status(await post(keeper,route,{id:over.id,revision:1,action:'cancel'}),200);
    assert.equal(await free(),6);
    status(await post(owner,route,{id,revision:1,action:'transfer_on'}),200);
    assert.equal(await free(),6);
    const add=db.prepare("INSERT INTO imports(file,rows,uid,at,scope) VALUES('t',0,'t',?,?)");
    const at=new Date(Date.now()+1000).toISOString();
    const added=[add.run(at,'0101').lastInsertRowid];
    assert.equal(await free(),6);
    added.push(add.run(at,'0201').lastInsertRowid);
    assert.equal(await free(),10);
    for(const key of added)db.prepare('DELETE FROM imports WHERE id=?').run(key);
  });
  await t.test('V3.9 · Thủ kho tự duyệt phải nhập lý do',async()=>{
    const route='/api/requests',item={material:'V39-H',bin:'0201-H',uom:'EA',qty:1};
    const {id}=status(await post(keeper,route,{...item,action:'create'}),200);
    const confirm=reason=>post(keeper,route,{id,revision:1,action:'confirm',reason});
    for(const reason of [undefined,'  ','x'.repeat(501)])assert.equal(status(await confirm(reason),400).self_approval,true);
    status(await confirm('Ca chỉ có một thủ kho'),200);
    const [log]=status(await admin.request('/api/request-events?id='+id),200);
    assert.equal(log.operation,'Tự xác nhận');assert.equal(log.reason,'Ca chỉ có một thủ kho');
    const cart=status(await post(keeper,route+'/cart',{client_id:'9'.repeat(32),items:[{...item,request_type:'receive'}],note:''}),200).id;
    const approve=extra=>post(keeper,route+'/confirm-cart',{cart,pending:[[cart,1]],...extra});
    status(await approve({}),400);
    status(await approve({reason:'Ca chỉ có một thủ kho'}),200);
  });
  await t.test('V3.9 · Hạn trả vật tư mượn và danh sách quá hạn',async()=>{
    const route='/api/requests',owner=await cartOwner('due39');
    const day=n=>new Date(Date.now()+(7+n*24)*3600000).toISOString().slice(0,10);
    const make=(due_date,request_type='loan')=>post(owner,route,{material:'V39-H',bin:'0201-H',uom:'EA',qty:1,action:'create',request_type,due_date});
    for(const bad of [day(-2),'2099-02-30',5])status(await make(bad),400);
    const {id}=status(await make(day(3)),200);
    const plain=status(await make(day(3),'receive'),200).id;
    const read=async key=>status(await owner.request(route+'?id='+key),200)[0];
    assert.equal((await read(id)).due_date,day(3));
    assert.equal((await read(plain)).due_date,null);
    status(await post(keeper,route,{id,revision:1,action:'confirm'}),200);
    const overdue=async()=>status(await keeper.request(route+'/list?status=overdue'),200).map(r=>r.id);
    assert.deepEqual(await overdue(),[]);
    db.prepare('UPDATE material_requests SET due_date=? WHERE id=?').run(day(-5),id);
    assert.deepEqual(await overdue(),[id]);
    const edit=(revision,due_date)=>post(keeper,route,{id,revision,action:'edit',qty:1,due_date});
    status(await edit(2,day(-4)),400);
    status(await edit(2,day(-5)),200);
    status(await edit(3,day(5)),200);
    assert.deepEqual(await overdue(),[]);
    status(await post(owner,route,{id,revision:4,action:'receive_loan'}),200);
    assert.equal((await read(id)).due_date,null);
  });
  await t.test('Cấp một phần giữ số xin ban đầu, phần thiếu thành dòng chờ và báo người yêu cầu',async()=>{
    const route='/api/requests',owner=await cartOwner('part41'),other=await cartOwner('part42'),item={material:'V41-P',bin:'0201-P',uom:'EA'};
    db.prepare("INSERT INTO stock(material,bin,qty,uom) VALUES('V41-P','0201-P',20,'EA')").run();
    const notices=async()=>status(await owner.request('/api/notices'),200);
    const cart=(client_id,items)=>post(owner,route+'/cart',{client_id,note:'',items});
    const lines=[{...item,qty:10,request_type:'receive'}];
    const {id}=status(await cart('7'.repeat(32),lines),200);
    const part=(client,qty,extra={})=>post(client,route,{id,revision:1,action:'confirm_part',qty,...extra});
    for(const qty of [0,-1,10,11,'x'])status(await part(keeper,qty),400);
    status(await part(owner,6),403);
    assert.deepEqual((await notices()).items,[]);
    const {rest}=status(await part(keeper,6),200);
    status(await part(keeper,3,{revision:2}),409);
    const read=async key=>status(await owner.request(route+'?id='+key),200)[0];
    const first=await read(id),second=await read(rest);
    assert.deepEqual([first.qty,first.asked_qty,!!first.confirmed_by],[6,10,true]);
    assert.deepEqual([second.qty,second.cart_id,second.confirmed_by,second.split_from],[4,id,null,id]);
    // The whole request still holds the stock, and a late retry of the cart is not a new one.
    const free=status(await admin.request('/api/stock?sap=V41-P&exact=1'),200).rows[0].available_qty;
    assert.equal(free,10);
    assert.equal(status(await cart('7'.repeat(32),lines),200).replayed,true);
    const told=await notices();
    assert.equal(told.unread,1);assert.match(told.items[0].message,/cấp 6 \/ 10 EA/);
    status(await post(keeper,route+'/confirm-cart',{cart:id,pending:[[rest,1]]}),200);
    status(await post(keeper,route,{id:rest,revision:2,action:'delete',reason:'Nhập nhầm mã'}),200);
    const later=await notices();
    assert.equal(later.unread,3);assert.match(later.items[0].message,/Nhập nhầm mã/);
    status(await post(owner,'/api/notices',{until:later.items[1].at}),200);
    assert.equal((await notices()).unread,1);
    assert.equal(status(await other.request('/api/notices'),200).items.some(r=>r.message.includes('V41-P')),false);
    const mine=status(await post(keeper,route,{...item,qty:2,action:'create'}),200).id;
    assert.equal(status(await post(keeper,route,{id:mine,revision:1,action:'confirm_part',qty:1}),400).self_approval,true);
  });
  await t.test('Nhắc mượn đến hạn, vật tư yêu thích và báo khi có hàng lại',async()=>{
    const route='/api/requests',owner=await cartOwner('mark41'),other=await cartOwner('mark42');
    const day=n=>new Date(Date.now()+(7+n*24)*3600000).toISOString().slice(0,10);
    const read=async(client=owner)=>status(await client.request('/api/notices'),200);
    const {id}=status(await post(owner,route,{material:'V41-P',bin:'0201-P',uom:'EA',qty:1,action:'create',request_type:'loan',due_date:day(1)}),200);
    assert.deepEqual((await read()).loans,[]);
    status(await post(keeper,route,{id,revision:1,action:'confirm'}),200);
    assert.deepEqual((await read()).loans.map(r=>[r.id,r.late]),[[id,0]]);
    const late=(await read(keeper)).overdue;
    db.prepare('UPDATE material_requests SET due_date=? WHERE id=?').run(day(-1),id);
    assert.equal((await read()).loans[0].late,1);assert.equal((await read()).overdue,0);
    assert.equal((await read(keeper)).overdue,late+1);
    db.prepare('UPDATE material_requests SET due_date=? WHERE id=?').run(day(2),id);
    assert.deepEqual((await read()).loans,[]);

    db.prepare("INSERT INTO stock(material,bin,qty,uom) VALUES('V41-Z','0201-P',0,'EA')").run();
    const mark=(material,kind,on=true,client=owner)=>post(client,'/api/marks',{material,kind,on});
    status(await mark('V41-P','watch'),409);status(await mark('KHONG-CO','star'),404);status(await mark('V41-P','other'),400);
    status(await mark('V41-Z','watch'),200);status(await mark('V41-P','star'),200);
    assert.deepEqual((await read()).restocked,[]);
    db.prepare("UPDATE stock SET qty=3 WHERE material='V41-Z'").run();
    assert.deepEqual((await read()).restocked.map(r=>[r.material,r.qty]),[['V41-Z',3]]);
    status(await mark('V41-Z','watch',false),200);
    assert.deepEqual((await read()).restocked,[]);
    const starred=async(client,extra='')=>status(await client.request('/api/stock?view=lookup&starred=1'+extra),200);
    const found=await starred(owner);
    assert.deepEqual(found.rows.map(r=>r.material),['V41-P']);assert.equal(found.levels.all,1);
    assert.equal((await starred(other,'&starred_by=mark41')).rows.length,0);
    status(await mark('V41-Z','star'),200);
    assert.equal((await starred(owner)).levels.all,2);
  });
  await t.test('Phiếu mẫu theo tài khoản và báo cáo theo quyền',async()=>{
    const owner=await cartOwner('tpl41'),other=await cartOwner('tpl42'),url='/api/templates';
    const line={material:'V41-P',bin:'0201-P',uom:'EA',qty:2,request_type:'loan',days:7,descr:'Vòng bi'};
    const save=extra=>post(owner,url,{action:'save',name:'Bảo trì Line 3',note:'Line 3',items:[line],...extra});
    for(const bad of [{name:' '},{items:[]},{items:[line,line]},{items:[{...line,qty:0}]},{items:[{...line,request_type:'x'}]}])status(await save(bad),400);
    status(await save(),200);
    assert.equal(status(await save(),409).exists,true);
    status(await save({replace:true,items:[{...line,qty:5}]}),200);
    const [saved,...more]=status(await owner.request(url),200);
    assert.deepEqual([saved.items[0].qty,saved.items[0].days,more.length],[5,7,0]);
    assert.deepEqual(status(await other.request(url),200),[]);
    status(await post(other,url,{action:'delete',id:saved.id}),404);
    status(await post(owner,url,{action:'delete',id:saved.id}),200);
    status(await visitor.request(url),401);
    status(await other.request('/api/report'),403);
    for(const bad of ['period=year','period=week&day=2026-02-30'])status(await keeper.request('/api/report?'+bad),400);
    const report=status(await admin.request('/api/report?period=week&day=2026-01-01'),200);
    assert.deepEqual([report.from,report.to,report.received],['2025-12-29','2026-01-04',[]]);
    const now=status(await admin.request('/api/report?period=month'),200);
    assert.ok(now.received.some(r=>r.times>0));
    const file=await admin.request('/api/report.xlsx?period=month');
    assert.deepEqual(XLSX.read(status(file,200),{type:'buffer'}).SheetNames,['Vật tư đã nhận','Vật tư đã mượn','Người mượn trả trễ']);
    assert.equal((await visitor.request('/extras.js')).status,200);
    db.exec("DELETE FROM stock WHERE material LIKE 'V41-%'");
  });
  await t.test('V4 · Số dòng từng tab khớp bộ lọc điểm đặt hàng lại',async()=>{
    const get=async q=>status(await admin.request('/api/stock?view=lookup&'+q),200);
    const {levels,sum}=await get('');
    assert.equal(levels.all,sum.n);
    assert.equal(levels.above+levels.equal+levels.below+levels.zero+levels.unset,levels.all);
    for(const level of ['above','equal','below','zero','unset']){
      const found=await get('reorder='+level);
      assert.equal(found.sum.n,levels[level],level);
      assert.deepEqual(found.levels,levels);
    }
    status(await admin.request('/api/stock?view=lookup&reorder=sai'),400);
    const font=await visitor.request('/fonts/be-vietnam-pro-400.woff');
    assert.equal(font.status,200);assert.equal(font.headers.get('content-type'),'font/woff');
  });
  await t.test('LX02 trong thư mục: báo có file mới, chỉ cập nhật khi bấm nút',async()=>{
    const route='/api/auto-import',folder=path.join(dir,'LX02 tu nhap'),config=path.join(dir,'import-folder.txt');
    const guest=await cartOwner('auto39');
    status(await guest.request(route),403);
    status(await guest.request(route+'?summary=1'),403);
    status(await raw(guest,route,{id:1,action:'approve'}),403);
    status(await raw(visitor,route,{id:1,action:'approve'}),401);
    assert.equal(status(await admin.request(route),200).enabled,false);
    db.exec('DELETE FROM stock');
    fs.mkdirSync(folder);fs.writeFileSync(config,folder);
    const wait=async(file,state)=>{
      for(let i=0;i<100;i++){
        const r=status(await admin.request(route),200).rows.find(r=>r.file===file);
        if(r){assert.equal(r.state,state,JSON.stringify(r));return r;}
        await new Promise(done=>setTimeout(done,100));
      }
      assert.fail('Chưa thấy '+file);
    };
    const waiting=async()=>status(await keeper.request(route+'?summary=1'),200).file;
    const qty=material=>db.prepare('SELECT qty FROM stock WHERE material=?').get(material)?.qty;
    const imports=()=>db.prepare('SELECT COUNT(*) n FROM imports').get().n;
    try{
      const before=imports();
      fs.writeFileSync(path.join(folder,'1.xlsx'),mk([row('AUTO-1','0101-A',5),row('AUTO-2','0101-A',3)]));
      const first=await wait('1.xlsx','pending');
      // Nothing changes until someone presses the button.
      assert.equal(first.stats.added,2);
      assert.equal(qty('AUTO-1'),undefined);assert.equal(imports(),before);
      assert.equal((await waiting()).id,first.id);
      status(await raw(keeper,route,{id:first.id,action:'approve'}),200);
      assert.equal(qty('AUTO-1'),5);assert.equal(await waiting(),null);
      assert.equal(db.prepare('SELECT uid FROM imports ORDER BY id DESC LIMIT 1').get().uid,'keeper');

      fs.writeFileSync(path.join(folder,'2.xlsx'),mk([row('AUTO-1','0101-A',7)]));
      const held=await wait('2.xlsx','pending');
      assert.equal(held.stats.zeroed,1);
      assert.equal(qty('AUTO-1'),5);
      status(await raw(keeper,route,{id:held.id,action:'approve'}),200);
      assert.equal(qty('AUTO-1'),7);assert.equal(qty('AUTO-2'),0);
      status(await raw(keeper,route,{id:held.id,action:'approve'}),409);

      // A manual upload after the file was saved makes the waiting file obsolete.
      fs.writeFileSync(path.join(folder,'3.xlsx'),mk([row('AUTO-1','0101-A',8),row('AUTO-2','0101-A',1)]));
      const old=await wait('3.xlsx','pending');
      await new Promise(done=>setTimeout(done,30));
      const manual=mk([row('AUTO-1','0101-A',9),row('AUTO-2','0101-A',2)]);
      status(await confirm(admin,manual,status(await upload(admin,'/api/import/preview',manual),200)),200);
      assert.equal(await waiting(),null);
      assert.equal(status(await admin.request(route),200).rows.find(r=>r.id===old.id).state,'rejected');
      status(await raw(keeper,route,{id:old.id,action:'approve'}),409);
      assert.equal(qty('AUTO-1'),9);

      fs.writeFileSync(path.join(folder,'4.xlsx'),'không phải Excel');
      await wait('4.xlsx','failed');
      assert.equal((await waiting()).state,'failed');
      assert.equal(qty('AUTO-1'),9);
      const info=status(await keeper.request(route),200);
      assert.equal(info.enabled,true);assert.equal(info.path,undefined);
    }finally{fs.rmSync(config,{force:true});}
  });
  await t.test('Số đếm trên tab đổi ngay sau mỗi lần nhập; dữ liệu bảng được nén',async()=>{
    const url='/api/stock?view=lookup&page=1&size=50';
    const levels=async()=>status(await admin.request(url),200).levels;
    const load=async rows=>{const file=mk(rows);status(await confirm(admin,file,status(await upload(admin,'/api/import/preview',file),200)),200);};
    await load([row('CACHE-1','0101-A',0),row('CACHE-2','0101-A',4)]);
    const before=await levels();
    assert.deepEqual(await levels(),before);
    await load([row('CACHE-1','0101-A',0),row('CACHE-2','0101-A',0)]);
    const after=await levels();
    assert.equal(after.all,before.all);assert.equal(after.zero,before.zero+1);
    const plan=mk([['CACHE-9','PD',1,10,'']],['Material','Type order','Min lot size','Reorder point','Part No']);
    await load([row('CACHE-1','0101-A',0),row('CACHE-2','0101-A',0),row('CACHE-9','0101-A',3)]);
    const unplanned=await levels();
    status(await upload(admin,'/api/usage/import/total',plan,{mode:'direct'}),200);
    const planned=await levels();
    assert.equal(planned.unset,unplanned.unset-1);assert.equal(planned.below,unplanned.below+1);

    // Replies under 1 KB are sent as they are, so give the page enough rows.
    const add=db.prepare("INSERT INTO stock(material,plant,sloc,bin,qty,uom) VALUES(?,'P1','S1','Z-PACK',1,'EA')");
    for(let i=0;i<30;i++)add.run('PACK-'+i);
    const packed=await admin.request(url,{headers:{'Accept-Encoding':'gzip'}});
    assert.equal(packed.status,200);
    assert.equal(packed.headers.get('content-encoding'),'gzip');
    assert.equal(packed.headers.get('vary'),'Accept-Encoding');
    assert.ok(Array.isArray(packed.data.rows));
    const plain=await admin.request(url,{headers:{'Accept-Encoding':'gzip;q=0'}});
    assert.equal(plain.headers.get('content-encoding'),null);
    const small=await admin.request('/api/me',{headers:{'Accept-Encoding':'gzip'}});
    assert.equal(small.headers.get('content-encoding'),null);
    db.exec("DELETE FROM stock WHERE bin='Z-PACK'");
  });
});
