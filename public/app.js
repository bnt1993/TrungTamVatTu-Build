'use strict';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=v=>Number(v||0).toLocaleString('vi-VN',{maximumFractionDigits:12});
const optionalQty=v=>v==null?'—':num(v);
const stamp=v=>v?new Date(v).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'—';
const vnClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function shiftAt(value){
  const date=new Date(value);
  if(!value||!Number.isFinite(date.getTime()))return '—';
  const time=vnClock.format(date);
  if(time>='06:00'&&time<'14:30')return 'Ca 1';
  if(time>='14:30'&&time<'23:00')return 'Ca 2';
  return 'Ngoài ca';
}
function refreshShift(){
  const label=shiftAt(new Date());
  const hours={'Ca 1':'06:00–14:30','Ca 2':'14:30–23:00','Ngoài ca':'23:00–06:00'};
  const display=label+' · '+hours[label];
  if($('current-shift').textContent!==label){
    $('current-shift').textContent=label;
    $('shift-hours').textContent=$('login-shift').textContent=display;
  }
}
refreshShift();
setInterval(refreshShift,1000);
document.addEventListener('visibilitychange',refreshShift);
const roles={admin:'Quản trị',keeper:'Thủ kho',viewer:'Người dùng'};
let me=null,tabId='st',page=1,pages=1,sort='bin',dir='asc',requestId=0,rows=[],users=[],detail=null,editingUser=null,resetUser=null;
let importLogRequest=0, importFailures=[];
let usageRequest=0,usagePage=1,repairPage=1,usageParams=null,sourceRequest=0;
let dbPage=1,dbRequest=0;

const message=(id,t='',ok=false)=>{$(id).textContent=t;$(id).classList.toggle('ok',ok);ops.notify(id,t,ok);};
function busy(button,work){
  if(button.disabled)return Promise.resolve();
  button.disabled=true;button.setAttribute("aria-busy","true");
  return Promise.resolve().then(work).finally(()=>{button.disabled=false;button.removeAttribute("aria-busy");});
}
function show(view){
  if(view!=='app')closeHeaderMenu();
  ['loading','login','pw','app'].forEach(id=>$(id).hidden=id!==view);
  syncLoginScene();
  if(view==='login'){
    resetLogin();
    restoreLoginId();
    $('l-remember-session').checked=false;
    $('l-pw').type='password';$('show-password').setAttribute('aria-pressed','false');
    $('show-password').setAttribute('aria-label','Hiện mật khẩu');$('show-password').textContent='Hiện';
  }
  if(view==='pw')updatePasswordRules();
}
function clearSession(){
  ops.stop();extras.stop();
  clearItem();
  clearTimeout(copyTimer);message('copy-status');
  ++folderCheck;
  ++storageCheck;
  $('data-settings').hidden=$('choose-data-folder').hidden=true;
  $('db-location').textContent='';
  $('photo-settings').hidden=$('choose-photo-folder').hidden=true;
  $('folder-path').textContent='';
  message('folder-result');
  ++autoImportCheck;stopLx02Watch();
  $('import-folder-settings').hidden=true;$('import-folder-path').textContent='';
  $('auto-import-rows').replaceChildren();
  clearIssued();clearInterval(resetTimer);resetTicket=null;pendingVersion++;
  $('reset-total').textContent=$('reset-error').textContent='';$('reset-pending').replaceChildren();$('reset-badge').hidden=$('reset-inbox').hidden=true;
  message('pending-msg');
  resetHistory();lastRecordedSearch='';$('search-list').replaceChildren();resetRequests();requestId++;dbRequest++;dbPage=1;me=null;rows=[];users=[];detail=null;editingUser=null;resetUser=null;
  $('remove-id').textContent=$('remove-name').textContent='';
  document.querySelectorAll('dialog[open]').forEach(d=>d.close());
  ['rows','u-body','audit-rows','detail-body','db-rows'].forEach(id=>$(id).replaceChildren());
  ['im-f','us-f','l-pw','p-old','p-new','p-confirm'].forEach(id=>$(id).value='');
  importLogRequest++;importFailures=[];$('import-log-rows').replaceChildren();message('import-log-msg');for(const key of requestFilterKeys)$('rq-'+key).value='';
  clearFilters(false);page=1;clearUsage();$('db-source').value='';$('db-batches').textContent=$('db-count').textContent=$('db-bytes').textContent='—';$('db-range').textContent='';sourceRequest++;for(const k of ['history','machines','total','prices']){sourceField(k,'file').value='';sourceField(k,'total').textContent='—';sourceField(k,'last').textContent='Chưa có thông tin.';}
  for(const id of ['im-f','src-history-file','src-machines-file','src-total-file','src-prices-file'])$(id).onchange();
  $('matches').textContent=$('range').textContent='';showLevelCounts(null);
  $('stock-scroll').removeAttribute('aria-busy');
}
async function api(url,opt={}){
  let r;
  const headers=new Headers(opt.headers);
  if(opt.method && !['GET','HEAD','OPTIONS'].includes(opt.method.toUpperCase())){
    headers.set('X-LX02-Request','1');
  }
  try{r=await fetch(url,{credentials:'same-origin',...opt,headers});}catch{throw Error('Không thể kết nối máy chủ. Kiểm tra mạng rồi thử lại.');}
  return apiResult(url,r.status,await r.json().catch(()=>({})));
}
function apiResult(url,status,data){
  data=data||{};
  if(status===401&&url!=='/api/login'&&(url!=='/api/me'||me)){clearSession();show('login');message('l-msg','Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');}
  if(status===403&&data.must){forcePw();}
  if(status<200||status>=300)throw Object.assign(Error(data.error||'Máy chủ trả về lỗi '+status),{status,details:data});
  return data;
}
const send=(url,body,method='POST')=>api(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function formUpload(files,extra={}){
  const form=new FormData();for(const file of Array.isArray(files)?files:[files])form.append('file',file);for(const [k,v] of Object.entries(extra))form.append(k,String(v));return {method:'POST',body:form};
}
function getTheme(){
  try{return localStorage.getItem('lx02-theme')|| (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');}catch{return 'light';}
}
function theme(t){
  document.documentElement.dataset.theme=t;
  // The button names the theme that the next press switches to.
  $('theme-label').textContent=t==='dark'?'Giao diện sáng':'Giao diện tối';
  $('account-theme').querySelector('path').setAttribute('d',t==='dark'?
    'M8 12A4 4 0 1 0 16 12A4 4 0 1 0 8 12M12 2V4M12 20V22M2 12H4M20 12H22M5 5L6.4 6.4M17.6 17.6L19 19M5 19L6.4 17.6M17.6 6.4L19 5':
    'M20.8 14A9.1 9.1 0 1 1 10 3 7.3 7.3 0 0 0 20.8 14Z');
  document.querySelector('meta[name="theme-color"]').content=t==='dark'?'#0a2620':'#0c3a30';
  try{localStorage.setItem('lx02-theme',t);}catch{}
}
theme(getTheme());
function forcePw(){
  $('p-x').hidden=true;$('p-out').hidden=false;$('p-note').hidden=false;message('p-msg');show('pw');
}
async function boot(welcome=false){
  try{
    const user=me=await api('/api/me');
    if(me.must)return forcePw();
    if(welcome)await greet(me);
    if(me===user)start();
  }
  catch(e){show('login');if(e.status!==401)message('l-msg',e.message);}
}
// The mobile and desktop menus share the same tab buttons and access rules.
function renderHeaderAccount(user){
  const name=user.name.trim()||user.id;
  const initials=name.split(/\s+/).slice(-2).map(word=>Array.from(word)[0]).join('').toLocaleUpperCase('vi');
  $('avatar').textContent=$('account-avatar').textContent=initials;
  $('who').textContent=$('account-name').textContent=name;
  $('role').textContent=roles[user.role]+', '+(user.scope?'Bin '+user.scope:'toàn kho');
  $('who-sub').textContent=[roles[user.role],user.id,user.title].filter(Boolean).join(' · ');
  $('mobile-account').setAttribute('aria-label','Tài khoản '+name+' · '+roles[user.role]);
  for(const tab of $('nav').querySelectorAll('[data-t]')){
    tab.hidden=!!(tab.dataset.r&&!tab.dataset.r.split(',').includes(user.role))||
      !!(tab.dataset.global&&user.scope)||
      (!user.material_requests&&['searches','inbox','requests'].includes(tab.dataset.t));
  }
  for(const group of $('nav-options').querySelectorAll('.nav-group')){
    group.hidden=!group.querySelector('[data-t]:not([hidden])');
  }
  $('nav-more').hidden=!$('nav-options').querySelector('.nav-group:not([hidden])');
}

let headerToggle=null;
function closeHeaderMenu(restoreFocus=false){
  if(!headerToggle)return;
  const button=headerToggle;
  headerToggle=null;
  button.setAttribute('aria-expanded','false');
  if(restoreFocus)button.focus({preventScroll:true});
}
function headerPanel(button){
  return $(button.getAttribute('aria-controls'));
}
function openHeaderMenu(button){
  closeHeaderMenu();
  headerToggle=button;
  button.setAttribute('aria-expanded','true');
}
for(const button of document.querySelectorAll('[data-header-toggle]')){
  button.onclick=()=>headerToggle===button?closeHeaderMenu(true):openHeaderMenu(button);
  button.onkeydown=e=>{
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();
    openHeaderMenu(button);
    const items=headerItems();
    items[e.key==='ArrowDown'?0:items.length-1]?.focus();
  };
}
function headerItems(){
  return Array.from(headerPanel(headerToggle).querySelectorAll('button:not([hidden]):not([disabled])'))
    .filter(item=>item.getClientRects().length);
}
function closeOutsideHeader(e){
  if(headerToggle&&!headerToggle.contains(e.target)&&!headerPanel(headerToggle).contains(e.target))closeHeaderMenu();
}
document.addEventListener('pointerdown',closeOutsideHeader);
document.addEventListener('focusin',closeOutsideHeader);
document.addEventListener('keydown',e=>{
  if(!headerToggle||e.defaultPrevented)return;
  if(e.key==='Escape'){e.preventDefault();closeHeaderMenu(true);return;}
  if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key)||!headerPanel(headerToggle).contains(e.target))return;
  const items=headerItems();
  if(!items.length)return;
  e.preventDefault();
  const next=items.indexOf(document.activeElement)+(e.key==='ArrowUp'?-1:1);
  items[e.key==='Home'?0:e.key==='End'?items.length-1:(next+items.length)%items.length].focus();
});
const phoneLayout=matchMedia('(max-width: 760px)');
// The cart sits beside the page title, or in the bottom bar on a phone.
function placeCart(){
  const heading=!phoneLayout.matches&&$(tabId).querySelector('.page-heading');
  if(heading)heading.append($('cart-open'));
  else $('nav-more').before($('cart-open'));
}
phoneLayout.addEventListener('change',()=>{closeHeaderMenu();placeCart();});
$('warehouse-home').onclick=()=>switchTab('st');
// The menu follows the window width until someone picks a size. Wide and narrow windows keep separate choices.
const wideWindow=matchMedia('(min-width: 1280px)'),sideFrame=document.querySelector('.side-frame');
const menuKey=()=>wideWindow.matches?'lx02-menu':'lx02-menu-narrow';
function menuState(){
  const open=sideFrame.getBoundingClientRect().width>100,label=open?'Thu gọn menu':'Mở rộng menu',button=$('menu-toggle');
  button.setAttribute('aria-expanded',String(open));
  button.setAttribute('aria-label',label);button.title=label;
  return open;
}
function restoreMenu(){
  let saved='';
  try{saved=localStorage.getItem(menuKey());}catch{}
  if(saved==='open'||saved==='closed')$('app').dataset.menu=saved;else delete $('app').dataset.menu;
  menuState();
}
$('menu-toggle').onclick=()=>{
  const next=menuState()?'closed':'open';
  $('app').dataset.menu=next;
  try{localStorage.setItem(menuKey(),next);}catch{/* The menu still changes when storage is unavailable. */}
  menuState();
};
wideWindow.addEventListener('change',restoreMenu);
$('account-theme').onclick=()=>theme(document.documentElement.dataset.theme==='dark'?'light':'dark');
$('account-controls').addEventListener('click',e=>{
  if(e.target.closest('#pw-btn,#out'))closeHeaderMenu();
});

const desktopVersion=window.inventoryDesktopVersion;
const canViewPrices=()=>me?.role==='admin'||!!me?.view_prices;
function start(){
  $('price-head').hidden=!canViewPrices();
  restoreWidths();
  if(sort==='unit_price'&&!canViewPrices()){sort='bin';dir='asc';sortUI();}
  $('stock-scroll').classList.toggle('with-prices',canViewPrices());
  $('db-prices').hidden=me.role!=='admin'||!!me.scope;
  const server=me.server_version||'cũ';
  const mismatch=!!window.chrome?.webview&&desktopVersion!==server;
  $('build-info').textContent='Máy chủ '+server+(window.chrome?.webview?' · Desktop '+(desktopVersion||'cũ'):'')+(mismatch?' · Khác phiên bản, hãy cập nhật cả Máy chính và máy trạm.':'');
  $('build-info').classList.toggle('mismatch',mismatch);
  $('history-mode').value='mine';
  $('history-access').hidden=!me.view_all_requests;
  $('history-title').textContent='Lịch sử yêu cầu của tôi';
  $('own-requests').textContent=me.view_all_requests?'Lịch sử yêu cầu':'Phiếu của tôi';
  $('unread-count').hidden=true;
  renderHeaderAccount(me);
  $('scope-label').textContent=me.scope?'Phạm vi '+me.scope:'';
  $('import-scope').textContent=(me.scope?'Phạm vi bin: '+me.scope+'. ':'Toàn kho. ')+'Dòng vắng trong file được đưa về 0 trong phạm vi nhập.';
  const keeper=me.material_requests&&me.role==='keeper';
  const openInbox=keeper&&(pushOpenInbox||new URLSearchParams(location.search).get('view')==='inbox');
  pushOpenInbox=false;
  show('app');restoreMenu();restorePane();ops.start();extras.start();switchTab(openInbox?'inbox':'st');
  $('push-toggle').hidden=!keeper;
  if(keeper)refreshPushSettings();
  $('request-log').hidden=!me.material_requests||me.role!=='admin'||!!me.scope;
  if(me.material_requests)startRequestUpdates();
  startLx02Watch();
  clearInterval(resetTimer);
  if(me.role==='admin'&&!me.scope&&me.password_requests){
    loadPending();
    resetTimer=setInterval(()=>{if(!document.hidden)loadPending();},20000);
  }
}
function setMobileDisclosure(button,expanded){
  button.setAttribute('aria-expanded',String(expanded));
  $(button.getAttribute('aria-controls')).toggleAttribute('data-expanded',expanded);
}
for(const button of document.querySelectorAll('.mobile-disclosure')){
  button.onclick=()=>setMobileDisclosure(button,button.getAttribute('aria-expanded')!=='true');
}
function switchTab(t){
  const b=$('nav').querySelector('[data-t="'+t+'"]');if(!b||(b.hidden&&!(t==='requests'&&me?.material_requests)))return;
  closeHeaderMenu(true);
  tabId=t;
  // Staff may open their own request history from the inbox.
  const current=b.hidden?$('nav').querySelector('[data-t=inbox]'):b;
  for(const item of $('nav').querySelectorAll('[data-t]')){
    item.classList.toggle('active',item===current);
    if(item===current)item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  for(const id of ['st','usage','set','database','us','audit','requests','inbox','searches','report'])$(id).hidden=id!==t;
  $('app').dataset.tab=t;$('bar-title').textContent=b.title;
  menuState();placeCart();ops.tabChanged();
  if(t==='inbox')notice.hidden=true;
  if(t==='searches'){
    lastRecordedSearch='';
    showSearchHistory();
  }
  if(t==='requests'||t==='inbox') refreshRequests(t);
  if(t==='st')load();
  if(t==='usage'&&usageParams)loadUsage();
  if(t==='set'){
    for(const card of $('set').querySelectorAll('[data-source-card]'))card.hidden=!!me.scope||!['admin','keeper'].includes(me.role);
    refreshImport();
  }
  if(t==='database')loadDatabase();
  if(t==='report')extras.loadReport();
  if(t==='us'){loadUsers();loadPending();}
  if(t==='audit')loadAudit();
}
$('nav').onclick=e=>{const b=e.target.closest('button[data-t]');if(b)switchTab(b.dataset.t);};
// Keep the login form independent of the optional 3D module.
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let loginScene=null,sceneRevision=0;
async function syncLoginScene(){
  const revision=++sceneRevision;
  if($('login').hidden||reducedMotion.matches){
    loginScene?.remove();
    loginScene=null;
    return;
  }
  if(loginScene||!window.WebGL2RenderingContext)return;
  try{
    const scene=await import('/login-3d.js');
    if(revision===sceneRevision)loginScene=scene.mount($('login-model'),$('login-motion'));
  }catch{
    // The local warehouse poster remains visible when the renderer is unavailable.
  }
}
const pause=ms=>new Promise(done=>setTimeout(done,ms));
function resetLogin(){
  $('login-form').hidden=false;$('login-done').hidden=true;
  $('l-go').firstElementChild.textContent='Đăng nhập';
  loginScene?.launch(false);
}
// The camera moves into the warehouse while the workspace gets ready.
async function greet(user){
  if(reducedMotion.matches||document.hidden)return;
  $('login-hello').textContent='Chào '+(user.name.trim()||user.id);
  $('login-form').hidden=true;$('login-done').hidden=false;
  loginScene?.launch(true);
  await pause(1100);
}
reducedMotion.addEventListener('change',syncLoginScene);

const loginIdKey='lx02-remembered-login';
function restoreLoginId(){
  let id='';
  try{id=localStorage.getItem(loginIdKey)||'';}catch{}
  $('l-id').value=id;
  $('l-remember').checked=Boolean(id);
}
$('l-remember').onchange=()=>{
  if(!$('l-remember').checked){try{localStorage.removeItem(loginIdKey);}catch{}}
};
$('show-password').onclick=()=>{
  const reveal=$('l-pw').type==='password';
  $('l-pw').type=reveal?'text':'password';
  $('show-password').setAttribute('aria-pressed',String(reveal));
  $('show-password').setAttribute('aria-label',reveal?'Ẩn mật khẩu':'Hiện mật khẩu');
  $('show-password').textContent=reveal?'Ẩn':'Hiện';
};
$('forgot').onclick=()=>{
  $('forgot-id').value=$('l-id').value.trim();message('forgot-msg');
  $('forgot-dialog').showModal();$('forgot-id').focus();
};
$('forgot-form').onsubmit=e=>{
  e.preventDefault();
  const id=$('forgot-id').value.trim();
  if(!/^[a-z0-9._-]{2,32}$/i.test(id))return message('forgot-msg','Kiểm tra lại ID tài khoản.');
  busy($('forgot-send'),async()=>{
    try{
      await send('/api/password-request',{id});
      $('forgot-dialog').close();$('l-id').value=id;$('l-pw').value='';
      message('l-msg','Nếu ID đang hoạt động, yêu cầu sẽ hiển thị cho quản trị viên. Vui lòng chờ xác minh.',true);
    }catch(err){message('forgot-msg',err.message);}
  });
};
$('login-form').onsubmit=e=>{e.preventDefault();busy($('l-go'),async()=>{
  const id=$('l-id').value.trim();
  message('l-msg');
  $('l-go').firstElementChild.textContent='Đang mở kho…';
  try{
    await send('/api/login',{id,password:$('l-pw').value,remember:$('l-remember-session').checked});
    if($('l-remember').checked){try{localStorage.setItem(loginIdKey,id);}catch{}}
    $('l-pw').value='';await boot(true);
  }catch(err){message('l-msg',err.message);}
  finally{$('l-go').firstElementChild.textContent='Đăng nhập';}
});};
async function logout(){
  const subscription=await currentPushSubscription().catch(()=>null);
  try{await send('/api/logout',{pushEndpoint:subscription?.endpoint});}catch(e){message('l-msg','Không thể xác nhận đăng xuất máy chủ: '+e.message);}
  if(subscription)await subscription.unsubscribe().catch(()=>{});
  clearSession();show('login');
}
$('out').onclick=$('p-out').onclick=logout;
$('pw-btn').onclick=()=>{$('p-x').hidden=false;$('p-out').hidden=true;$('p-note').hidden=true;message('p-msg');show('pw');};
$('p-x').onclick=()=>{$('p-old').value=$('p-new').value=$('p-confirm').value='';show('app');};
function updatePasswordRules(){
  const password=$('p-new').value;
  const rules={
    length:[...password].length>=8&&new TextEncoder().encode(password).length<=72,
    uppercase:/\p{Uppercase}/u.test(password),
    number:/[0-9]/.test(password),
    special:[...password].some(char=>char>='!'&&char<='~'&&!/[a-z0-9]/i.test(char)),
  };
  for(const line of $('password-rules').children){
    const met=rules[line.dataset.rule];
    line.toggleAttribute('data-met',met);
    line.querySelector('span').textContent=met?'✓':'○';
    line.querySelector('small').textContent=met?'Đạt':'Chưa đạt';
  }
  return Object.values(rules).every(Boolean);
}
$('p-new').addEventListener('input',updatePasswordRules);
$('pw-form').onsubmit=e=>{e.preventDefault();busy($('p-go'),async()=>{
  if(!updatePasswordRules())return message('p-msg','Hãy đáp ứng các yêu cầu bên dưới ô mật khẩu mới.');
  if($('p-new').value!==$('p-confirm').value)return message('p-msg','Mật khẩu xác nhận không khớp.');
  try{await send('/api/password',{old:$('p-old').value,new:$('p-new').value});$('p-old').value=$('p-new').value=$('p-confirm').value='';updatePasswordRules();if(me?.must)await boot();else message('p-msg','Đã đổi mật khẩu. Các phiên khác đã được đăng xuất.',true);}
  catch(err){message('p-msg',err.message);}
});};
const stockFields={
  sap:{label:'Mã SAP',limit:80,header:/^(mã\s*(sap|vật tư)|sap( code)?|material( number)?|matnr)$/i},
  name:{label:'Tên vật tư',limit:200,header:/^(tên(\s*\/\s*mô tả)?( vật tư)?|mô tả( vật tư)?|(material )?description|maktx)$/i},
  part_no:{label:'Mã phụ tùng',limit:200,header:/^(mã phụ tùng|part[ ._-]*(no\.?|number)|manufacturer part number|mpn)$/i},
  equipment:{label:'BM No',limit:80,header:/^(bm[ ._-]*(no\.?|number)|mã máy|equipment( number)?)$/i}
};
const filterIds=[...Object.keys(stockFields),'reorder'];
const searchBox=$('f-search');
const levelNames={above:'Trên điểm đặt hàng lại',equal:'Bằng điểm đặt hàng lại',below:'Dưới điểm đặt hàng lại',zero:'Tồn bằng 0',unset:'Chưa có điểm đặt'};
const reorderLevel=()=>$('level-tabs').querySelector('input:checked').value;
function setReorderLevel(value){$('level-tabs').querySelector('input[value="'+(value in levelNames?value:'')+'"]').checked=true;}
function showLevelCounts(levels){
  for(const input of $('level-tabs').querySelectorAll('input'))
    input.parentElement.querySelector('b').textContent=levels?num(levels[input.value||'all']):'';
}
const searchMode=()=>$('search-modes').querySelector('input:checked').value;
// Older history entries may contain more than one filter. Keep every
// additional condition visible and removable when replaying those entries.
let restoredFilters={};
function showRestored(){
  const box=$('restored-filters');
  box.replaceChildren();
  for(const [key,value] of Object.entries(restoredFilters)){
    const chip=document.createElement('button');
    chip.type='button';chip.className='compact';
    const caption=stockFields[key].label+' · '+value.replace(/[\n\r\t]+/g,', ');
    chip.textContent=caption+' ×';chip.title='Bỏ bộ lọc '+caption;
    chip.onclick=()=>{delete restoredFilters[key];showRestored();page=1;load();};
    box.append(chip);
  }
  box.hidden=!box.children.length;
}
function setSearch(mode,value,exact=false,extra={}){
  $('search-modes').querySelector('input[value="'+mode+'"]').checked=true;
  const label=stockFields[mode].label;
  $('search-label').textContent=label;
  $('exact-option').style.visibility=mode==='sap'?'':'hidden';
  $('f-exact').checked=mode==='sap'&&exact;
  searchBox.placeholder='Nhập '+(mode==='equipment'?label:label[0].toLowerCase()+label.slice(1))+' hoặc dán cột Excel';
  searchBox.value=value;searchBox.scrollTop=0;
  restoredFilters=extra;showRestored();updateListCounts();
}
$('search-modes').onchange=()=>{
  setSearch(searchMode(),searchBox.value);
  page=1;load();
};
function updateListCounts(){
  const sap=searchMode()==='sap';
  const parts=searchBox.value.split(sap?/[,;\s]+/:/[\r\n\t]+/).map(v=>v.trim()).filter(Boolean);
  const count=new Set(parts.map(v=>sap?v:v.toLowerCase())).size;
  $('search-count').textContent=count>1?num(count)+' mã':'';
  searchBox.classList.toggle('has-list',parts.length>1);
}
const starredOnly=()=>$('star-filter').getAttribute('aria-pressed')==='true';
const setStarredOnly=on=>$('star-filter').setAttribute('aria-pressed',String(on));
function query(){
  return new URLSearchParams({...restoredFilters,...(starredOnly()?{starred:'1'}:{}),[searchMode()]:searchBox.value,
    reorder:reorderLevel(),exact:$('f-exact').checked?'1':'0',sort,dir,size:$('size').value});
}
function clearFilters(doLoad=true){
  setSearch('sap','');setReorderLevel('');setStarredOnly(false);page=1;if(doLoad)load();
}
$('clear').onclick=()=>clearFilters();
function sortUI(){
  $('thead').querySelectorAll('th[data-s]').forEach(th=>{const selected=th.dataset.s===sort;th.setAttribute('aria-sort',selected?(dir==='asc'?'ascending':'descending'):'none');th.querySelector('i').textContent=selected?(dir==='asc'?'▲':'▼'):'↕';});
}
$('thead').onclick=e=>{const b=e.target.closest('button[data-s]');if(!b)return;dir=sort===b.dataset.s&&dir==='asc'?'desc':'asc';sort=b.dataset.s;page=1;sortUI();load();};
function empty(cols,label){return '<tr><td colspan="'+cols+'" class="empty">'+esc(label)+'</td></tr>';}
function stockLevel(row){
  if(row.qty===0)return 'zero';
  if(!Number.isFinite(row.qty)||!Number.isFinite(row.reorder_point))return '';
  if(row.qty===row.reorder_point)return 'equal';
  return row.qty>row.reorder_point?'above':'below';
}
// Send large lists in a JSON body to avoid the browser URL limit.
const longStockQuery=q=>q.toString().length>6000;
function refreshExports(valid){
  const q=query(),a=$('xlsx');
  updateListCounts();
  a.href=longStockQuery(q)?'#':'/api/stock.xlsx?'+q;
  a.setAttribute('aria-disabled',String(!valid));a.classList.toggle('disabled-link',!valid);
}
$('xlsx').onclick=async e=>{
  const a=$('xlsx'),q=query();
  if(a.getAttribute('aria-disabled')==='true'||a.hasAttribute('aria-busy'))return e.preventDefault();
  if(!longStockQuery(q))return;
  e.preventDefault();
  const url='/api/stock.xlsx',user=me;
  a.setAttribute('aria-busy','true');
  try{
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-LX02-Request':'1'},
      body:JSON.stringify(Object.fromEntries(q))});
    if(me!==user)return;
    if(!response.ok)apiResult(url,response.status,await response.json().catch(()=>({})));
    const file=await response.blob();
    if(me!==user)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(file);link.download='lx02.xlsx';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  }catch(err){if(me===user)message('stock-msg',err.message);}
  finally{a.removeAttribute('aria-busy');}
};
function invalidateStock(){
  ops.hideQuick();
  requestId++;
  closeMaterialMenu();
  stockScroller.setAttribute('aria-busy','true');
  $('rows').inert=$('inspector').inert=true;
  $('pg').textContent=$('range').textContent=$('matches').textContent=$('jump').value='';
  $('jump').removeAttribute('max');
  refreshExports(false);
  for(const id of ['first','prev','next','last-page','jump-go','jump'])$(id).disabled=true;
}
const stockScroller=$('stock-scroll');
// Record column sizes per account and visible layout. With a fixed table,
// locking the other widths prevents a drag from resizing unrelated columns.
function stockColumns(){
  const table=stockScroller.querySelector('table'),reset=$('reset-widths');
  const minimum={bin:64,material:106,descr:92,part_no:82,qty:52,uom:58,unit_price:86};
  const headers=Array.from($('thead').querySelectorAll('th')).filter(th=>th.dataset.s in minimum);
  const visible=()=>headers.filter(th=>!th.hidden);
  const key=()=>JSON.stringify(['stock-widths-v1',me.id,visible().map(th=>th.dataset.s)]);
  const snapshot=()=>Object.fromEntries(visible().map(th=>[th.dataset.s,th.getBoundingClientRect().width]));
  const clamp=(field,width)=>Math.max(minimum[field],Math.min(width,1200));
  function apply(widths){
    let total=0;
    for(const th of headers){
      const field=th.dataset.s;
      const width=widths&&!th.hidden?clamp(field,widths[field]):0;
      th.style.width=width?width+'px':'';
      if(width)total+=width;
    }
    table.style.width=total?total+'px':'';
    table.style.minWidth=total?total+'px':'';
    reset.hidden=!total;
  }
  function save(widths){
    try{
      if(widths)localStorage.setItem(key(),JSON.stringify(widths));
      else localStorage.removeItem(key());
    }catch{/* Column resizing still works when local storage is unavailable. */}
  }
  reset.onclick=()=>{apply(null);save(null);stockScroller.scrollLeft=0;};
  for(const th of headers){
    const field=th.dataset.s,handle=document.createElement('span');
    handle.className='stock-grip';handle.tabIndex=0;
    handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');
    handle.setAttribute('aria-label','Độ rộng cột '+th.querySelector('button').textContent.trim());
    handle.setAttribute('aria-valuemin',minimum[field]);handle.setAttribute('aria-valuemax',1200);
    handle.title='Kéo để chỉnh độ rộng hoặc dùng phím ← →';
    th.append(handle);
    const update=()=>handle.setAttribute('aria-valuenow',Math.round(th.getBoundingClientRect().width));
    handle.onfocus=update;
    let drag;
    handle.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,start:snapshot(),user:me};
      handle.classList.add('dragging');
    };
    handle.onpointermove=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const width=clamp(field,drag.start[field]+e.clientX-drag.x);
      drag.widths={...drag.start,[field]:width};
      apply(drag.widths);update();
    };
    handle.onlostpointercapture=()=>{
      if(drag?.widths&&me&&drag.user===me)save(drag.widths);
      drag=null;handle.classList.remove('dragging');
    };
    handle.onkeydown=e=>{
      if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
      e.preventDefault();e.stopPropagation();
      const widths=snapshot();
      widths[field]=clamp(field,widths[field]+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?32:8));
      apply(widths);save(widths);update();
    };
  }
  return ()=>{
    apply(null);
    try{
      const widths=JSON.parse(localStorage.getItem(key()));
      if(widths&&visible().every(th=>Number.isFinite(widths[th.dataset.s])))apply(widths);
    }catch{/* Ignore invalid saved preferences. */}
  };
}
const restoreWidths=stockColumns();
let previousStockTop=0,scrollIntent=null;
async function load(startAtBottom=false,focusRow=false){
  if(!me)return;
  clearTimeout(timer);
  invalidateStock();
  const seq=requestId;
  message('stock-msg','Đang tải dữ liệu…',true);
  try{
    const q=query();q.set('page',page);q.set('view','lookup');
    const d=longStockQuery(q)?await send('/api/stock',Object.fromEntries(q)):await api('/api/stock?'+q);
    if(seq!==requestId)return;
    if(me.material_requests) recordSearch(q);
    closeMaterialMenu();rows=d.rows;page=d.page;pages=d.pages;
    $('rows').innerHTML=rows.map((r,i)=>{
      const level=stockLevel(r);
      const levelAttrs=level?' data-stock-level="'+level+'" aria-describedby="stock-level-'+level+'"':'';
      return '<tr data-index="'+i+'"><td><span class="bin">'+esc(r.bin)+'</span></td>'+
        '<td class="sap-cell"><button type="button" class="compact stock-code code" data-stock-detail'+
        (me.material_requests?' title="Nhấp đúp hoặc nhấn Enter để yêu cầu vật tư" aria-haspopup="dialog"':'')+levelAttrs+'>'+esc(r.material||'—')+'</button></td>'+
        '<td class="stock-description">'+esc(r.descr||'—')+'</td><td class="stock-part">'+esc(r.part_no||'—')+'</td>'+
        '<td class="num stock-qty">'+num(r.qty)+'</td>'+
        '<td class="stock-uom">'+esc(r.uom||'—')+'</td><td class="planning-col">'+esc(r.order_type||'—')+'</td>'+
        '<td class="planning-col num">'+optionalQty(r.reorder_point)+'</td>'+
        '<td class="planning-col num">'+optionalQty(r.min_lot_size)+'</td>'+
        '<td class="machine-cell">'+machineCell(r,i)+'</td>'+
        (canViewPrices()?'<td class="num stock-price">'+optionalQty(r.unit_price)+'</td>':'')+'</tr>';
    }).join('')||empty(canViewPrices()?7:6,'Không có vật tư khớp bộ lọc.');
    extras.drawMarks();
    if(rows.length)selectStockRow(startAtBottom?$('rows').lastElementChild:$('rows').firstElementChild);
    else clearItem();
    $('pg').textContent=num(page)+' / '+num(pages);$('jump').max=pages;$('jump').value='';
    $('first').disabled=$('prev').disabled=page<=1;$('next').disabled=$('last-page').disabled=page>=pages;
    $('jump').disabled=$('jump-go').disabled=!rows.length;
    $('range').textContent=d.sum.n?num((page-1)*d.size+1)+'–'+num(Math.min(page*d.size,d.sum.n))+' / '+num(d.sum.n)+' dòng':'0 dòng';
    $('matches').textContent=num(d.sum.n)+' kết quả';
    showLevelCounts(d.levels);
    message('stock-msg');refreshExports(true);ops.stock(d);
    // Restore the correct edge after the busy message and pagination have resized the table.
    stockScroller.scrollTop=startAtBottom?stockScroller.scrollHeight:0;
    previousStockTop=stockScroller.scrollTop;
  }catch(err){
    if(seq!==requestId)return;
    clearItem();message('stock-msg',err.message);$('rows').innerHTML=empty(canViewPrices()?7:6,'Không thể tải kết quả. Hãy thử làm mới.');rows=[];$('matches').textContent='';$('range').textContent='';
  }finally{
    if(seq===requestId){
      scrollIntent=null;
      stockScroller.removeAttribute('aria-busy');
      $('rows').inert=$('inspector').inert=false;
      if(focusRow&&tabId==='st'&&document.activeElement===stockScroller)
        $('rows').querySelector('.menu-target .stock-code')?.focus({preventScroll:true});
    }
  }
}
let timer;
searchBox.oninput=()=>{
  clearTimeout(timer);page=1;invalidateStock();timer=setTimeout(()=>load(),280);
};
$('level-tabs').onchange=$('f-exact').onchange=$('size').onchange=()=>{clearTimeout(timer);page=1;load();};
$('refresh').onclick=()=>load();
function go(p,startAtBottom=false,focusRow=false){
  if(!Number.isInteger(p)||p<1||p>pages){message('stock-msg','Nhập số trang từ 1 đến '+pages+'.');return;}
  page=p;load(startAtBottom,focusRow);
}
$('first').onclick=()=>go(1);$('prev').onclick=()=>go(page-1);$('next').onclick=()=>go(page+1);$('last-page').onclick=()=>go(pages);$('jump-go').onclick=()=>go(Number($('jump').value));$('jump').onkeydown=e=>{if(e.key==='Enter')$('jump-go').click();};
let detailRequest=0;
async function openDetail(i){
  const row=rows[i];if(!row)return;
  detail=row;
  const seq=++detailRequest,dialog=$('detail-dialog');
  $('detail-title').textContent=row.material;message('detail-msg');
  $('copy-part-no').disabled=!row.part_no;
  const stockInfo=[
    ['Vị trí Bin',row.bin],['Số lượng',num(row.qty)+' '+(row.uom||'')],
    ['BM No',row.machines?.length?row.machines.join(', ')+(row.machineCount>row.machines.length?' +'+(row.machineCount-row.machines.length):''):'—']
  ];
  const planningInfo=[
    ['Kiểu đặt hàng',row.order_type],
    ['Điểm đặt hàng lại',optionalQty(row.reorder_point)],['Lô đặt hàng tối thiểu',optionalQty(row.min_lot_size)]
  ];
  const section=(title,fields)=>'<section class="detail-section"><h3>'+title+'</h3><dl class="detail-facts">'+
    fields.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+esc(value||'—')+'</dd></div>').join('')+
    '</dl></section>';
  $('detail-body').innerHTML='<div class="detail-identity">'+
    (row.descr?'<p class="detail-description">'+esc(row.descr)+'</p>':'')+
    '<dl class="detail-part"><dt>Mã phụ tùng</dt><dd>'+esc(row.part_no||'—')+'</dd></dl></div>'+
    '<dl class="detail-dates" aria-label="Giao dịch gần nhất từ lịch sử SAP"><div><dt>Ngày nhập gần nhất</dt><dd id="detail-last-in">…</dd></div>'+
    '<div><dt>Ngày xuất gần nhất</dt><dd id="detail-last-out">…</dd></div></dl>'+
    section('Thông tin tồn kho',stockInfo)+section('Thông số đặt hàng',planningInfo);
  dialog.showModal();
  const current=()=>seq===detailRequest && detail===row && dialog.open;
  try{
    const dates=await api('/api/usage/latest-dates?'+new URLSearchParams({material:row.material}));
    if(!current())return;
    $('detail-last-in').textContent=dateVN(dates.last_in);
    $('detail-last-out').textContent=dateVN(dates.last_out);
  }catch(err){
    if(!current())return;
    $('detail-last-in').textContent='—';
    $('detail-last-out').textContent='—';
    message('detail-msg','Không tải được ngày nhập/xuất. '+err.message);
  }
}
$('rows').onclick=e=>{
  const tr=e.target.closest('tr[data-index]');
  if(!tr)return;
  selectStockRow(tr);
  if(!e.target.closest('button')){
    tr.focus({preventScroll:true});
    if(sheetLayout.matches)openItemSheet();
  }
  const row=rows[Number(tr.dataset.index)];
  if(!row)return;
  // Pointer clicks select the row. Keyboard activation of the SAP button opens the request.
  if(e.detail===0&&e.target.closest('[data-stock-detail]')&&me?.material_requests)quantityDialog(row,false);
  if(e.target.closest('[data-usage]'))showUsage(row.material);
};
$('rows').ondblclick=e=>{
  const tr=e.target.closest('tr[data-index]');
  if(!tr)return;
  const row=rows[Number(tr.dataset.index)];
  if(row&&me?.material_requests&&e.target.closest('.sap-cell'))quantityDialog(row,false);
};
// Below this width the item details cover the list instead of sitting beside it.
const sheetLayout=matchMedia('(max-width: 980px)');
function openItemSheet(){inspector.classList.add('open');$('hide-inspector').focus({preventScroll:true});}
function closeItemSheet(){
  if(!inspector.classList.contains('open'))return false;
  inspector.classList.remove('open');
  $('rows').querySelector('.menu-target')?.focus({preventScroll:true});
  return true;
}
sheetLayout.addEventListener('change',()=>inspector.classList.remove('open'));
let copyTimer;
async function copy(v,fromMenu=false){
  const s=String(v??'');
  if(!s.trim())return;
  let ok=false;
  try{
    if(window.isSecureContext&&navigator.clipboard){
      await navigator.clipboard.writeText(s);ok=true;
    }
  }catch{/* Fall back to selection copying, also available on HTTP warehouse clients. */}
  if(!ok){
    const previous=document.activeElement,el=document.createElement('textarea');
    el.value=s;el.className='sr-only';el.readOnly=true;
    (fromMenu?document.body:$('detail-dialog')).appendChild(el);
    try{el.focus({preventScroll:true});el.select();ok=document.execCommand('copy');}
    catch{ok=false;}
    finally{el.remove();previous?.focus({preventScroll:true});}
  }
  const text=ok?'Đã sao chép: '+s:'Không thể sao chép tự động. Hãy chọn và sao chép nội dung.';
  if(!fromMenu){message('detail-msg',text,ok);return;}
  clearTimeout(copyTimer);
  message('copy-status',text,ok);
  copyTimer=setTimeout(()=>message('copy-status'),2400);
}
$('copy-material').onclick=()=>copy(detail?.material);$('copy-part-no').onclick=()=>{if(detail?.part_no)copy(detail.part_no);};$('detail-usage').onclick=()=>{if(!detail)return;const code=detail.material;$('detail-dialog').close();showUsage(code);};
document.addEventListener('click',e=>{const b=e.target.closest('[data-close]');if(b)$(b.dataset.close).close();});

function errorRows(err){
  return err.details?.errors?.length?'<ul class="error-list">'+err.details.errors.map(x=>'<li>Dòng '+esc(x.line)+': '+esc(x.msg)+'</li>').join('')+'</ul>':'';
}
function uploadImport(url,files,fields,progress){
  return new Promise((resolve,reject)=>{
    const request=new XMLHttpRequest();
    request.open('POST',url);
    request.responseType='json';
    request.setRequestHeader('X-LX02-Request','1');
    request.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.floor(e.loaded/e.total*100));};
    request.upload.onload=()=>progress(null);
    request.onload=()=>{
      try{resolve(apiResult(url,request.status,request.response));}catch(error){reject(error);}
    };
    request.onerror=request.onabort=()=>reject(Error('Không thể hoàn tất tải file lên.'));
    request.send(formUpload(files,fields).body);
  });
}
function bindImport(prefix,fileId,url,source){
  const input=$(fileId),button=$(prefix+'go'),msgId=prefix+'msg',errorsId=prefix+'errors';
  const progress=$(prefix+'progress'),stage=$(prefix+'stage');
  function showProgress(value,label){
    if(value==null)progress.removeAttribute('value');else progress.value=value;
    stage.textContent=label;
  }
  input.onchange=()=>{
    button.disabled=!input.files.length;message(msgId);$(errorsId).replaceChildren();
    showProgress(0,input.files.length?'Đã chọn '+input.files.length+' tệp':'Chờ chọn file');
  };
  button.onclick=async()=>{
    const files=Array.from(input.files),user=me;
    if(!files.length||button.disabled||!user)return;
    const filename=files.map(file=>file.name).join(' · ');
    input.disabled=button.disabled=true;message(msgId);$(errorsId).replaceChildren();
    const upload=(path,fields)=>{
      showProgress(0,'Đang gửi file');
      return uploadImport(path,files,fields,value=>{
        if(user===me)showProgress(value,value==null?'Máy chủ đang xử lý':'Đang gửi file · '+value+'%');
      });
    };
    try{
      let fields={mode:'direct'};
      if(source==='stock'||!user.material_requests){
        const check=await upload(url+'/preview',{});
        if(user!==me)return;
        if(source==='stock'&&check.zeroed>0&&!confirm('Có '+num(check.zeroed)+' dòng tồn sẽ về 0 trong '+num(check.current)+' dòng hiện có. Đã chọn đủ dữ liệu cho phạm vi nhập và tiếp tục lưu?')){
          showProgress(0,'Đã hủy');message(msgId,'Chưa ghi dữ liệu LX02.');return;
        }
        fields={digest:check.digest,revision:check.revision,scopeToken:check.scopeToken||''};
      }
      if(user!==me)return;
      const result=await upload(url,fields);
      if(user!==me)return;
      input.value='';input.onchange();showProgress(100,'Hoàn tất');
      if(source==='prices'&&result.added==null){
        message(msgId,'Đã lưu phiên #'+num(result.batch)+' · '+num(result.rows)+' dòng giá',true);
      }else message(msgId,'Đã lưu phiên #'+num(result.batch)+' · '+num(result.added)+' mới · '+num(result.updated)+' cập nhật · '+num(result.unchanged)+' không đổi'+(result.zeroed!=null?' · '+num(result.zeroed)+' về 0':'')+(result.errorCount?' · Bỏ qua '+num(result.errorCount)+' dòng lỗi':''),true);
      $(errorsId).innerHTML=(result.warnings||[]).map(w=>'<p class="muted">'+esc(w)+'</p>').join('')
        +(result.errors?.length?'<details><summary>Xem các dòng lỗi được ghi nhận (tối đa 30)</summary>'+errorRows({details:result})+'</details>':'');
      if(source==='stock'){page=1;checkLx02();}
      refreshImport();
    }catch(err){
      if(user===me){
        showProgress(0,'Nhập thất bại');message(msgId,err.message);$(errorsId).innerHTML=errorRows(err);
        importFailures.unshift({at:new Date().toISOString(),source,file:filename,error:err.message});
        importFailures.length=Math.min(importFailures.length,20);
        loadImportLog();
      }
    }
    finally{input.disabled=false;button.disabled=!input.files.length;}
  };
}
bindImport('im-','im-f','/api/import','stock');
$('import-all').onclick=()=>{
  const buttons=$('set').querySelectorAll('.import-task:not([hidden]) .import-controls button:enabled');
  if(!buttons.length){message('sources-msg','Chọn ít nhất một tệp trước khi nhập.');return;}
  message('sources-msg');
  for(const button of buttons)button.click();
};
let requestLog=false,logVersion=0,logPage=1,logTimer;
const logForm=$('log-search');
function logSnapshot(raw){
  if(!raw)return null;
  try{
    const value=JSON.parse(raw);
    if(value && typeof value==='object' && !Array.isArray(value))return value;
  }catch{}
  return {invalid:true};
}
function changeDetails(row){
  const before=logSnapshot(row.previous),after=logSnapshot(row.current);
  const fields=[
    ['Mã SAP',s=>s.material],['Bin',s=>s.bin],['Chủ phiếu',s=>s.owner],
    ['Số lượng',s=>s.qty==null?'':[num(s.qty),s.unit].filter(Boolean).join(' ')],
    ['Hình thức',s=>s.type==='loan'?'Mượn':s.type==='receive'?'Nhận':s.type],
    ['Trạng thái',s=>s.status],['Transfer',s=>s.transfer==null?'':Number(s.transfer)?'Đã transfer':'Chưa transfer'],
    ['Người xác nhận transfer',s=>s.verified_by],['Ghi chú',s=>s.note]
  ];
  const values=s=>fields.map(([,get])=>s&&!s.invalid?String(get(s)??''):'');
  const left=values(before),right=values(after);
  const changed=left.map((v,i)=>v!==right[i]);
  const summary=(s,items)=>s?.invalid?'Không đọc được dữ liệu':items.map((v,i)=>
    changed[i]?fields[i][0]+': '+(v||'—'):'').filter(Boolean).join(' · ');
  const context=left.map((v,i)=>v&&!changed[i]?fields[i][0]+': '+v:'').filter(Boolean).join(' · ');
  const line=(kind,title,detail)=>'<div class="delta '+kind+'"><b>'+title+'</b><span>'+esc(detail)+'</span></div>';
  let html=context?'<div class="log-context">'+esc(context)+'</div>':'';
  if(before&&after&&!before.invalid&&!after.invalid&&!changed.some(Boolean)){
    html+='<div class="log-context">Không đổi nội dung phiếu.</div>';
  }else if(before&&after){
    html+=line('old','Trước',summary(before,left)||'Không đổi');
    html+=line('new','Sau',summary(after,right)||'Không đổi');
  }else if(after)html+=line('new','Tạo mới',summary(after,right)||'—');
  else if(before)html+=line('old','Đã xóa',summary(before,left)||'—');
  else html+='Không có dữ liệu chi tiết.';
  if(row.reason)html+='<div class="log-context">Ghi chú · '+esc(row.reason)+'</div>';
  return html;
}
function renderLogRow(r){
  const time='<td class="log-time">'+esc(stamp(r.at))+'</td>';
  if(!requestLog)return '<tr>'+time+'<td class="code">'+esc(r.uid)+'</td><td><span class="pill neutral">'+esc(r.action)+'</span></td><td>'+esc(r.target||'—')+'</td></tr>';
  const tone=['Xóa','Hủy'].includes(r.operation)?'negative':['Sửa','Chưa transfer'].includes(r.operation)?'edit':'positive';
  return '<tr>'+time+'<td><strong>#'+esc(r.request_id)+'</strong><span class="log-op '+tone+'">'+esc(r.operation)+'</span></td><td class="code">'+esc(r.actor)+'</td><td>'+changeDetails(r)+'</td></tr>';
}
async function loadAudit(page=1){
  clearTimeout(logTimer);
  const version=++logVersion,user=me;
  if(user?.role!=='admin'||user.scope||(requestLog&&$('request-log').hidden))return;
  const body=$(requestLog?'log-results':'audit-rows');
  const params=new URLSearchParams(new FormData(logForm));
  params.set('page',String(page));
  $('log-pages').hidden=true;
  body.replaceChildren();
  if(!logForm.checkValidity()||($('log-to').value&&$('log-from').value>$('log-to').value)){
    $('audit-msg').textContent=logForm.checkValidity()?'Từ ngày phải trước hoặc bằng Đến ngày.':'Kiểm tra lại ngày và ID yêu cầu.';
    return;
  }
  $('audit-msg').textContent='Đang tải…';
  try{
    const data=await api((requestLog?'/api/request-events?':'/api/audit?')+params);
    if(version!==logVersion||user!==me)return;
    const select=$('log-action'),selected=select.value;
    const choices=new Set(data.actions.map(a=>a.label));
    if(selected)choices.add(selected);
    select.replaceChildren(new Option('Tất cả thao tác',''),...Array.from(choices,label=>new Option(label,label)));
    select.value=selected;
    body.innerHTML=data.rows.map(renderLogRow).join('')||empty(4,'Không có hoạt động phù hợp.');
    body.closest('.table-scroll').scrollTop=0;
    logPage=data.page;
    $('log-range').textContent=data.total?num((logPage-1)*data.size+1)+'–'+num((logPage-1)*data.size+data.rows.length)+' / '+num(data.total)+' bản ghi':'0 bản ghi';
    $('log-page').textContent=logPage+' / '+data.pages;
    $('log-prev').disabled=logPage<=1;
    $('log-next').disabled=logPage>=data.pages;
    $('log-pages').hidden=false;
    $('audit-msg').textContent='';
  }catch(error){
    if(version===logVersion&&user===me)$('audit-msg').textContent=error.message;
  }
}
function setLogMode(requests){
  requestLog=requests;
  $('audit-activity').setAttribute('aria-pressed',String(!requests));
  $('request-log').setAttribute('aria-pressed',String(requests));
  $('audit-scroll').hidden=requests;
  $('log-table').hidden=!requests;
  for(const label of logForm.querySelectorAll('.log-request-only')){
    label.hidden=!requests;
    label.querySelector('select,input').disabled=!requests;
  }
  $('log-term-title').textContent=requests?'Mã SAP hoặc Bin':'Đối tượng';
  $('log-term').placeholder=requests?'Mã SAP, Bin…':'ID, mã SAP, Bin…';
  $('log-action').replaceChildren(new Option('Tất cả thao tác',''));
  $('log-term').value=$('log-id').value=$('log-status').value='';
  $('audit-rows').replaceChildren();
  $('log-results').replaceChildren();
}
$('audit-activity').onclick=()=>{if(requestLog){setLogMode(false);loadAudit();}};
$('request-log').onclick=()=>{if(!$('request-log').hidden&&!requestLog){setLogMode(true);loadAudit();}};
$('audit-refresh').onclick=()=>loadAudit();
$('log-prev').onclick=()=>loadAudit(logPage-1);
$('log-next').onclick=()=>loadAudit(logPage+1);
$('log-clear').onclick=()=>{logForm.reset();loadAudit();};
logForm.onsubmit=e=>{e.preventDefault();loadAudit();};
logForm.oninput=e=>{
  ++logVersion;
  clearTimeout(logTimer);
  $('log-pages').hidden=true;
  if(e.target.matches('select,input[type=date]'))loadAudit();
  else logTimer=setTimeout(()=>loadAudit(),300);
};
function renderUsers(){
  const keyword=historyFold($('user-search').value.trim());
  const matches=(key,value)=>!$('user-'+key).value||$('user-'+key).value===value;
  const prices=u=>u.role==='admin'||!!u.view_prices;
  const state=u=>!u.active?'locked':u.must?'pending':'active';
  const states={locked:['three','Đã khóa'],pending:['one','Chờ đổi mật khẩu'],active:['fresh','Hoạt động']};
  const list=users.filter(u=>matches('status',state(u))&&matches('role',u.role)
    &&matches('prices',prices(u)?'yes':'no')&&matches('scope',u.scope?'limited':'all')&&matches('history',u.view_all_requests?'all':'own')
    &&(!keyword||[u.id,u.name,u.title,u.scope||'Toàn kho'].some(v=>historyFold(String(v??'')).includes(keyword))));
  $('user-count').textContent=num(list.length)+' / '+num(users.length)+' tài khoản';
  $('history-filter').hidden=!me?.material_requests;
  $('u-body').innerHTML=list.map(u=>{
    const [tone,status]=states[state(u)],id=esc(u.id);
    const history='<small>'+(u.view_all_requests?'Lịch sử của mọi người':'Chỉ phiếu cá nhân')+'</small>'+
      '<small>'+(prices(u)?'Được xem giá':'Không được xem giá')+'</small>';
    return '<tr><td class="code">'+id+'</td><td>'+esc(u.name)+'</td><td>'+esc(u.title||'—')+'</td><td>'+esc(u.scope||'Toàn kho')+'</td>'+
      '<td><span class="pill neutral">'+esc(roles[u.role])+'</span>'+history+'</td><td><span class="age-tag '+tone+'">'+status+'</span></td>'+
      '<td><div class="actions"><button class="compact" data-edit="'+id+'">Sửa</button>'+(u.id===me?.id?'':'<button class="compact" data-reset="'+id+'">Đặt lại MK</button><button type="button" class="compact remove-user" data-remove-user="'+id+'" aria-label="Xóa tài khoản '+id+'">Xóa</button>')+'</div></td></tr>';
  }).join('')||empty(7,'Không có tài khoản phù hợp.');
}
async function loadUsers(){
  try{const uid=me?.id;const d=await api('/api/users');if(me?.id!==uid||me?.role!=='admin')return;users=d;renderUsers();}catch(e){message('u-msg',e.message);}
}
$('user-filters').oninput=renderUsers;
$('user-filters').onsubmit=e=>{e.preventDefault();renderUsers();};
$('user-clear').onclick=()=>{$('user-filters').reset();renderUsers();};
function clearIssued(){
  $('issued-values').value='';
  if($('issued-dialog').open)$('issued-dialog').close();
}
$('issued-dialog').onclose=clearIssued;
window.addEventListener('pagehide',clearIssued);
function showIssued(result){
  if(!result?.issued?.length||me?.role!=='admin')return;
  const box=$('issued-values');
  $('issued-title').textContent=result.issued.every(item=>item.password==='00000000')?'Mật khẩu tạm không hết hạn':'Mật khẩu tạm';
  box.rows=Math.min(12,result.issued.length+1);
  box.value=result.issued.map(item=>item.id+'\t'+item.password).join('\n');
  $('issued-dialog').showModal();
}
function openUser(u){
  editingUser=u||null;$('user-title').textContent=u?'Chỉnh sửa tài khoản':'Thêm tài khoản';$('u-id').value=u?.id||'';$('u-id').readOnly=!!u;
  $('u-name').value=u?.name||'';$('u-title').value=u?.title||'';$('u-role').value=u?.role||'viewer';$('u-active').checked=u?!!u.active:true;
  $('u-history').checked=!!u?.view_all_requests;
  $('u-role').onchange=()=>{
    const admin=$('u-role').value==='admin';
    $('u-prices').disabled=admin;
    $('u-prices').checked=admin||!!u?.view_prices;
  };
  $('u-role').onchange();
  $('u-scope').value=u?.scope||'';
  $('u-all').checked=!!u&&!u.scope;
  $('u-all').disabled=u?.id===me?.id;
  $('u-all').onchange=()=>{
    $('u-scope').disabled=$('u-all').checked||$('u-all').disabled;
    $('u-scope').required=!$('u-scope').disabled;
  };
  $('u-all').onchange();
  $('u-current-scope').hidden=!u;
  $('u-current-scope').textContent=u?.scope?'Phạm vi hiện tại · '+u.scope:'Phạm vi hiện tại · Toàn kho';
  $('u-password-field').hidden=!!u;$('u-active-label').hidden=!u;
  const self=u?.id===me?.id;$('u-role').disabled=self;$('u-active').disabled=self;
  message('u-dialog-msg');$('user-dialog').showModal();
}
$('add-user').onclick=()=>openUser(null);
let resetTicket=null,resetTimer,pendingVersion=0;
function openReset(id,ticket=null){
  resetUser=id;resetTicket=ticket;
  $('verified').checked=false;$('verified').required=!!ticket;$('verify-label').hidden=!ticket;
  $('reset-info').textContent='Đặt lại mật khẩu cho tài khoản '+id+(ticket?' · Yêu cầu #'+ticket:'');
  message('reset-msg');$('reset-dialog').showModal();
}
$('reset-refresh').onclick=()=>busy($('reset-refresh'),loadPending);
async function loadPending(){
  if(!me?.password_requests||me.role!=='admin'||me.scope||me.must)return;
  const user=me,version=++pendingVersion;
  $('reset-inbox').hidden=false;
  if(!$('reset-pending').hasChildNodes())$('reset-total').textContent='· Đang tải…';
  try{
    const list=await api('/api/users/password-requests');
    if(me!==user||version!==pendingVersion)return;
    $('reset-error').textContent='';
    $('reset-total').textContent='· '+list.length+' chờ xử lý';
    $('reset-badge').hidden=!list.length;
    $('reset-badge').textContent=list.length;
    const box=$('reset-pending');
    const html=!list.length?'<p class="muted">Không có yêu cầu nào đang chờ.</p>':list.map(row=>'<article><div><strong>'+esc(row.name)+' · '+esc(row.uid)+'</strong><small>#'+row.id+' · '+esc(stamp(row.created))+'</small></div>'+
      (row.uid===user.id||!row.active?'':'<button class="primary" data-approve="'+row.id+'">Đặt lại mật khẩu</button>')+
      '<button data-reject="'+row.id+'">Từ chối</button></article>').join('');
    if(box.innerHTML!==html)box.innerHTML=html;
    box.onclick=e=>{
      const button=e.target.closest('button');if(!button)return;
      const row=list.find(r=>r.id===Number(button.dataset.approve||button.dataset.reject));if(!row)return;
      if(button.dataset.approve)return openReset(row.uid,row.id);
      if(!confirm('Từ chối yêu cầu của '+row.uid+'?'))return;
      busy(button,async()=>{
        try{await send('/api/users/password-requests/reject',{requestId:row.id});}
        catch(err){if(me===user)message('pending-msg',err.message);}
        if(me===user)await loadPending();
      });
    };
  }catch(err){
    if(me!==user||version!==pendingVersion)return;
    $('reset-total').textContent='';
    $('reset-badge').hidden=true;
    $('reset-pending').replaceChildren();
    $('reset-error').textContent='Không tải được danh sách. '+err.message;
  }
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)loadPending();});
$('u-body').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.edit)openUser(users.find(u=>u.id===b.dataset.edit));
  if(b.dataset.reset)openReset(b.dataset.reset);
  if(b.dataset.removeUser){
    const target=users.find(u=>u.id===b.dataset.removeUser);
    if(!target||target.id===me?.id||me?.role!=='admin')return;
    $('remove-id').textContent=target.id;
    $('remove-name').textContent=target.name;
    message('remove-msg');
    $('remove-dialog').showModal();
  }
};
$('remove-form').onsubmit=e=>{
  e.preventDefault();
  const id=$('remove-id').textContent,actor=me;
  if(!id||actor?.role!=='admin'||id===actor.id)return;
  busy($('remove-confirm'),async()=>{
    try{
      await send('/api/users/'+encodeURIComponent(id),{},'DELETE');
      if(actor!==me)return;
      $('remove-dialog').close();
      message('u-msg','Đã xóa tài khoản '+id+'.',true);
      await Promise.all([loadUsers(),loadPending()]);
    }catch(err){if(actor===me)message('remove-msg',err.message);}
  });
};
$('user-form').onsubmit=e=>{e.preventDefault();busy($('u-save'),async()=>{
  const actor=me,scope=$('u-all').checked?'':$('u-scope').value.trim();
  if(!scope&&!$('u-all').checked)return message('u-dialog-msg','Nhập tiền tố Bin hoặc xác nhận quyền toàn kho.');
  const b={scope,id:$('u-id').value,name:$('u-name').value,title:$('u-title').value,role:$('u-role').value,active:$('u-active').checked,view_all_requests:$('u-history').checked,view_prices:$('u-prices').checked};
  try{
    const result=await send(editingUser?'/api/users/'+encodeURIComponent(editingUser.id):'/api/users',b,editingUser?'PUT':'POST');
    if(me!==actor)return;
    $('user-dialog').close();showIssued(result);message('u-msg','Đã lưu tài khoản.',true);await loadUsers();
    if(editingUser?.id===me?.id){me=await api('/api/me');renderHeaderAccount(me);$('scope-label').textContent=me.scope?'Phạm vi '+me.scope:'';}
  }catch(err){message('u-dialog-msg',err.message);}
});};
$('reset-form').onsubmit=e=>{e.preventDefault();busy($('reset-go'),async()=>{
  const actor=me;
  try{const result=await send('/api/users/'+encodeURIComponent(resetUser)+'/reset',resetTicket?{requestId:resetTicket,verified:$('verified').checked}:{});if(actor!==me)return;$('reset-dialog').close();showIssued(result);message('u-msg','Đã đặt lại mật khẩu cho '+resetUser+'.',true);await Promise.all([loadUsers(),loadPending()]);}
  catch(err){message('reset-msg',err.message);if(err.status===409)loadPending();}
});};
$('us-go').onclick=()=>busy($('us-go'),async()=>{
  const f=$('us-f').files[0];if(!f)return message('us-msg','Chọn file danh sách trước.');
  if(!confirm('Nhập danh sách nhân viên? Các ID đã tồn tại sẽ được cập nhật. Kiểm tra kỹ phạm vi Bin trước khi lưu.'))return;
  message('us-msg','Đang nhập danh sách…',true);$('us-rep').textContent='';
  try{
    const actor=me,d=await api('/api/users/upload',formUpload(f));
    if(actor!==me)return;
    showIssued(d);message('us-msg','Tạo mới '+d.created+' · cập nhật '+d.updated+' · lỗi '+d.errorCount+' dòng.',d.errorCount===0);
    $('us-rep').innerHTML=d.errors.length?'<ul class="error-list">'+d.errors.map(x=>'<li>Dòng '+esc(x.line)+': '+esc(x.msg)+'</li>').join('')+'</ul>':'';
    $('us-f').value='';await loadUsers();
    me=await api('/api/me');renderHeaderAccount(me);$('scope-label').textContent=me.scope?'Phạm vi '+me.scope:'';
  }catch(err){message('us-msg',err.message);}
});
function machineCell(r,i){
  if(!r.machineCount)return '<span class="muted">—</span>';
  const more=r.machineCount-r.machines.length;
  return '<button type="button" data-usage="'+i+'" title="Xem danh sách máy">'+r.machines.map(m=>'<span class="machine-code">'+esc(m)+'</span>').join('')+(more>0?'<span class="machine-more">+'+num(more)+'</span>':'')+'</button>';
}
// Vietnam calendar day, matching the server's due date rules.
const dayVN=(offset=0)=>new Date(Date.now()+(7+offset*24)*3600000).toISOString().slice(0,10);
const dateVN=v=>v?String(v).split('-').reverse().join('/'):'—';
const moveKind=m=>m==='101'?'in':m==='201'?'out':'other';
const moveLabel=m=>m==='101'?'Nhập · 101':m==='201'?'Xuất · 201':'Khác · '+m;
function usageExport(valid){
  const a=$('usage-xlsx');a.classList.toggle('disabled-link',!valid);a.setAttribute('aria-disabled',String(!valid));
  a.href=valid?'/api/usage/history.xlsx?'+new URLSearchParams(usageParams):'/api/usage/history.xlsx';
}
$('usage-xlsx').onclick=e=>{if(e.currentTarget.getAttribute('aria-disabled')==='true')e.preventDefault();};
function clearUsage(){
  usageRequest++;usageParams=null;usagePage=repairPage=1;for(const id of ['usage-material','usage-from','usage-to','usage-movement'])$(id).value='';
  $('usage-results').hidden=true;$('usage-scope').hidden=true;$('usage-history-rows').replaceChildren();$('usage-repair-rows').replaceChildren();usageExport(false);message('usage-msg');
}
function formUsageParams(){return {material:$('usage-material').value.trim(),from:$('usage-from').value,to:$('usage-to').value,movement:$('usage-movement').value};}
function showUsage(code){
  clearUsage();$('usage-material').value=code;usageParams=formUsageParams();switchTab('usage');
}
$('usage-form').onsubmit=e=>{
  e.preventDefault();usageParams=formUsageParams();usagePage=repairPage=1;loadUsage();
};
for(const id of ['usage-material','usage-from','usage-to','usage-movement'])$(id).addEventListener('input',()=>{
  usageRequest++;usageParams=null;usageExport(false);$('usage-results').hidden=true;$('usage-scope').hidden=true;message('usage-msg','Bấm Tra cứu để áp dụng bộ lọc mới.',true);
});
function usagePaginator(prefix,p){
  $(prefix+'-page').textContent=num(p.page)+' / '+num(p.pages);
  $(prefix+'-prev').disabled=p.page<=1;$(prefix+'-next').disabled=p.page>=p.pages;
}
function qtyGroups(groups,kind){
  const values=groups.filter(r=>r.kind===kind).map(r=>num(r.qty)+' '+r.uom);return values.length?'SL: '+values.join(' · '):'Không có số lượng';
}
function renderForecast(forecast){
  const units=forecast?.units||[];
  const fmt=n=>n>0&&n<0.01?'< 0,01':n.toLocaleString('vi-VN',{maximumFractionDigits:2});
  const label=r=>r.uom||'Chưa rõ ĐVT';
  $('usage-average').textContent=units.map(r=>fmt(r.monthly)+' '+label(r)).join(' · ')||'—';
  $('usage-period').textContent=forecast?
    'Tổng xuất 201 ÷ 12 tháng · '+dateVN(forecast.from)+' – '+dateVN(forecast.to)+' · Không theo bộ lọc':
    'Chưa có dữ liệu 12 tháng';
  $('usage-days').textContent=units.map(r=>{
    const value=r.days==null?'—':r.days>0&&r.days<0.1?'< 0,1 ngày':r.days.toLocaleString('vi-VN',{maximumFractionDigits:1})+' ngày';
    return units.length>1?label(r)+' · '+value:value;
  }).join('   /   ')||'—';
  $('usage-balance').textContent=units.map(r=>{
    const stock=r.stock==null?'Thiếu tồn kho':('Tồn '+fmt(r.stock));
    return stock+' '+label(r)+(!r.monthly?' (chưa có lượng xuất 201)':'');
  }).join(' · ')||'Chưa có tồn kho và số liệu xuất 201';
}
async function loadUsage(){
  if(!me||!usageParams?.material)return;
  if(usageParams.from&&usageParams.to&&usageParams.from>usageParams.to){message('usage-msg','Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');return;}
  const seq=++usageRequest,uid=me.id;
  usageExport(false);message('usage-msg','Đang tra cứu lịch sử…',true);
  for(const id of ['usage-prev','usage-next','repair-prev','repair-next'])$(id).disabled=true;
  try{
    const q=new URLSearchParams({...usageParams,page:usagePage,repairPage,size:$('usage-size').value});
    const d=await api('/api/usage/material?'+q);
    if(seq!==usageRequest||me?.id!==uid)return;
    usagePage=d.historyPage.page;repairPage=d.repairPage.page;
    $('usage-results').hidden=false;
    $('usage-scope').hidden=!d.scopeRestricted;
    $('usage-scope').textContent='Hai báo cáo không có bin. Tài khoản giới hạn khu vực chỉ thấy giao dịch khớp nhà máy/kho trong phạm vi hiện tại không bị giao thoa; BM No chỉ hiện khi mã vật tư không có tồn ở bin ngoài quyền. Không thể xác định bin lịch sử từ báo cáo này.';
    for(const [k,v] of [['in',d.counts.in],['out',d.counts.out],['other',d.counts.other],['machines',d.machineCount]])$('usage-'+k).textContent=num(v);
    $('usage-code').textContent=d.material;$('usage-name').textContent=d.name||'Chưa có tên trong LX02 và History';
    renderForecast(d.forecast);
    $('usage-in-qty').textContent=qtyGroups(d.groups,'in');$('usage-out-qty').textContent=qtyGroups(d.groups,'out');
    $('usage-history-caption').textContent='Mã SAP: '+d.material+' · Số lượng giữ nguyên dấu trong file SAP; tổng Nhập/Xuất dùng trị tuyệt đối, tách theo ĐVT.';
    $('usage-history-rows').innerHTML=d.history.map(r=>'<tr><td>'+esc(dateVN(r.posting))+'</td><td><span class="movement '+moveKind(r.movement)+'">'+esc(moveLabel(r.movement))+'</span></td><td class="num">'+num(r.qty)+'</td><td>'+esc(r.uom||'—')+'</td><td>'+esc(r.plant||'—')+'</td><td>'+esc(r.sloc||'—')+'</td><td>'+esc(r.cost||'—')+'</td><td class="code">'+esc(r.doc)+' / '+esc(r.item)+'</td><td>'+esc(r.po||'—')+'</td><td>'+esc(r.text||'—')+'</td></tr>').join('')||empty(10,'Không có giao dịch khớp với mã SAP và bộ lọc.');
    $('usage-repair-rows').innerHTML=d.repairs.map(r=>'<tr><td><span class="machine-code">'+esc(r.equipment)+'</span></td><td>'+esc(r.model||'—')+'</td><td class="code">'+esc(r.repair)+'</td><td>'+esc(dateVN(r.closed))+'</td><td class="num">'+num(r.qty)+'</td><td>'+esc(r.cost||'—')+'</td><td>'+esc(r.repair_text||'—')+'</td></tr>').join('')||empty(7,'Không có dữ liệu máy trong phạm vi được phép.');
    $('usage-history-count').textContent=num(d.historyPage.total)+' giao dịch khớp bộ lọc';$('usage-repair-count').textContent=num(d.repairPage.total)+' dòng sửa chữa';$('repair-count').textContent=num(d.machineCount)+' BM No';
    usagePaginator('usage',d.historyPage);usagePaginator('repair',d.repairPage);usageExport(true);message('usage-msg','');
  }catch(err){if(seq!==usageRequest)return;$('usage-results').hidden=true;$('usage-scope').hidden=true;message('usage-msg',err.message);}
}
$('usage-prev').onclick=()=>{if(usagePage>1){usagePage--;loadUsage();}};
$('usage-next').onclick=()=>{usagePage++;loadUsage();};
$('repair-prev').onclick=()=>{if(repairPage>1){repairPage--;loadUsage();}};
$('repair-next').onclick=()=>{repairPage++;loadUsage();};
$('usage-size').onchange=()=>{usagePage=repairPage=1;loadUsage();};
const sourceField=(k,id)=>$('src-'+k+'-'+id);
async function loadSources(){
  const seq=++sourceRequest,uid=me?.id;
  message('sources-msg','Đang tải trạng thái dữ liệu…',true);
  try{
    const d=await api('/api/usage/sources');if(seq!==sourceRequest||me?.id!==uid)return;
    for(const k of ['history','machines','total','prices']){
      if(!d[k])continue;
      sourceField(k,'total').textContent=num(d[k].total)+' dòng';
      sourceField(k,'last').textContent=d[k].last?'Cập nhật: '+stamp(d[k].last.at)+' · '+d[k].last.file:'Chưa nhập dữ liệu.';
    }
    message('sources-msg');
  }catch(err){if(seq===sourceRequest)message('sources-msg',err.message);}
}
let folderCheck=0,storageCheck=0;
function canMoveStorage(){
  return me?.role==='admin'&&!me.scope&&window.inventoryDataPicker===true&&!!window.chrome?.webview?.postMessage;
}
async function refreshStorage(){
  const user=me,version=++storageCheck;
  $('data-settings').hidden=user?.role!=='admin'||!user.server_version;
  if($('data-settings').hidden)return;
  const local=canMoveStorage();
  $('choose-data-folder').hidden=!local;
  $('choose-data-folder').disabled=true;
  $('db-location').textContent='Đang kiểm tra…';
  $('data-help').textContent=local?'Chọn thư mục trống trên ổ cục bộ, ví dụ D:\\KhoVatTu. Ứng dụng tạm dừng máy chủ để sao lưu, kiểm tra và chuyển kho gồm cả thư mục SaoLuu. Kho cũ được giữ lại. ProgramData lưu đường dẫn chung cho các tài khoản Windows.':'Chỉ quản trị toàn kho trên ứng dụng Desktop máy chính được chuyển dữ liệu.';
  try{
    const info=await api('/api/storage');
    if(version!==storageCheck||me!==user)return;
    $('db-location').textContent=info.database;
    $('choose-data-folder').disabled=!local;
  }catch(err){if(version===storageCheck&&me===user)$('db-location').textContent=err.message;}
}
$('choose-data-folder').onclick=()=>{
  if(canMoveStorage())window.chrome.webview.postMessage('choose-data-folder');
};
function canChoosePhotoFolder(){
  return me?.role==='admin' && window.inventoryPhotoPicker===true && !!window.chrome?.webview?.postMessage;
}
async function checkPhotoFolder(){
  const actor=me,seq=++folderCheck,state=$('folder-state'),path=$('folder-path');
  const visible=!!actor?.server_version && ['admin','keeper'].includes(actor.role);
  $('photo-settings').hidden=!visible;
  if(!visible)return;
  const local=canChoosePhotoFolder();
  $('choose-photo-folder').hidden=!local;
  $('folder-help').textContent=(local?'Chọn thư mục trên máy này hoặc thư mục mạng có quyền đọc. ':
    'Admin đổi thư mục trên ứng dụng Desktop của máy chính. ')+'Tên ảnh mẫu 500242601_01.jpg, 500242601_02.jpg.';
  state.textContent='Đang kiểm tra…';delete state.dataset.ok;path.hidden=true;path.textContent='';
  try{
    const info=await api('/api/stock/photo-folder');
    if(seq!==folderCheck||actor!==me)return;
    path.textContent=info.path||'';path.hidden=!info.path;
    state.textContent=info.readable?'Đọc được thư mục':info.custom?'Không đọc được thư mục':'Chưa có thư mục mặc định';
    state.dataset.ok=String(info.readable);
  }catch(err){
    if(seq!==folderCheck||actor!==me)return;
    state.textContent='Không thể kiểm tra';state.dataset.ok='false';message('folder-result',err.message);
  }
}
$('check-photo-folder').onclick=()=>{message('folder-result');checkPhotoFolder();};
$('choose-photo-folder').onclick=()=>{
  if(!canChoosePhotoFolder())return;
  message('folder-result');
  window.chrome.webview.postMessage('choose-photo-folder');
};
let autoImportCheck=0;
const autoImportStates={pending:'Chờ cập nhật',done:'Đã cập nhật',failed:'Không đọc được',rejected:'Đã bỏ qua'};
// The notice for a newer LX02 workbook follows the user on every page.
let lx02Seq=0,lx02Timer,lx02HideTimer,lx02File=null,lx02Later=0,lx02Shown='';
const canUpdateStock=()=>!!me&&!me.must&&!me.scope&&['admin','keeper'].includes(me.role);
const importCounts=s=>num(s.added)+' mới · '+num(s.updated)+' cập nhật · '+num(s.zeroed)+' về 0';
function stopLx02Watch(){
  clearInterval(lx02Timer);clearTimeout(lx02HideTimer);++lx02Seq;
  lx02File=null;lx02Later=0;lx02Shown='';$('lx02-notice').hidden=true;
  $('lx02-file').textContent=$('lx02-detail').textContent=$('lx02-msg').textContent='';
}
function startLx02Watch(){
  stopLx02Watch();
  if(!canUpdateStock())return;
  checkLx02();
  lx02Timer=setInterval(()=>{if(!document.hidden)checkLx02();},20000);
}
async function checkLx02(){
  if(!canUpdateStock())return;
  const user=me,seq=++lx02Seq;
  try{
    const {file}=await api('/api/auto-import?summary=1');
    if(user===me&&seq===lx02Seq)showLx02(file);
  }catch{} // The next round tries again.
}
function showLx02(file){
  const key=file?file.id+':'+file.state+':'+JSON.stringify(file.stats):'';
  const changed=key!==lx02Shown;
  lx02Shown=key;lx02File=file;
  if(!file||file.id===lx02Later){
    // Leave the "updated" confirmation up until its own timer closes it.
    if(!$('lx02-actions').hidden||file)$('lx02-notice').hidden=true;
    return;
  }
  if(!changed)return;
  clearTimeout(lx02HideTimer);
  const failed=file.state==='failed';
  $('lx02-title').textContent=failed?'Không đọc được file LX02 mới':'Có file LX02 mới';
  $('lx02-file').textContent=file.file;
  $('lx02-detail').textContent=failed?file.detail:importCounts(file.stats);
  $('lx02-msg').textContent='';
  $('lx02-actions').hidden=false;$('lx02-update').hidden=failed;
  $('lx02-later').textContent=failed?'Đóng':'Để sau';
  $('lx02-notice').hidden=false;
  if(tabId==='set')checkAutoImport();
}
// Applies a waiting workbook and refreshes whatever is on screen.
async function applyLx02(id){
  await send('/api/auto-import',{id,action:'approve'});
  if(tabId==='st'){page=1;load();}
  if(tabId==='set'){checkAutoImport();loadImportLog();}
}
$('lx02-later').onclick=()=>{lx02Later=lx02File?.id||0;$('lx02-notice').hidden=true;};
$('lx02-update').onclick=()=>{
  const file=lx02File,user=me;if(!file)return;
  const zeroed=Number(file.stats?.zeroed||0);
  if(zeroed&&!confirm('Cập nhật từ file này? '+num(zeroed)+' dòng tồn sẽ về 0.'))return;
  busy($('lx02-update'),async()=>{
    $('lx02-msg').textContent='';
    $('lx02-detail').textContent='Đang cập nhật tồn kho, vui lòng đợi.';
    try{
      await applyLx02(file.id);
      if(user!==me)return;
      $('lx02-title').textContent='Đã cập nhật tồn kho';
      $('lx02-detail').textContent=importCounts(file.stats);
      $('lx02-actions').hidden=true;$('lx02-notice').hidden=false;
      lx02HideTimer=setTimeout(()=>{$('lx02-notice').hidden=true;},5000);
      checkLx02();
    }catch(err){
      if(user!==me)return;
      $('lx02-msg').textContent=err.message;
      lx02Shown='';
      // Show the recalculated numbers, or remove a file that no longer applies.
      try{
        const {file:next}=await api('/api/auto-import?summary=1');
        if(user!==me)return;
        if(next){showLx02(next);$('lx02-msg').textContent=err.message;}
        else{$('lx02-detail').textContent='';$('lx02-update').hidden=true;$('lx02-later').textContent='Đóng';}
      }catch{$('lx02-detail').textContent=importCounts(file.stats);}
    }
  });
};
async function checkAutoImport(){
  const user=me,seq=++autoImportCheck,section=$('import-folder-settings');
  section.hidden=!user||!!user.scope||!['admin','keeper'].includes(user.role);
  if(section.hidden)return;
  const local=canMoveStorage();
  $('choose-import-folder').hidden=!local;
  $('clear-import-folder').hidden=$('import-folder-hint').hidden=true;
  try{
    const info=await api('/api/auto-import');
    if(seq!==autoImportCheck||me!==user)return;
    $('import-folder-state').textContent=!info.enabled?'Đang tắt':info.readable?'Đang theo dõi':'Không đọc được thư mục';
    $('import-folder-hint').hidden=local||info.enabled;
    $('import-folder-state').dataset.ok=String(info.enabled&&info.readable);
    $('import-folder-path').textContent=info.path||'';$('import-folder-path').hidden=!info.path;
    $('clear-import-folder').hidden=!local||!info.enabled;
    $('auto-import-rows').innerHTML=info.rows.slice(0,5).map(r=>{
      const s=r.stats||{};
      const counts=s.added===undefined?'':importCounts(s);
      return '<p><strong>'+esc(r.file)+'</strong> · '+esc(autoImportStates[r.state]||r.state)+' · '+esc(stamp(r.at))+
        '<small class="muted"> '+esc([counts,r.detail].filter(Boolean).join(' · '))+'</small>'+
        (r.state==='pending'?' <button type="button" class="compact primary" data-auto="approve" data-id="'+Number(r.id)+'" data-zeroed="'+Number(s.zeroed||0)+'">Cập nhật</button> <button type="button" class="compact" data-auto="reject" data-id="'+Number(r.id)+'">Bỏ qua</button>':'')+'</p>';
    }).join('');
  }catch(err){if(seq===autoImportCheck&&me===user)message('import-folder-msg',err.message);}
}
$('auto-import-rows').onclick=e=>{
  const button=e.target.closest('[data-auto]');if(!button)return;
  const {auto:action,id,zeroed}=button.dataset,user=me;
  if(action==='approve'&&Number(zeroed)&&!confirm('Cập nhật từ file này? '+num(zeroed)+' dòng tồn sẽ về 0.'))return;
  busy(button,async()=>{
    message('import-folder-msg');
    try{
      await send('/api/auto-import',{id:Number(id),action});
      if(me===user)message('import-folder-msg',action==='approve'?'Đã cập nhật tồn kho từ file.':'Đã bỏ qua file.',true);
    }catch(err){if(me===user)message('import-folder-msg',err.message);}
    if(me===user){checkAutoImport();loadImportLog();checkLx02();}
  });
};
$('check-import-folder').onclick=()=>{message('import-folder-msg');checkAutoImport();};
$('choose-import-folder').onclick=()=>{if(canMoveStorage())window.chrome.webview.postMessage('choose-import-folder');};
$('clear-import-folder').onclick=()=>{
  if(canMoveStorage()&&confirm('Tắt theo dõi thư mục LX02?'))window.chrome.webview.postMessage('clear-import-folder');
};
function refreshImport(){
  refreshStorage();
  message('import-folder-msg');
  checkAutoImport();
  message('folder-result');
  checkPhotoFolder();
  if(!me.scope)loadSources();
  loadImportLog();
}
$('sources-refresh').onclick=refreshImport;
for(const kind of ['history','machines','total','prices']){
  const prefix='src-'+kind+'-';
  bindImport(prefix,prefix+'file','/api/usage/import/'+kind,kind);
}

const dbSourceNames={stock:'LX02',history:'History',machines:'BM No',total:'Database',prices:'Giá vật tư'};
async function loadImportLog(){
  const user=me,seq=++importLogRequest;
  let saved=[];
  try{
    const data=await api('/api/database');
    saved=data.rows.filter(r=>!r.baseline);
    if(seq===importLogRequest&&me===user)message('import-log-msg');
  }catch(err){if(seq===importLogRequest&&me===user)message('import-log-msg',err.message);}
  if(seq!==importLogRequest||me!==user)return;
  const entries=[...importFailures,...saved].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  $('import-log-rows').innerHTML=entries.map(r=>{
    const result=r.error||('Phiên #'+num(r.id)+' · '+num(r.rows)+' dòng · '+num(r.added)+' mới · '+num(r.updated)+' cập nhật');
    return '<tr><td>'+esc(stamp(r.at))+'</td><td>'+esc(dbSourceNames[r.source]||r.source)+'</td><td>'+esc(r.file)+'</td><td><span class="'+(r.error?'zero':'')+'">'+esc(result)+'</span></td></tr>';
  }).join('')||empty(4,'Chưa có lần nhập dữ liệu.');
}
function byteLabel(n){return n>=1048576?(n/1048576).toLocaleString('vi-VN',{maximumFractionDigits:2})+' MB':(n/1024).toLocaleString('vi-VN',{maximumFractionDigits:1})+' KB';}
async function loadDatabase(){
  if(!me)return;
  const seq=++dbRequest,uid=me.id;
  message('db-msg','Đang tải các phiên dữ liệu…',true);$('db-prev').disabled=$('db-next').disabled=true;
  try{
    const d=await api('/api/database?'+new URLSearchParams({page:dbPage,source:$('db-source').value}));if(seq!==dbRequest||me?.id!==uid)return;
    dbPage=d.page;$('db-name').textContent=d.file;$('db-batches').textContent=num(d.sum.batches);$('db-count').textContent=num(d.sum.rows);$('db-bytes').textContent=byteLabel(d.sum.bytes);$('db-payloads').textContent=num(d.sum.payloads)+' nội dung khác nhau · dữ liệu nén';
    $('db-scope').textContent=d.restricted?'Chỉ hiển thị phiên LX02 do bạn nhập với đúng phạm vi bin hiện tại.':'Các phiên dữ liệu đã nhận; lọc theo nguồn để đối chiếu.';
    $('db-rows').innerHTML=d.rows.map(r=>'<tr><td class="code">#'+num(r.id)+'</td><td>'+esc(stamp(r.at))+'</td><td><span class="pill neutral">'+esc(dbSourceNames[r.source]||r.source)+'</span></td><td>'+esc(r.file)+'</td><td>'+esc(r.uid||'—')+'</td><td>'+esc(r.scope||'Toàn kho')+'</td><td class="num">'+num(r.rows)+'</td><td>'+ (r.baseline?'Dữ liệu trước nâng cấp':'Mới '+num(r.added)+' · sửa '+num(r.updated)+(r.source==='stock'?' · về 0 '+num(r.zeroed):'')+' · không đổi '+num(r.unchanged))+'</td><td><a class="button compact" href="/api/database/batch/'+r.id+'.xlsx">↓ Excel</a></td></tr>').join('')||empty(9,'Chưa có phiên dữ liệu trong phạm vi lựa chọn.');
    $('db-range').textContent=num(d.sum.batches)+' phiên dữ liệu';$('db-page').textContent=num(d.page)+' / '+num(d.pages);$('db-prev').disabled=d.page<=1;$('db-next').disabled=d.page>=d.pages;message('db-msg');
  }catch(err){if(seq!==dbRequest)return;$('db-rows').innerHTML=empty(9,'Không thể tải phiên.');message('db-msg',err.message);}
}
$('db-source').onchange=()=>{dbPage=1;loadDatabase();};$('db-refresh').onclick=()=>loadDatabase();$('db-prev').onclick=()=>{if(dbPage>1){dbPage--;loadDatabase();}};$('db-next').onclick=()=>{dbPage++;loadDatabase();};


const menu=$('material-menu'), notice=$('request-notice');
let selected=null, editing=null, latestPending=null, audioContext=null, pollTimer=null;
const versions={requests:0,inbox:0};
const requestMarkup=new WeakMap();
let requestStream,refreshTimer;
const requestPages={inbox:1,requests:1};
function resetRequests(){
  window.checkWarehouseInbox=null;
  window.chrome?.webview?.postMessage('end-inbox');
  requestStream?.close();requestStream=null;clearTimeout(refreshTimer);
  ++logVersion;clearTimeout(logTimer);logForm.reset();setLogMode(false);
  $('log-pages').hidden=true;$('audit-msg').textContent=$('log-range').textContent='';
  $('user-filters').reset();$('user-count').textContent='';$('request-log').hidden=true;
  for(const tab of Object.keys(requestPages)){requestPages[tab]=1;$(tab+'-pages').hidden=true;}
  pushSettings=null;renderPushStatus(false);message('push-message');
  $('request-count').textContent='';message('request-action-message');
  for(const key of requestFilterKeys)$('history-'+key).value='';
  $('history-count').textContent='';message('history-message');
  setHistoryExport(null);
  closeRequestMenu();
  closeMaterialMenu();clearTimeout(pollTimer);latestPending=null;editing=null;
  $('pending-preview').replaceChildren();
  notice.hidden=menu.hidden=true;
  for(const id of ['mine-list','keeper-list']){requestMarkup.delete($(id));$(id).replaceChildren();}
}
function selectStockRow(tr){
  $('rows').querySelector('.menu-target')?.classList.remove('menu-target');
  tr.classList.add('menu-target');
  tr.tabIndex=-1;
  displayItem(rows[Number(tr.dataset.index)]);
}
function closeMaterialMenu(restoreFocus=false){
  if(!selected)return;
  const {trigger}=selected;
  menu.hidden=true;selected=null;
  if(restoreFocus && trigger.isConnected)trigger.focus({preventScroll:true});
}
function showMenu(tr,x,y){
  const index=Number(tr.dataset.index),row=rows[index],trigger=tr.querySelector('[data-stock-detail]');
  if(!me||!row||!trigger)return;
  closeMaterialMenu();
  selected={row,index,trigger};
  selectStockRow(tr);
  menu.querySelector('[data-action=add-cart]').hidden=!ops.enabled();
  menu.querySelector('[data-action=create]').hidden=!me.material_requests;
  menu.querySelector('[data-action=copy-sap]').disabled=!String(row.material??'').trim();
  menu.querySelector('[data-action=copy-part]').disabled=!String(row.part_no??'').trim();
  menu.querySelector('[data-action=star]').lastElementChild.textContent=extras.starLabel(row);
  menu.querySelector('[data-action=watch]').lastElementChild.textContent=extras.watchLabel(row);
  menu.querySelector('[data-action=watch]').hidden=!extras.canWatch(row);
  $('material-menu-code').textContent=row.material;
  $('material-menu-description').textContent=[row.descr,row.bin].filter(Boolean).join(' · ');
  menu.style.setProperty('--menu-x',x+'px');
  menu.style.setProperty('--menu-y',y+'px');
  menu.hidden=false;
  menu.querySelector('button:not([hidden]):enabled').focus({preventScroll:true});
}
$('rows').addEventListener('contextmenu',e=>{
  const tr=e.target.closest('tr[data-index]');if(!tr||!me)return;
  e.preventDefault();showMenu(tr,e.clientX,e.clientY);
});
document.addEventListener('pointerdown',e=>{
  if(!menu.contains(e.target))closeMaterialMenu();
});
document.addEventListener('scroll',e=>{if(!menu.contains(e.target))closeMaterialMenu();},true);
window.addEventListener('resize',()=>closeMaterialMenu());
menu.addEventListener('focusout',e=>{if(e.relatedTarget&&!menu.contains(e.relatedTarget))closeMaterialMenu();});
menu.onkeydown=e=>{
  if(e.key==='Escape'){e.preventDefault();closeMaterialMenu(true);return;}
  if(e.key==='Tab'){closeMaterialMenu(true);return;}
  const items=Array.from(menu.querySelectorAll('button:not([hidden]):enabled')),index=items.indexOf(document.activeElement);
  const next={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1}[e.key];
  if(next!==undefined){e.preventDefault();items[next].focus({preventScroll:true});}
};
menu.onclick=e=>{
  const button=e.target.closest('button[data-action]');
  if(!selected||!button||button.disabled)return;
  const {row,index}=selected;
  closeMaterialMenu(true);
  if(rows[index]!==row)return;
  if(button.dataset.action==='add-cart')return ops.add(row);
  if(button.dataset.action==='copy-sap')return copy(row.material,true);
  if(button.dataset.action==='copy-part')return copy(row.part_no,true);
  if(['star','watch'].includes(button.dataset.action))return extras.toggle(row,button.dataset.action);
  if(button.dataset.action==='detail')openDetail(index);
  if(button.dataset.action==='usage')showUsage(row.material);
  if(button.dataset.action==='create'&&me?.material_requests)quantityDialog(row,false);
};
// copyOf: the old request's ID. The row then comes from that request, not the stock table.
function quantityDialog(row,isEdit,operation=isEdit?'edit':'create',copyOf=0){
  if(!isEdit&&!copyOf&&(stockScroller.hasAttribute('aria-busy')||!rows.includes(row)))return;
  const managed=isEdit&&operation!=='edit';
  const editable=operation==='edit'||operation==='create';
  const clientId=isEdit?undefined:Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  editing={row,isEdit,operation,managed,clientId,copyOf};
  $('quantity-cart').hidden=isEdit||!!copyOf||!ops.enabled();
  $('quantity-cart').onclick=()=>{
    if(isEdit||$('quantity-save').disabled)return;
    const qty=$('request-qty').valueAsNumber;
    if(!(qty>0))return message('quantity-error','Số lượng phải lớn hơn 0.');
    if(ops.add(row,qty,requestType(),$('request-note').value,$('request-due').value))$('quantity-dialog').close();
  };
  $('quantity-save').removeAttribute('aria-busy');
  const labels={receive_loan:'Nhận luôn · Kết thúc mượn',verify_transfer:'Xác nhận transfer',edit:'Lưu thay đổi',delete:'Xóa yêu cầu',cancel:'Hủy yêu cầu',confirm:row.confirmed_by?'Xác nhận lại':'Xác nhận',return:'Xác nhận hoàn trả',transfer_on:'Đã transfer',transfer_off:'Chưa transfer'};
  $('keeper-reason').hidden=!managed;
  const deleting=operation==='delete';
  const selfApproval=operation==='confirm'&&me.role==='keeper'&&row.owner===me.id;
  const needsReason=deleting||selfApproval;
  editing.needsReason=needsReason;
  $('reason-label').textContent=selfApproval?'Lý do tự duyệt phiếu của bạn (bắt buộc)':'Lý do xóa (bắt buộc)';
  $('delete-reason').placeholder=selfApproval?'Lý do được ghi vào nhật ký yêu cầu.':'Người yêu cầu sẽ thấy nội dung này trong lịch sử.';
  $('delete-fields').hidden=!needsReason;
  $('delete-reason').value='';
  $('delete-reason').disabled=!needsReason;
  $('delete-reason').required=needsReason;
  $('quantity-save').disabled=false;
  $('request-qty').closest('.request-fields').hidden=!editable;
  $('request-note').hidden=!editable;
  document.querySelector('label[for=request-note]').hidden=!editable;
  for(const input of $('request-type').querySelectorAll('input'))input.disabled=!!row.returned_by||!!copyOf;
  $('request-note').readOnly=!!copyOf;$('request-due').disabled=!!copyOf;
  for(const button of $('due-field').querySelectorAll('[data-due]'))button.disabled=!!copyOf;
  $('action-summary').textContent=managed?[
    (row.owner_label||row.owner)+' · '+num(row.qty)+' '+row.uom+' · '+requestLabels[requestState(row)],
    (row.request_type==='loan'?'Mượn':'Nhận')+' · '+(row.transferred?'Đã transfer':'Chưa transfer'),
    row.note?'Ghi chú gốc · '+row.note:'',
    operation==='receive_loan'?'Vật tư sẽ chuyển sang đã nhận và không còn trong danh sách đang mượn.':'',
    operation==='transfer_on'||operation==='transfer_off'?'Chỉ cập nhật trạng thái trên phiếu. Giao dịch SAP không thay đổi.':'',
    operation==='verify_transfer'?'Sau khi xác nhận transfer, thủ kho chỉ có thể xóa yêu cầu kèm lý do.':'',
    operation==='delete'?'Lịch sử sẽ hiển thị trạng thái Đã xóa và lý do bạn nhập.':'',
    row.transferred&&['cancel','edit','delete'].includes(operation)?'Thay đổi này không tự điều chỉnh giao dịch SAP.':''
  ].filter(Boolean).join('\n'):'';
  // Issue less than requested: the rest stays on the slip as a waiting line.
  editing.canSplit=operation==='confirm'&&requestState(row)==='pending'&&!row.transferred;
  $('issue-field').hidden=!editing.canSplit;$('issue-qty').value=row.qty;
  $('quantity-title').textContent=isEdit?'Sửa yêu cầu #'+row.id:'Tạo yêu cầu vật tư';
  $('quantity-save').textContent=isEdit?'Lưu thay đổi':'Gửi yêu cầu';
  $('quantity-item').textContent=row.material;
  $('quantity-description').textContent=row.descr||'';
  $('quantity-description').hidden=!row.descr;
  $('quantity-bin').textContent=row.bin||'—';
  $('quantity-unit').textContent=row.uom||'—';
  $('quantity-on-hand').hidden=isEdit;
  $('quantity-stock').textContent=isEdit?'':num(stockLimit(row))+(row.held_qty>0?' (đang giữ '+num(row.held_qty)+')':'');
  $('request-type').querySelector('[value='+((isEdit||copyOf)&&row.request_type==='loan'?'loan':'receive')+']').checked=true;
  $('request-uom').textContent=row.uom||'';
  $('request-note').value=isEdit||copyOf?row.note||'':'';
  $('request-due').value=isEdit?row.due_date||'':copyOf?loanDue(row):dayVN(7);
  editing.editable=editable;updateDueField();
  $('request-qty').value=isEdit||copyOf?row.qty:1;$('quantity-error').textContent='';
  if(copyOf)$('quantity-title').textContent='Tạo lại từ yêu cầu #'+copyOf;
  if(managed){
    $('quantity-title').textContent=(operation==='edit'?'Sửa yêu cầu':labels[operation])+' #'+row.id;
    $('quantity-save').textContent=labels[operation];
  }
  updateIssue();
  updateStockWarning();
  $('quantity-dialog').showModal();
  if(editable)$('request-qty').select();else $(needsReason?'delete-reason':'quantity-save').focus();

}
const requestType=()=>$('request-type').querySelector('input:checked').value;
const stockLimit=row=>Number(row.available_qty??row.bin_qty??row.qty);
// The same loan length as the old request, counted from today.
function loanDue(row){
  if(row.request_type!=='loan'||!row.due_date)return '';
  const created=new Date(Date.parse(row.created)+7*3600000).toISOString().slice(0,10);
  return dayVN(Math.max(0,Math.round((Date.parse(row.due_date)-Date.parse(created))/86400000)));
}
function updateDueField(){
  $('due-field').hidden=!editing?.editable||requestType()!=='loan';
  for(const button of $('due-field').querySelectorAll('[data-due]'))
    button.setAttribute('aria-pressed',String($('request-due').value===dayVN(Number(button.dataset.due))));
}
$('request-type').onchange=$('request-due').onchange=updateDueField;
$('due-field').onclick=e=>{
  const button=e.target.closest('[data-due]');if(!button)return;
  $('request-due').value=dayVN(Number(button.dataset.due));updateDueField();
};
$('quantity-form').addEventListener('click',e=>{
  const button=e.target.closest('[data-qty]');if(!button)return;
  const input=$('request-qty'),next=(input.valueAsNumber||0)+Number(button.dataset.qty);
  input.value=next>0?Number(next.toFixed(6)):input.value;
  input.dispatchEvent(new Event('input',{bubbles:true}));
});
function updateIssue(){
  if(!editing?.canSplit)return;
  const {row}=editing,issued=$('issue-qty').valueAsNumber,rest=Number((row.qty-issued).toFixed(6));
  const part=issued>0&&rest>0;
  $('issue-rest').textContent=part?'Còn '+num(rest)+' '+row.uom+' thành phiếu chờ.':'Yêu cầu '+num(row.qty)+' '+row.uom+'. Nhập ít hơn nếu kho chưa đủ.';
  $('quantity-save').textContent=part?'Cấp '+num(issued)+' '+row.uom:'Xác nhận';
}
$('issue-qty').oninput=()=>{message('quantity-error');updateIssue();};
function updateStockWarning(){
  const warning=$('stock-warning');
  warning.hidden=!editing||editing.isEdit||!($('request-qty').valueAsNumber>stockLimit(editing.row));
  warning.textContent=warning.hidden?'':'Vượt tồn khả dụng tại Bin này. Vẫn có thể gửi để thủ kho kiểm tra.';
  const amount=$('request-qty').valueAsNumber,limit=editing&&stockLimit(editing.row);
  $('request-left').textContent=editing&&!editing.isEdit&&amount>0&&amount<=limit?
    'Lấy được '+num(limit)+', sau phiếu này còn '+num(Number((limit-amount).toFixed(6))):'';
}
$('request-qty').oninput=updateStockWarning;
$('quantity-form').onsubmit=async e=>{
  e.preventDefault();
  const draft=editing,button=$('quantity-save'),dialog=$('quantity-dialog');
  if(!draft||button.disabled||!dialog.open)return;
  const {row,isEdit,clientId,copyOf}=draft;
  let {operation}=draft;
  const reason=draft.needsReason?$('delete-reason').value.trim():undefined;
  if(reason==='')return message('quantity-error','Vui lòng nhập lý do.');
  if(!isEdit&&!copyOf&&(stockScroller.hasAttribute('aria-busy')||!rows.includes(row)))
    return message('quantity-error','Kết quả đã thay đổi. Hãy chọn lại vật tư.');
  let qty=$('request-qty').valueAsNumber;
  if(draft.canSplit){
    const issued=$('issue-qty').valueAsNumber;
    if(issued>row.qty)return message('quantity-error','Không thể cấp nhiều hơn số lượng yêu cầu ('+num(row.qty)+').');
    if(issued!==row.qty){operation='confirm_part';qty=issued;}
  }
  if(!(qty>0))return message('quantity-error','Số lượng phải lớn hơn 0.');
  button.disabled=true;button.setAttribute('aria-busy','true');
  try{
    const result=await send('/api/requests',{action:operation,reason,client_id:clientId,revision:isEdit?row.revision:undefined,id:isEdit?row.id:undefined,
      material:row.material,bin:row.bin,uom:row.uom||'',qty,request_type:requestType(),note:$('request-note').value,
      due_date:draft.editable&&requestType()==='loan'?$('request-due').value:undefined,
      ...(isEdit?{}:{accept_over:qty>stockLimit(row),balance:stockLimit(row)})});
    if(editing!==draft)return;
    dialog.close();
    if(tabId==='requests'||tabId==='inbox')refreshRequests(tabId);
    if(copyOf)message(tabId==='inbox'?'request-action-message':'history-message',
      (result.replayed?'Đã ghi nhận trước đó':'Đã tạo yêu cầu mới')+(result.id?' #'+result.id:'')+' từ #'+copyOf,true);
    else if(tabId==='st')message('stock-msg',(result.replayed?'Đã ghi nhận trước đó':'Đã gửi yêu cầu vật tư')+
      (result.id?' #'+result.id:'')+' · SAP '+row.material,true);
  }catch(err){
    // Another request or import changed the balance. Show it before resending.
    if(editing===draft&&!isEdit&&err.details?.available!==undefined){
      row.available_qty=err.details.available;$('quantity-stock').textContent=num(row.available_qty);
      updateStockWarning();
      message('quantity-error','Tồn khả dụng còn '+num(row.available_qty)+'. Kiểm tra số lượng rồi gửi lại nếu vẫn cần.');
    }else if(editing===draft)message('quantity-error',err.message+(!isEdit&&!err.status?' Gửi lại ngay trên phiếu này hoặc kiểm tra lịch sử trước khi lập phiếu mới.':''));
  }finally{
    if(editing===draft){button.disabled=false;button.removeAttribute('aria-busy');}
  }
};
const requestFilterKeys=['from','to','id','sap','search','status','type','transfer'];
// Separate field values for personal history and the warehouse inbox.
for(const field of $('request-filters').querySelectorAll(':scope>div')){
  const copy=field.cloneNode(true);
  const input=copy.querySelector('input,select');
  input.id=input.id.replace(/^rq-/,'history-');
  copy.querySelector('label').htmlFor=input.id;
  $('history-clear').before(copy);
}
function requestQuery(inbox=true){
  const query=new URLSearchParams();
  if(!inbox && $('history-mode').value==='all')query.set('all','1');
  for(const key of requestFilterKeys){
    const value=$((inbox?'rq-':'history-')+key).value.trim();
    if(value)query.set(key,value);
  }
  return query.toString();
}
function setHistoryExport(query){
  const link=$('history-export');
  link.classList.toggle('disabled-link',query===null);
  link.setAttribute('aria-disabled',String(query===null));
  if(query===null)link.removeAttribute('href');
  else link.href='/api/requests.xlsx'+(query?'?'+query:'');
}
for(const [tab,prefix] of [['inbox','rq-'],['requests','history-']]){
  for(const key of requestFilterKeys)$(prefix+key).oninput=()=>{requestPages[tab]=1;refreshRequests(tab);};
}
for(const [tab,prefix] of [['inbox','rq-'],['requests','history-']])$(prefix+'clear').onclick=()=>{
  for(const key of requestFilterKeys)$(prefix+key).value='';
  requestPages[tab]=1;refreshRequests(tab);
};
const requestMenu=$('request-menu');
let menuLine=null;
function closeRequestMenu(){requestMenu.hidden=true;menuLine=null;}
function showRequestMenu(row,tr,x,y){
  closeRequestMenu();
  menuLine={row,list:tr.closest('#mine-list,#keeper-list')};
  $('request-menu-title').textContent='#'+row.id+' · '+row.material+' · '+num(row.qty)+' '+row.uom;
  const item=name=>requestMenu.querySelector('[data-action='+name+']');
  item('copy-slip').hidden=!row.cart_id||!ops.enabled();
  item('copy-slip').lastElementChild.textContent='Tạo lại cả phiếu G'+row.cart_id;
  item('slip').hidden=item('template').hidden=!ops.enabled();
  // The same actions, with the same limits, as the buttons already on this line.
  const buttons=Array.from(tr.querySelectorAll('button[data-op]:enabled'));
  const select=tr.querySelector('select[data-transfer]');
  const box=$('request-menu-actions');
  box.innerHTML=buttons.map(b=>requestActionButton(b.dataset.op,esc(b.textContent.trim()),false)).join('')+
    (select?requestActionButton('transfer',select.dataset.value==='done'?'Đổi thành chưa transfer':'Đánh dấu đã transfer',false):'');
  for(const button of box.children){button.setAttribute('role','menuitem');button.tabIndex=-1;button.classList.remove('compact');}
  box.hidden=!box.children.length;
  requestMenu.hidden=false;
  requestMenu.style.left=Math.max(8,Math.min(x,innerWidth-requestMenu.offsetWidth-8))+'px';
  requestMenu.style.top=Math.max(8,Math.min(y,innerHeight-requestMenu.offsetHeight-8))+'px';
  requestMenu.querySelector('button').focus({preventScroll:true});
}
// Current stock of each line, in order. A missing line gives undefined.
async function stockFor(lines){
  const found=[];
  for(let page=1,pages=1;page<=pages;page++){
    const d=await send('/api/stock',{sap:Array.from(new Set(lines.map(r=>r.material))).join(' '),exact:'1',size:'200',page:String(page)});
    found.push(...d.rows);pages=d.pages;
  }
  return lines.map(r=>found.find(s=>s.material===r.material&&s.bin===r.bin&&(s.uom||'')===(r.uom||'')));
}
// A new request with the old one's material, Bin, type and note. Only the quantity can change.
async function copyRequest(row){
  const user=me;
  try{
    const [found]=await stockFor([row]);
    if(me!==user||document.querySelector('dialog[open]'))return;
    if(!found)return alert('Mã '+row.material+' tại Bin '+row.bin+' không còn trong tồn kho hoặc ngoài phạm vi của bạn.');
    quantityDialog({...row,available_qty:found.available_qty??found.qty,held_qty:found.held_qty},false,'create',row.id);
  }catch(err){if(me===user)alert(err.message);}
}
requestMenu.onclick=e=>{
  const button=e.target.closest('button');
  if(!button||!menuLine)return;
  const {row,list}=menuLine,{action,op}=button.dataset;
  closeRequestMenu();
  if(action==='copy-request')return copyRequest(row);
  if(action==='copy-slip')return ops.copySlip('G'+row.cart_id);
  if(action==='slip')return ops.openSlip(row.cart_id?'G'+row.cart_id:String(row.id));
  if(action==='template')return extras.saveSlip(row.cart_id?'G'+row.cart_id:String(row.id));
  if(action==='copy-sap')return copy(row.material,true);
  if(action==='usage')return showUsage(row.material);
  // The list may have been refreshed while the menu was open, so use the line as it is now.
  const tr=list.querySelector('tr[data-id="'+row.id+'"]');
  if(op==='transfer'){
    const select=tr?.querySelector('select[data-transfer]');
    if(!select)return;
    select.value=select.dataset.value==='done'?'pending':'done';
    select.dispatchEvent(new Event('change',{bubbles:true}));
  }else tr?.querySelector('button[data-op='+op+']:enabled')?.click();
};
requestMenu.onkeydown=e=>{
  if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();closeRequestMenu();return;}
  const items=Array.from(requestMenu.querySelectorAll('button')).filter(b=>b.offsetParent),index=items.indexOf(document.activeElement);
  const next={ArrowDown:(index+1)%items.length,ArrowUp:(index+items.length-1)%items.length,Home:0,End:items.length-1}[e.key];
  if(next!==undefined){e.preventDefault();items[next].focus({preventScroll:true});}
};
document.addEventListener('pointerdown',e=>{if(!requestMenu.contains(e.target))closeRequestMenu();});
document.addEventListener('scroll',e=>{if(!requestMenu.contains(e.target))closeRequestMenu();},true);
window.addEventListener('resize',closeRequestMenu);
function requestState(row){
  return row.deleted_by?'deleted':row.cancelled_by?'cancelled':row.returned_by?'returned':row.confirmed_by?(row.request_type==='loan'?'loaned':'confirmed'):'pending';
}
const requestActionIcons={
  delete:'<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  confirm:'<path d="m5 12 4 4L19 6"/>',
  edit:'<path d="m14 6 4 4M4 20l4-.8L20 7l-4-4L4.8 15z"/>',
  cancel:'<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
  return:'<path d="M9 6 4 11l5 5m-5-5h10a5 5 0 0 1 5 5v2"/>',
};
function requestActionButton(action,label,disabled,title=''){
  return '<button type="button" class="compact" data-op="'+action+'"'+(disabled?' disabled':'')+
    (title?' title="'+title+'"':'')+'><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
    (requestActionIcons[action]||requestActionIcons.confirm)+'</svg>'+label+'</button>';
}
const requestLabels={deleted:'Đã xóa',cancelled:'Đã hủy',confirmed:'Đã xác nhận',pending:'Chờ xác nhận',loaned:'Đang mượn',returned:'Đã hoàn trả'};
$('own-requests').onclick=()=>switchTab('requests');
$('overdue-loans').onclick=()=>{
  for(const key of requestFilterKeys)$('rq-'+key).value='';
  $('rq-status').value='overdue';requestPages.inbox=1;refreshRequests('inbox');
};
$('history-mode').onchange=()=>{
  $('history-title').textContent=$('history-mode').value==='all'?'Lịch sử yêu cầu toàn kho':'Lịch sử yêu cầu của tôi';
  requestPages.requests=1;refreshRequests('requests');
};
// The browser keeps this menu above the table, so scrolling areas cannot clip it.
function moreActions(id,buttons){
  return '<button type="button" class="compact row-more" popovertarget="more-'+id+'" aria-label="Thao tác khác với phiếu '+id+'">⋯</button>'+
    '<div popover id="more-'+id+'" class="row-menu">'+buttons+'</div>';
}
document.addEventListener('beforetoggle',e=>{
  if(e.newState!=='open'||!e.target.classList?.contains('row-menu'))return;
  const box=e.target.previousElementSibling.getBoundingClientRect(),height=e.target.childElementCount*44+14;
  e.target.style.left=Math.max(8,box.right-176)+'px';
  e.target.style.top=(box.bottom+height>innerHeight?Math.max(8,box.top-height-4):box.bottom+4)+'px';
},true);
function requestSteps(row,state){
  if(!['pending','confirmed'].includes(state))return '';
  const reached=[true,state==='confirmed',!!row.transferred];
  return '<ol class="request-steps">'+['Đã gửi','Kho duyệt','Đã transfer'].map((label,i)=>
    '<li'+(reached[i]?' data-done':'')+'>'+label+'</li>').join('')+'</ol>';
}
function requestTable(list,inbox){
  const all=!inbox&&$('history-mode').value==='all';
  const showOwner=all||inbox;
  const lines=list.map(r=>{
    const loan=r.request_type==='loan',state=requestState(r),transferred=r.transferred===1;
    const pending=state==='pending',locked=state==='cancelled'||(pending&&transferred),readOnly=all||state==='deleted'||(inbox&&me.role==='admin');
    const keeperLocked=!!r.transfer_verified_by&&me.role==='keeper';
    const actions=readOnly?'Chỉ xem':keeperLocked
      ? '<div class="request-row-actions">'+(pending&&inbox?requestActionButton('confirm','Xác nhận',false,'Duyệt yêu cầu cũ đã transfer'):'')+
        requestActionButton('delete','Xóa',false,'Xóa kèm lý do')+'</div>'
      : inbox
      ? '<div class="request-row-actions">'+(state==='loaned'
        ? requestActionButton('return','Đã hoàn trả',false)
        : requestActionButton('confirm',pending||state==='cancelled'?'Xác nhận':'Xác nhận lại',state==='cancelled',loan?'Xác nhận cho mượn':''))+
        moreActions(r.id,requestActionButton('edit','Sửa',locked)+requestActionButton('cancel','Huỷ',locked||transferred,transferred?'Hãy hoàn tác transfer':'')+requestActionButton('delete','Xóa',locked||transferred))+'</div>'
      : state==='loaned'?requestActionButton('receive_loan','Nhận luôn',false)
      : pending&&!locked?'<button data-op="edit">Sửa</button> <button data-op="delete">Xóa</button>':'';
    const canSet=!readOnly&&!keeperLocked&&(inbox?me.role==='keeper':r.owner===me.id)&&(state!=='cancelled'||transferred);
    const transfer=(canSet?'<select class="request-transfer" data-transfer data-value="'+(transferred?'done':'pending')+
      '" aria-label="Transfer yêu cầu #'+esc(r.id)+'"><option value="pending"'+(transferred?'':' selected')+'>Chưa transfer</option>'+
      '<option value="done"'+(transferred?' selected':'')+'>Đã transfer</option></select>':
      '<span>'+(transferred?'Đã transfer':'Chưa transfer')+'</span>')+
      (transferred?(r.transfer_verified_by?
        '<small class="request-transfer-meta">Đã xác nhận · '+esc(r.transfer_verified_by)+'</small>':
        pending?'<small class="request-transfer-meta muted">Chờ duyệt yêu cầu</small>':
        inbox&&!readOnly&&state!=='cancelled'&&r.owner!==me.id?
          requestActionButton('verify_transfer','Xác nhận transfer',false,'Xác nhận transfer'):'<small class="request-transfer-meta muted">'+(state==='cancelled'?'Cần hoàn tác':'Chờ kho xác nhận')+'</small>'):'');
    const returnedAt=r.returned_at?'<small class="request-return-time muted">'+esc(stamp(r.returned_at))+'</small>':'';
    const handler=r.deleted_by||r.returned_by||r.confirmed_by||r.cancelled_by||'—';
    const fields=[
      ['shift','Ca',shiftAt(r.created)],['id','ID',ops.slipButton(r)],['date','Ngày tạo',esc(stamp(r.created))],
      ['owner',showOwner?'Người yêu cầu':'Người xử lý',esc(showOwner?(r.owner_label||r.owner):handler)],
      ['sap','Mã SAP',(inbox?'':'<span class="card-name">'+esc(r.descr?.trim()||'')+'</span>')+'<span class="code">'+esc(r.material)+'</span>'],...(inbox?[['descr','Tên vật tư',esc(r.descr?.trim()||'—')]]:[]),
      ['bin','Bin',esc(r.bin)],['qty','Số lượng',esc(num(r.qty)+' '+r.uom)+(r.asked_qty?'<small class="asked">Xin '+esc(num(r.asked_qty))+'</small>':'')],
      ['type','Loại',(loan?'Mượn':'Nhận')+(loan&&r.due_date?'<small class="loan-due'+(state==='loaned'&&r.due_date<dayVN()?' overdue':'')+'">'+(state==='loaned'&&r.due_date<dayVN()?'Trễ, hạn ':'Hạn trả ')+esc(dateVN(r.due_date))+'</small>':'')],['note','Ghi chú',esc(r.note||'—')+(r.deleted_by?'<small class="deletion-note">Lý do xóa · '+esc(r.delete_reason)+'</small>':inbox&&r.last_reason?'<small class="keeper-last">Thủ kho · '+esc(r.last_reason)+'</small>':'')],
      ['state','Trạng thái','<span class="request-state '+state+'">'+requestLabels[state]+'</span>'+returnedAt+(inbox?'':requestSteps(r,state))],
      ['transfer','Transfer',transfer],['actions','Thao tác',actions]
    ];
    return '<tr role="row" data-id="'+r.id+'" data-state="'+state+'">'+fields.map(([field,label,value])=>'<td role="cell" data-field="'+field+'"'+
      (field==='note'?' class="request-note"':'')+(value?' data-label="'+label+'"':' data-empty')+'>'+value+'</td>').join('')+'</tr>';
  });
  const headers=['Ca','ID','Ngày tạo',showOwner?'Người yêu cầu':'Người xử lý','Mã SAP',...(inbox?['Tên vật tư']:[]),'Bin','Số lượng','Loại','Ghi chú','Trạng thái','Transfer','Thao tác'];
  return '<div class="table-scroll request-table"><table role="table" aria-label="'+(inbox?'Yêu cầu vật tư':'Lịch sử yêu cầu')+'"><thead role="rowgroup"><tr role="row">'+
    headers.map(label=>'<th role="columnheader" scope="col">'+label+'</th>').join('')+'</tr></thead><tbody role="rowgroup">'+lines.join('')+'</tbody></table></div>';
}
function runRequestAction(action,row,button,tab,user){
  if(tab==='inbox'||action==='receive_loan'||(action==='delete'&&user.role==='keeper'))return quantityDialog(row,true,action);
  if(action==='edit')return quantityDialog(row,true);
  if(action==='cancel'&&!confirm('Hủy yêu cầu #'+row.id+'? Yêu cầu sẽ được lưu với trạng thái Đã hủy.'))return;
  if(action==='return'&&!confirm('Xác nhận đã nhận lại toàn bộ '+num(row.qty)+' '+row.uom+' của yêu cầu #'+row.id+'?'))return;
  if(action==='delete'&&!confirm('Xóa vĩnh viễn yêu cầu #'+row.id+' ('+row.material+')?'))return;
  busy(button,async()=>{
    try{await send('/api/requests',{id:row.id,action,revision:row.revision});}
    catch(err){if(me===user)alert(err.message);}
    if(me===user)await refreshRequests(tab);
  });
}
async function refreshRequests(tab){
  const inbox=tab==='inbox', container=$(inbox?'keeper-list':'mine-list'), user=me, seq=++versions[tab];
  try{
    const query=requestQuery(inbox);
    if(inbox)$('request-export').href='/api/requests/list.xlsx?'+query;
    else setHistoryExport(null);
    const endpoint=inbox?'/api/requests/list':'/api/requests';
    const data=await api(endpoint+'?'+(query?query+'&':'')+'page='+requestPages[tab]);
    const list=data.rows;
    if(user!==me||seq!==versions[tab])return;
    ops.updateSlip(list);
    if(inbox&&user.role==='keeper'&&tabId==='inbox'&&!document.hidden&&!query&&data.page===1&&list.length){
      const seen=Math.max(lastSeen(),list[0].id);
      try{localStorage.setItem('lx02-seen-'+user.id,String(seen));}catch{}
      $('unread-count').hidden=true;
    }
    requestPages[tab]=data.page;
    const pager=$(tab+'-pages'),[prev,label,next]=pager.lastElementChild.children,before=(data.page-1)*data.size;
    pager.hidden=!data.total;
    pager.firstElementChild.textContent=num(before+1)+'–'+num(before+list.length)+' / '+num(data.total)+' dòng';
    label.textContent=data.page+' / '+data.pages;
    prev.disabled=data.page<=1;next.disabled=data.page>=data.pages;
    for(const [button,delta] of [[prev,-1],[next,1]])button.onclick=()=>{
      requestPages[tab]=data.page+delta;refreshRequests(tab);pager.closest('section').scrollIntoView();
    };
    $(inbox?'request-count':'history-count').textContent=num(data.total)+' yêu cầu';
    if(!inbox)setHistoryExport(data.total?query:null);
    const markup=requestTable(list,inbox)+(list.length?'':'<p class="request-empty">Chưa có yêu cầu phù hợp.</p>');
    const key=JSON.stringify(list.map(r=>[r.id,r.revision]))+markup;
    if(key===requestMarkup.get(container))return;
    requestMarkup.set(container,key);
    container.innerHTML=markup;
    const findRow=control=>list.find(r=>r.id===Number(control.closest('tr').dataset.id));
    container.onclick=e=>{
      const button=e.target.closest('button[data-op]');if(!button)return;
      runRequestAction(button.dataset.op,findRow(button),button,tab,user);
    };
    container.oncontextmenu=e=>{
      const tr=e.target.closest('tr[data-id]');
      // Keep the browser menu for selected text and form controls.
      if(!tr||!user.material_requests||String(getSelection()).trim()||e.target.closest('input,select,textarea,a'))return;
      e.preventDefault();showRequestMenu(findRow(tr),tr,e.clientX,e.clientY);
    };
    container.onchange=e=>{
      const select=e.target.closest('select[data-transfer]');if(!select)return;
      const row=findRow(select),previous=select.dataset.value;
      if(select.value===previous)return;
      const action=select.value==='done'?'transfer_on':'transfer_off';
      select.value=previous;
      quantityDialog(row,true,action);
    };
  }catch(err){if(user===me && seq===versions[tab]){requestMarkup.delete(container);container.textContent=err.message;$(inbox?'request-count':'history-count').textContent='';$(tab+'-pages').hidden=true;}}
}
document.addEventListener('click',()=>{
  if(!me||me.role!=='keeper'||window.chrome?.webview||!window.AudioContext)return;
  audioContext ||= new AudioContext();if(audioContext.state==='suspended')audioContext.resume().catch(()=>{});
});
// Two ascending pairs, with short fades so the alert has no clicks.
let chimeUntil=0;
function playRequestChime(ctx){
  const start=ctx.currentTime;
  if(start<chimeUntil)return;
  chimeUntil=start+2;
  for(const [offset,hz] of [[0,659],[0.4,880],[1.1,659],[1.5,988]]){
    const tone=ctx.createOscillator(),gain=ctx.createGain(),t=start+offset;
    tone.frequency.value=hz;
    gain.gain.setValueAtTime(0,t);
    gain.gain.linearRampToValueAtTime(0.38,t+0.018);
    gain.gain.linearRampToValueAtTime(0.26,t+0.22);
    gain.gain.linearRampToValueAtTime(0,t+0.39);
    tone.connect(gain);gain.connect(ctx.destination);
    tone.start(t);tone.stop(t+0.4);
  }
}
let pushSettings=null,pushOpenInbox=false;
const supportsPush=()=>window.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
async function currentPushSubscription(){
  if(!supportsPush())return null;
  const registration=await navigator.serviceWorker.getRegistration('/');
  return registration?registration.pushManager.getSubscription():null;
}
function renderPushStatus(active){
  const button=$('push-toggle');
  button.setAttribute('aria-pressed',String(active));
  button.textContent=active?'Tắt thông báo Android':'Bật thông báo Android';
}
function decodePushKey(value){
  const padded=value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=');
  return Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
}
function pushKeyMatches(subscription,key){
  const saved=new Uint8Array(subscription.options.applicationServerKey||[]);
  return saved.length===key.length&&saved.every((byte,i)=>byte===key[i]);
}
async function refreshPushSettings(){
  const user=me;
  if(!supportsPush())return;
  try{
    const config=await api('/api/push/config');
    if(user!==me||!config.publicKey)return;
    await navigator.serviceWorker.register('/push-sw.js',{scope:'/'});
    if(user!==me)return;
    pushSettings={key:decodePushKey(config.publicKey)};
    const subscription=await currentPushSubscription();
    if(!subscription||!pushKeyMatches(subscription,pushSettings.key)||Notification.permission!=='granted')return;
    const result=await send('/api/push/device',{action:'status',endpoint:subscription.endpoint});
    if(user===me)renderPushStatus(result.active);
  }catch(err){if(user===me)message('push-message',err.message);}
}
$('push-toggle').onclick=()=>{
  const user=me,button=$('push-toggle');
  busy(button,async()=>{
    message('push-message');
    if(!supportsPush()){
      message('push-message','Mở app qua HTTPS trong Chrome trên Android để bật thông báo.');
      return;
    }
    let subscription=null,created=false;
    try{
      if(button.getAttribute('aria-pressed')==='true'){
        subscription=await currentPushSubscription();
        if(subscription){
          await send('/api/push/device',{action:'disable',endpoint:subscription.endpoint});
          await subscription.unsubscribe();
        }
        if(user===me){renderPushStatus(false);message('push-message','Đã tắt thông báo trên trình duyệt này.',true);}
        return;
      }
      if(!pushSettings)throw Error('Máy chủ chưa bật Web Push hoặc cấu hình chưa tải xong.');
      if(await Notification.requestPermission()!=='granted')throw Error('Hãy cho phép thông báo của trang trong Chrome.');
      const registration=await navigator.serviceWorker.ready;
      if(user!==me)return;
      const key=pushSettings.key;
      subscription=await registration.pushManager.getSubscription();
      if(subscription&&!pushKeyMatches(subscription,key)){
        await subscription.unsubscribe();
        subscription=null;
      }
      if(!subscription){
        subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
        created=true;
      }
      if(user!==me){if(created)await subscription.unsubscribe();return;}
      await send('/api/push/device',{action:'enable',...subscription.toJSON()});
      if(user===me){renderPushStatus(true);message('push-message','Đã bật thông báo có người yêu cầu, SAP, số lượng và vị trí trên trình duyệt này.',true);}
    }catch(err){
      if(created&&subscription)await subscription.unsubscribe().catch(()=>{});
      if(user===me)message('push-message',err.message);
    }
  });
};
if('serviceWorker' in navigator)navigator.serviceWorker.addEventListener('message',event=>{
  if(event.data?.type!=='open-warehouse-inbox')return;
  if(me?.role==='keeper')switchTab('inbox');
  else pushOpenInbox=true;
});

function lastSeen(){
  try{return Number(localStorage.getItem('lx02-seen-'+me.id))||0;}catch{return 0;}
}
function startRequestUpdates(){
  requestStream?.close();
  const user=me;
  let lastPreview='', sequence=0, applied=0;
  function schedule(delay){
    if(me!==user)return;
    clearTimeout(refreshTimer);refreshTimer=setTimeout(update,delay);
  }
  async function update(){
    if(user!==me)return;
    if(tabId==='inbox'||tabId==='requests')refreshRequests(tabId);
    extras.checkNotices();
    if(user.role!=='keeper')return;
    try{
      const ticket=++sequence;
      const {latest,total,unread,requests=[]}=await api('/api/requests/inbox?summary=1&since='+lastSeen());
      if(user!==me||ticket<applied||window.checkWarehouseInbox!==update)return;
      applied=ticket;
      $('unread-count').hidden=!unread||latest<=lastSeen();
      $('unread-count').textContent=String(unread||0);
      $('unread-count').title='Yêu cầu chờ chưa xem';
      const fresh=latestPending!==null&&latest>latestPending;
      latestPending=Math.max(latestPending??0,latest);
      const items=requests.map(r=>[
        shiftAt(r.created),r.owner_label||'—',r.material,num(r.qty)+' '+(r.uom||''),r.bin||'—'
      ]);
      const title=total+' yêu cầu chờ xác nhận'+(total>10?' · 10 mới nhất':'');
      const payload=JSON.stringify({title,items});
      if(fresh||lastPreview!==payload){
        notice.firstElementChild.textContent=title;
        $('pending-preview').replaceChildren(...items.map(([shift,owner,sap,qty,bin])=>{
          const li=document.createElement('li'),line=document.createElement('strong');
          line.textContent=shift+' · '+owner;
          li.append(line,document.createTextNode('SAP '+sap+' · '+qty+' · Bin '+bin));
          return li;
        }));
        if(fresh)notice.hidden=tabId==='inbox'&&!requestQuery()&&requestPages.inbox===1;
        if(!total)notice.hidden=true;
        if(window.chrome?.webview && (fresh||lastPreview)){
          if(desktopVersion||!window.chrome.webview.addEventListener)window.chrome.webview.postMessage((fresh?'new-request:':'refresh-list:')+payload);
          else if(fresh)window.chrome.webview.postMessage('new-request:'+JSON.stringify({title,items:items.slice(0,1).map(r=>r.map(x=>String(x).slice(0,20)))}));
        }
        lastPreview=payload;
      }
      if(fresh&&!window.chrome?.webview&&audioContext?.state==='running'){
        playRequestChime(audioContext);
      }
    }catch(err){if(me===user)message('request-action-message',err.message);}
  }
  function fallback(){
    clearTimeout(pollTimer);
    if(me!==user)return;
    pollTimer=setTimeout(()=>{schedule(0);fallback();},15000);
  }
  window.checkWarehouseInbox=user.role==='keeper'?update:null;
  schedule(0);fallback();
  if('EventSource' in window){
    requestStream=new EventSource('/api/requests/events');
    requestStream.onmessage=()=>{if(user===me){schedule(80);}};
    requestStream.onerror=()=>{if(user===me){schedule(0);fallback();}};
  }
}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&me&&!me.must&&!$('app').hidden){
    if(requestStream?.readyState===2)startRequestUpdates();
    else window.checkWarehouseInbox?.();
    checkLx02();
  }
});
window.chrome?.webview?.addEventListener('message',event=>{
  if(typeof event.data==='string'&&event.data.startsWith('import-folder:')&&canMoveStorage()){
    const result=event.data.slice('import-folder:'.length);
    if(result==='cancelled')return;
    message('import-folder-msg',result==='saved'?'Đã lưu. Ứng dụng sẽ kiểm tra thư mục trong ít phút.':result==='cleared'?'Đã tắt theo dõi thư mục LX02.':
      result==='denied'?'Cần quyền quản trị toàn kho.':'Chưa lưu được thư mục. Kiểm tra kết nối và quyền truy cập.',result==='saved'||result==='cleared');
    checkAutoImport();
    return;
  }
  if(typeof event.data==='string'&&event.data.startsWith('photo-folder:')&&canChoosePhotoFolder()){
    const result=event.data.slice('photo-folder:'.length);
    if(result==='cancelled')return;
    if(result==='saved'){
      clearItem();
      message('folder-result','Đã lưu thư mục dùng chung cho các máy trạm.',true);
      checkPhotoFolder();
    }else message('folder-result',result==='denied'?'Kiểm tra quyền admin và quyền đọc thư mục.':'Chưa lưu được thư mục. Kiểm tra kết nối và quyền truy cập.');
    return;
  }
  if(event.data==='open-inbox'&&me?.role==='keeper'&&!$('app').hidden)notice.querySelector('button').click();
});
$('dismiss-preview').onclick=()=>{notice.hidden=true;};
notice.querySelector('button').onclick=()=>{
  notice.hidden=true;
  for(const key of requestFilterKeys)$('rq-'+key).value='';
  requestPages.inbox=1;
  switchTab('inbox');
};
function turnStockPage(direction,keyboard=false){
  if(!direction||tabId!=='st'||$('app').hidden||stockScroller.hasAttribute('aria-busy'))return;
  const back=direction<0;
  if($(back?'prev':'next').disabled)return;
  const {scrollTop,clientHeight,scrollHeight}=stockScroller;
  if(!keyboard&&(back?scrollTop>1:scrollTop+clientHeight<scrollHeight-1))return;
  if(keyboard)stockScroller.focus({preventScroll:true});
  go(page+direction,back,keyboard);
}
// A resize, a restored row or a focus change can also emit scroll.
function noteStockGesture(direction=0){
  scrollIntent={direction,height:stockScroller.clientHeight,extent:stockScroller.scrollHeight,at:performance.now()};
}
stockScroller.addEventListener('pointerdown',e=>{
  if(e.target===stockScroller)noteStockGesture();
});
stockScroller.addEventListener('pointermove',e=>{
  if(e.buttons&&e.target===stockScroller)noteStockGesture();
});
stockScroller.addEventListener('scroll',()=>{
  const top=stockScroller.scrollTop;
  const direction=Math.sign(top-previousStockTop);
  previousStockTop=top;
  if(!scrollIntent||performance.now()-scrollIntent.at>900||
    scrollIntent.height!==stockScroller.clientHeight||scrollIntent.extent!==stockScroller.scrollHeight||
    (scrollIntent.direction&&direction!==scrollIntent.direction))return;
  turnStockPage(direction);
},{passive:true});
// An outward gesture at an existing edge (including a short last page) emits no scroll.
stockScroller.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.shiftKey||Math.abs(e.deltaX)>=Math.abs(e.deltaY))return;
  const direction=Math.sign(e.deltaY);
  noteStockGesture(direction);
  turnStockPage(direction);
},{passive:true});
let edgeSwipe;
stockScroller.addEventListener('touchstart',e=>{
  edgeSwipe=e.touches.length===1?{touch:e.touches[0],page,top:stockScroller.scrollTop}:null;
  if(edgeSwipe)noteStockGesture();
},{passive:true});
stockScroller.addEventListener('touchmove',()=>{if(edgeSwipe)noteStockGesture();},{passive:true});
stockScroller.addEventListener('touchcancel',()=>{edgeSwipe=scrollIntent=null;},{passive:true});
stockScroller.addEventListener('touchend',e=>{
  const start=edgeSwipe;edgeSwipe=null;
  if(!start||start.page!==page||start.top!==stockScroller.scrollTop||e.touches.length)return;
  const end=e.changedTouches[0],dy=start.touch.clientY-end.clientY;
  if(Math.abs(dy)>Math.max(40,Math.abs(end.clientX-start.touch.clientX)))turnStockPage(Math.sign(dy));
},{passive:true});
let lastRecordedSearch='';
let searchSave=Promise.resolve();
function recordSearch(query){
  const filters=Object.fromEntries(filterIds.filter(id=>query.get(id)?.trim()).map(id=>[id,query.get(id).trim()]));
  if(!Object.keys(filters).length){lastRecordedSearch='';return;}
  filters.exact=query.get('exact')==='1';
  const key=JSON.stringify(filters),user=me;
  if(key===lastRecordedSearch)return;
  lastRecordedSearch=key;
  searchSave=searchSave.then(()=>user===me?send('/api/search-history',filters):null).catch(()=>{
    if(user===me && key===lastRecordedSearch)lastRecordedSearch='';
  });
}
let historyRows=[],historyPage=1,historyVersion=0;
setInterval(()=>{
  if(me&&tabId==='searches'&&!document.hidden)showSearchHistory();
},15*60*1000);
const historyInputs=['hist-text','hist-from','hist-to','hist-sort'];
function resetHistory(){
  historyRows=[];historyVersion++;historyPage=1;
  for(const id of historyInputs)$(id).value=id==='hist-sort'?'new':'';
  $('hist-count').textContent='';$('hist-pages').hidden=true;message('hist-msg');
}
const historyFold=value=>value.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d');
function searchSummary(filters){
  const labels={reorder:'Điểm đặt hàng lại'};
  const parts=filterIds.filter(k=>filters[k]).map(k=>{
    const value=k==='reorder'?levelNames[filters[k]]:filters[k];
    return (stockFields[k]?.label||labels[k])+' · '+(value||filters[k]).replace(/[\r\n\t]+/g,', ');
  });
  if(filters.exact)parts.push('Khớp chính xác');
  return parts.join(' / ');
}
function renderHistory(){
  const key=historyFold($('hist-text').value.trim()),from=$('hist-from').value,to=$('hist-to').value,sort=$('hist-sort').value;
  const box=$('search-list');
  const rows=historyRows.filter(r=>(sort!=='pinned'||r.pinned)&&(!from||r.day>=from)&&(!to||r.day<=to)&&historyFold(r.summary).includes(key));
  if(sort==='frequent')rows.sort((a,b)=>b.uses-a.uses);
  const pages=Math.max(1,Math.ceil(rows.length/10));
  historyPage=Math.max(1,Math.min(historyPage,pages));
  $('hist-count').textContent=rows.length+' / '+historyRows.length+' bộ lọc · '+historyRows.filter(r=>r.pinned).length+' đã ghim';
  $('hist-clear').disabled=!historyRows.some(r=>!r.pinned);
  $('hist-pages').hidden=!rows.length;$('hist-range').textContent=num((historyPage-1)*10+1)+'–'+num(Math.min(historyPage*10,rows.length))+' / '+num(rows.length)+' dòng';$('hist-page').textContent=historyPage+' / '+pages;
  $('hist-prev').disabled=historyPage===1;$('hist-next').disabled=historyPage===pages;
  box.replaceChildren();
  if(!rows.length)box.textContent=from&&to&&from>to?'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.':historyRows.length?'Không có lượt tìm kiếm phù hợp.':'Chưa có lượt tìm kiếm.';
  for(const entry of rows.slice((historyPage-1)*10,historyPage*10)){
    const row=document.createElement('article');
    row.className='history-entry'+(entry.pinned?' pinned':'');
    row.innerHTML='<div><strong>'+esc(entry.summary)+'</strong><small>'+esc(stamp(entry.searched))+' · '+num(entry.uses)+' lần tìm</small></div>';
    const action=(label,work)=>{
      const b=document.createElement('button');b.textContent=label;b.onclick=()=>work(b);row.append(b);return b;
    };
    action(entry.pinned?'Bỏ ghim':'Ghim',b=>changeHistory(b,entry.pinned?'unpin':'pin',entry.id));
    action('Tìm lại',()=>{
      clearTimeout(timer);
      const keys=Object.keys(stockFields).filter(k=>entry.filters[k]);
      const [mode='sap',...extra]=keys;
      setStarredOnly(false);
      setSearch(mode,entry.filters[mode]||'',!!entry.filters.exact,
        Object.fromEntries(extra.map(k=>[k,entry.filters[k]])));
      setReorderLevel(entry.filters.reorder);
      page=1;lastRecordedSearch='';switchTab('st');
    }).className='primary';
    action('Xóa',b=>{if(confirm('Xóa lượt tìm kiếm này?'))changeHistory(b,'delete',entry.id);});
    box.append(row);
  }
}
function changeHistory(button,action,id){
  const user=me;
  busy(button,async()=>{
    try{
      await searchSave;if(me!==user)return;
      await send('/api/search-history',{action,id});
      if(me!==user)return;
      lastRecordedSearch='';await showSearchHistory();
    }catch(err){if(me===user)message('hist-msg',err.message);}
  }).finally(()=>{if(me===user&&tabId==='searches')renderHistory();});
}
for(const id of historyInputs)$(id).oninput=()=>{historyPage=1;renderHistory();};
$('hist-reset').onclick=()=>{for(const id of historyInputs)$(id).value=id==='hist-sort'?'new':'';historyPage=1;renderHistory();};
$('hist-prev').onclick=()=>{historyPage--;renderHistory();};
$('hist-next').onclick=()=>{historyPage++;renderHistory();};
$('hist-clear').onclick=()=>{if(confirm('Xóa tất cả lịch sử chưa ghim của bạn, kể cả ngoài bộ lọc?'))changeHistory($('hist-clear'),'clear');};
async function showSearchHistory(){
  const user=me,seq=++historyVersion;
  try{
    await searchSave;const history=await api('/api/search-history');
    if(user!==me||tabId!=='searches'||seq!==historyVersion)return;
    historyRows=history.map(entry=>{
      const filters=JSON.parse(entry.filters);
      const day=new Date(Date.parse(entry.searched)+7*3600000).toISOString().slice(0,10);
      return {...entry,filters,day,summary:searchSummary(filters)};
    });
    message('hist-msg');renderHistory();
  }catch(err){if(user===me)message('hist-msg',err.message);}
}
// Keep one selection for the stock table, photo viewer and action buttons.
const inspector=$('inspector'), photoView=$('photo-view');
let currentItem=null, photos=[], photoIndex=0, scale=1, itemTimer, photoController;
function clearItem(){
  ops.hidePhoto();
  clearTimeout(itemTimer);
  photoController?.abort();
  currentItem=null;
  photos=[];
  photoView.close();
  inspector.hidden=$('gallery').hidden=true;
  for(const id of ['item-name','item-id','item-bin','item-level','item-stock','item-specs','photo-status','thumbnails'])$(id).replaceChildren();
  for(const id of ['main-photo','big-photo'])$(id).removeAttribute('src');
}
function displayItem(row){
  if(!row){clearItem();return;}
  if(row===currentItem && !inspector.hidden)return;
  clearItem();
  currentItem=row;
  inspector.hidden=false;
  $('item-name').title=$('item-name').textContent=row.descr||row.material;
  $('item-id').textContent=row.material;
  $('item-bin').innerHTML='Vị trí <strong>'+esc(row.bin)+'</strong>';
  $('item-request').hidden=!me.material_requests;
  $('item-cart').hidden=!ops.enabled();
  extras.drawItemMarks();
  const level=stockLevel(row),badge=$('item-level');
  badge.hidden=!level;badge.textContent=levelNames[level]||'';
  if(level)badge.dataset.stockLevel=level;else delete badge.dataset.stockLevel;
  const unit=row.uom||'';
  const facts=(id,list)=>{$(id).innerHTML=list.map(([key,val])=>'<div><dt>'+key+'</dt><dd>'+val+'</dd></div>').join('');};
  const amount=v=>esc(num(v))+' <small>'+esc(unit)+'</small>';
  facts('item-stock',[['Tồn',amount(row.qty)],
    ...(row.available_qty==null?[]:[['Đang giữ',amount(row.held_qty)],['Khả dụng',amount(row.available_qty)]])]);
  const qty=v=>v==null?'—':num(v)+' '+unit;
  const machines=row.machines||[];
  facts('item-specs',[
    ['Mã phụ tùng',row.part_no],['BM No',machines.join(', ')+(row.machineCount>machines.length?' +'+(row.machineCount-machines.length):'')],
    ['Kiểu đặt hàng',row.order_type],['Điểm đặt hàng lại',qty(row.reorder_point)],['Lô đặt tối thiểu',qty(row.min_lot_size)],
    ...(canViewPrices()?[['Giá/ĐVT',optionalQty(row.unit_price)]]:[]),
    ['Nhập gần nhất','…'],['Xuất gần nhất','…']
  ].map(([key,val])=>[key,esc(val||'—')]));
  const dates=Array.from($('item-specs').querySelectorAll('dd')).slice(-2);
  $('photo-status').textContent='Đang tìm ảnh…';
  itemTimer=setTimeout(()=>{
    photoController=new AbortController();
    const opt={signal:photoController.signal}, params=new URLSearchParams({material:row.material});
    api('/api/usage/latest-dates?'+params,opt).catch(()=>({})).then(d=>{
      if(opt.signal.aborted)return;
      dates[0].textContent=dateVN(d.last_in);
      dates[1].textContent=dateVN(d.last_out);
    });
    api('/api/stock/photos?'+params,opt).then(data=>{
      if(opt.signal.aborted)return;
      photos=data.photos.map(file=>'/api/stock/photos?'+new URLSearchParams({material:row.material,file}));
      $('photo-status').textContent=photos.length?'':'Chưa có ảnh vật tư';
      if(!photos.length)return;
      $('gallery').hidden=false;
      $('thumbnails').hidden=photos.length===1;
      photos.forEach((src,i)=>{
        const button=document.createElement('button'),img=new Image();
        img.loading='lazy';img.alt='Ảnh '+(i+1);img.src=src+'&thumb=1';img.onerror=()=>{img.onerror=null;img.src=src;};
        button.append(img);button.onclick=()=>showPhoto(i);$('thumbnails').append(button);
      });
      showPhoto(0);
    }).catch(()=>{if(!opt.signal.aborted)$('photo-status').textContent='Không tải được danh sách ảnh.';});
  },130);
}
function zoom(value){
  scale=Math.max(1,Math.min(4,value));
  $('big-photo').width=Math.round($('photo-pan').clientWidth*scale);
  $('big-photo').height=Math.round($('photo-pan').clientHeight*scale);
  $('photo-scale').textContent=Math.round(scale*100)+'%';
}
function showPhoto(index){
  if(!photos.length)return;
  photoIndex=(index+photos.length)%photos.length;
  $('photo-status').textContent='';
  $('main-photo').alt=currentItem.material+' · Ảnh '+(photoIndex+1);
  $('main-photo').src=photos[photoIndex];
  $('photo-count').textContent=(photoIndex+1)+' / '+photos.length;
  document.querySelectorAll('.photo-prev,.photo-next').forEach(b=>b.hidden=photos.length<2);
  Array.from($('thumbnails').children).forEach((b,i)=>b.setAttribute('aria-pressed',String(i===photoIndex)));
  const strip=$('thumbnails'),thumb=strip.children[photoIndex];
  strip.scrollLeft=thumb.offsetLeft-(strip.clientWidth-thumb.offsetWidth)/2;
  strip.scrollTop=thumb.offsetTop-(strip.clientHeight-thumb.offsetHeight)/2;
  if(photoView.open){
    $('big-photo').src=photos[photoIndex];$('big-photo').alt=$('main-photo').alt;zoom(1);
  }
}
$('main-photo').onerror=()=>{if(photos.length)$('photo-status').textContent='Không mở được ảnh này.';};
$('zoom-photo').onclick=()=>{photoView.showModal();showPhoto(photoIndex);};
$('photo-minus').onclick=()=>zoom(scale-.5);
$('photo-plus').onclick=()=>zoom(scale+.5);
$('photo-scale').onclick=()=>zoom(1);
window.addEventListener('resize',()=>{if(photoView.open)zoom(scale);});
for(const direction of [-1,1]){
  document.querySelectorAll(direction<0?'.photo-prev':'.photo-next').forEach(b=>b.onclick=()=>showPhoto(photoIndex+direction));
}
photoView.onkeydown=e=>{
  if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();showPhoto(photoIndex+(e.key==='ArrowLeft'?-1:1));}
};
$('item-request').onclick=()=>{if(currentItem&&me?.material_requests)quantityDialog(currentItem,false);};
$('item-history').onclick=()=>{if(currentItem)showUsage(currentItem.material);};
$('item-cart').onclick=()=>{if(currentItem)ops.add(currentItem);};
// The details pane can be widened for photos. The choice is kept on this computer.
const paneGrip=$('pane-grip'),paneKey='lx02-details-width',paneBox=inspector.parentElement;
function setPane(width){
  if(width)paneBox.style.setProperty('--pane',Math.max(320,Math.min(640,Math.round(width)))+'px');
  else paneBox.style.removeProperty('--pane');
}
function savePane(){
  const value=paneBox.style.getPropertyValue('--pane');
  try{if(value)localStorage.setItem(paneKey,parseInt(value,10));else localStorage.removeItem(paneKey);}catch{/* Resizing still works when storage is unavailable. */}
}
function restorePane(){
  let saved=0;
  try{saved=Number(localStorage.getItem(paneKey));}catch{}
  setPane(saved>=320&&saved<=640?saved:0);
}
const paneWidth=()=>inspector.getBoundingClientRect().width;
let paneDrag=null;
paneGrip.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary)return;
  e.preventDefault();paneGrip.focus({preventScroll:true});paneGrip.setPointerCapture(e.pointerId);
  paneDrag={x:e.clientX,width:paneWidth()};paneGrip.classList.add('dragging');
};
paneGrip.onpointermove=e=>{if(paneDrag&&e.clientX!==paneDrag.x){paneDrag.moved=true;setPane(paneDrag.width+paneDrag.x-e.clientX);}};
paneGrip.onlostpointercapture=()=>{if(paneDrag?.moved)savePane();paneDrag=null;paneGrip.classList.remove('dragging');};
paneGrip.ondblclick=()=>{setPane(0);savePane();};
paneGrip.onkeydown=e=>{
  const step={ArrowLeft:16,ArrowRight:-16}[e.key];
  if(!step&&e.key!=='Home'&&e.key!=='End')return;
  e.preventDefault();
  setPane(step?paneWidth()+step:e.key==='Home'?320:640);savePane();
};
new ResizeObserver(()=>paneGrip.setAttribute('aria-valuenow',Math.round(paneWidth()))).observe(inspector);
$('hide-inspector').onclick=()=>{if(closeItemSheet())return;clearItem();stockScroller.focus({preventScroll:true});};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('dialog[open]')&&closeItemSheet())e.preventDefault();
});
stockScroller.addEventListener('keydown',e=>{
  if(!rows.length||stockScroller.hasAttribute('aria-busy'))return;
  if(['PageUp','PageDown','Home','End'].includes(e.key))noteStockGesture();
  if(!['ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();
  scrollIntent=null;
  const direction=e.key==='ArrowUp'?-1:1;
  const active=e.target.closest('tr[data-index]')||$('rows').querySelector('.menu-target');
  const index=active?Number(active.dataset.index)+direction:0;
  const tr=$('rows').children[index];
  if(!tr)return turnStockPage(direction,true);
  selectStockRow(tr);
  tr.querySelector('.stock-code').focus({preventScroll:true});
  const bounds=tr.getBoundingClientRect(),head=$('thead').querySelector('th').getBoundingClientRect();
  const bottom=stockScroller.getBoundingClientRect().top+stockScroller.clientTop+stockScroller.clientHeight;
  if(bounds.top<head.bottom)stockScroller.scrollTop+=bounds.top-head.bottom;
  else if(bounds.bottom>bottom)stockScroller.scrollTop+=bounds.bottom-bottom;
});

const ops=inventoryOperations();
const extras=warehouseExtras();
sortUI();boot();
