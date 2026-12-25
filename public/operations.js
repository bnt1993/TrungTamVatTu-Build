'use strict';
function inventoryOperations(){
  const enabled=()=>!!me?.material_requests&&!!me.server_version;
  const admin=()=>me?.role==='admin'&&!me.scope;
  const toast=document.createElement('div');
  toast.id='feedback';toast.setAttribute('role','status');toast.hidden=true;
  let toastTimeout;
  function flash(text,kind='success'){
    if(!text)return;
    clearTimeout(toastTimeout);
    const surface=Array.from(document.querySelectorAll('dialog[open]')).at(-1)||document.body;
    surface.append(toast);toast.hidden=true;
    void toast.offsetWidth;
    toast.hidden=false;toast.className=kind;
    toast.textContent=({success:'✓  ',warn:'!  ',error:'×  '})[kind]+text;
    toastTimeout=setTimeout(()=>{toast.hidden=true;},kind==='success'?3000:5000);
  }
  function notify(id,text,ok){
    if(!text||id==='copy-status'||/Đang |…$/.test(text)||!$(id).getClientRects().length)return;
    if(id==='stock-msg'||id==='quantity-error'||id==='cart-error'||id==='copy-error'||id==='slip-error'||/-msg$|-message$|-result$/.test(id))
      flash(text,ok?'success':/vượt|nhập số trang|tối đa/i.test(text)?'warn':'error');
  }

  const vnTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const vnDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'});
  function updateClock(){
    const time=vnTime.format(new Date()),[h,m,s]=time.split(':').map(Number);
    const t=h*3600+m*60+s;
    const end=[21600,52200,82800,108000].find(v=>v>t);
    const remaining=end-t,fmt=v=>String(v).padStart(2,'0');
    $('vn-time').textContent=time.slice(0,5);
    $('vn-seconds').textContent=time.slice(5);
    $('time-left').textContent=(t<21600||t>=82800?'Vào ca sau ':'Còn ')+fmt(Math.floor(remaining/3600))+':'+fmt(Math.floor(remaining/60)%60)+':'+fmt(remaining%60);
    const hours=Math.floor(remaining/3600),minutes=Math.floor(remaining/60)%60;
    const left=(hours?hours+' giờ ':'')+(minutes||!hours?minutes+(hours?'':' phút'):'');
    $('shift-left').textContent=(t<21600||t>=82800?'Vào ca sau ':'Đến '+(end===52200?'14:30':'23:00')+', còn ')+left.trim();
    if(lastSync&&vnDay.format(new Date())!==dayChecked)checkSync();
  }
  setInterval(updateClock,1000);
  let heartbeat,controller,connected=null,lastSync='',dayChecked='',syncWarned=false;
  function checkSync(){
    dayChecked=vnDay.format(new Date());
    const stale=!lastSync||vnDay.format(new Date(lastSync))<dayChecked;
    const info=lastSync?'LX02 · '+stamp(lastSync):'Chưa có lịch sử nhập LX02';
    $('sync-summary').textContent=info+(stale?' · Hôm nay chưa cập nhật tồn kho.':' · Đã cập nhật hôm nay.');
    $('last').classList.toggle('stale',stale);
    $('last').title=$('sync-summary').textContent;
    $('last').textContent=!lastSync?'Chưa có lịch sử nhập LX02':stale?'Hôm nay chưa nhập LX02, lần cuối '+stamp(lastSync):
      'LX02 nhập lúc '+vnTime.format(new Date(lastSync)).slice(0,5)+' hôm nay';
    if(stale&&!syncWarned&&tabId==='st')flash('Tồn kho chưa được cập nhật hôm nay.','warn');
    syncWarned=stale;
  }
  function status(state,label){
    $('server-status').dataset.state=state;
    $('connection-state').textContent=label.split(' · ')[0];
    $('server-status').title=label+' · Xem trạng thái hệ thống';
    $('connection-summary').textContent=label;
  }
  async function online(){
    if(!admin()||!$('system-dialog').open)return;
    const user=me;
    try{
      const people=await api('/api/online');
      if(user!==me||!$('system-dialog').open)return;
      $('online-list').innerHTML=people.map(p=>'<div class="online-row"><div><strong>'+esc(p.name)+'</strong><small>'+esc(p.id)+' · '+esc(roles[p.role])+' · '+num(p.devices)+' phiên</small></div><time>'+vnTime.format(new Date(p.seen))+'</time>'+
        (p.id===me.id?'<span>Bạn</span>':'<button data-end="'+esc(p.id)+'">Ngắt phiên</button>')+'</div>').join('')||'Chưa có tài khoản trực tuyến.';
    }catch(e){if(me===user)$('online-list').textContent=e.message;}
  }
  $('online-list').onclick=async e=>{
    const b=e.target.closest('[data-end]');
    if(!b||!admin()||!confirm('Đăng xuất '+b.dataset.end+' trên tất cả thiết bị?'))return;
    try{await send('/api/online/end',{id:b.dataset.end});await online();flash('Đã ngắt phiên '+b.dataset.end);}
    catch(error){flash(error.message,'error');}
  };
  async function ping(){
    if(!enabled()||controller)return;
    const user=me,own=controller=new AbortController(),started=performance.now();
    const timeout=setTimeout(()=>own.abort(),6000);
    clearTimeout(heartbeat);
    try{
      const reply=await api('/api/presence',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:own.signal});
      if(user!==me)return;
      if(reply.id!==user.id){clearSession();show('login');return;}
      const latency=Math.round(performance.now()-started);
      status(latency>1400?'slow':'ok',(latency>1400?'Kết nối chậm':'Đã kết nối')+' · '+latency+' ms');
      if(connected===false){
        flash('Đã kết nối lại máy chủ.');
        if(!document.querySelector('dialog[open]')&&tabId==='st'&&!stockScroller.hasAttribute('aria-busy'))load();
        if(tabId==='requests'||tabId==='inbox')refreshRequests(tabId);
        window.checkWarehouseInbox?.();
      }
      connected=true;online();
    }catch(error){
      if(user!==me)return;
      if(connected!==false)flash('Mất kết nối. Đang tự kết nối lại…','error');
      connected=false;status('offline','Mất kết nối · Đang thử lại');
    }finally{
      clearTimeout(timeout);
      if(controller===own){
        controller=null;
        if(me===user)heartbeat=setTimeout(ping,connected?25000:5000);
      }
    }
  }
  window.addEventListener('online',ping);
  window.addEventListener('offline',()=>{if(enabled()){connected=false;status('offline','Thiết bị ngoại tuyến');ping();}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)ping();});
  $('server-status').onclick=()=>{
    $('online-panel').hidden=!admin();$('system-dialog').showModal();ping();
  };
  $('check-server').onclick=ping;

  // Keep hover tools outside the table so they never resize a column.
  const quick=$('stock-quick'),preview=$('photo-hover'),hints=$('stock-hints');
  let target,quickTimeout,quickShow,previewTimeout;
  function hideQuick(){clearTimeout(quickTimeout);clearTimeout(quickShow);quick.hidden=true;target=null;}
  function delayHide(){clearTimeout(quickTimeout);quickTimeout=setTimeout(hideQuick,200);}
  quick.onmouseenter=()=>clearTimeout(quickTimeout);
  quick.onmouseleave=delayHide;
  $('rows').addEventListener('pointerover',e=>{
    if(e.pointerType==='touch'||$('rows').inert||!$('material-menu').hidden)return;
    const tr=e.target.closest('tr[data-index]');if(!tr)return;
    clearTimeout(quickTimeout);
    if(target===tr)return;
    hideQuick();target=tr;
    quickShow=setTimeout(()=>{
      if(!tr.isConnected||!tr.matches(':hover')||$('rows').inert||document.querySelector('dialog[open]'))return hideQuick();
      const row=rows[Number(tr.dataset.index)];
      quick.querySelector('[data-quick=request]').hidden=quick.querySelector('[data-quick=add]').hidden=!enabled();
      quick.querySelector('[data-quick=copy]').title='Sao chép '+row.material;
      quick.querySelector('strong').textContent=row.material;
      quick.hidden=false;
      const r=tr.getBoundingClientRect(),v=stockScroller.getBoundingClientRect();
      quick.style.left=Math.max(4,Math.min(innerWidth-quick.offsetWidth-6,v.right-quick.offsetWidth-12))+'px';
      quick.style.top=(r.top-quick.offsetHeight<0?r.bottom:r.top-quick.offsetHeight)+'px';
    },180);
  });
  $('rows').addEventListener('pointerleave',delayHide);
  $('rows').addEventListener('contextmenu',hideQuick);
  quick.onclick=e=>{
    const op=e.target.closest('[data-quick]')?.dataset.quick,tr=target;
    if(!op||!tr?.isConnected||$('rows').inert)return;
    const row=rows[Number(tr.dataset.index)];hideQuick();selectStockRow(tr);
    if(op==='copy')copy(row.material,true);
    if(op==='request')quantityDialog(row,false);
    if(op==='history')showUsage(row.material);
    if(op==='add')add(row);
  };
  function hidePhoto(){clearTimeout(previewTimeout);preview.hidden=true;preview.querySelector('img').removeAttribute('src');}
  $('zoom-photo').addEventListener('pointerenter',e=>{
    if(e.pointerType==='touch'||!currentItem||!photos.length||innerWidth<981)return;
    previewTimeout=setTimeout(()=>{
      const r=$('inspector').getBoundingClientRect();
      if(!currentItem||!photos.length||r.left<320||document.querySelector('dialog[open]'))return;
      preview.querySelector('img').src=$('main-photo').src;
      preview.querySelector('strong').textContent=currentItem.material+' · '+(currentItem.descr||'');
      preview.style.right=(innerWidth-r.left+10)+'px';
      preview.style.width=Math.min(610,r.left-24,innerHeight*.8)+'px';
      preview.hidden=false;
    },260);
  });
  for(const type of ['pointerleave','click'])$('zoom-photo').addEventListener(type,hidePhoto);
  for(const type of ['scroll','resize'])window.addEventListener(type,e=>{
    if(e.target instanceof Node&&hints.contains(e.target))return;
    hideQuick();hidePhoto();hideHints();
  },true);
  let hintInput,highlight=-1,hintRows=[],sheet=[];
  function hideHints(){
    hints.hidden=true;highlight=-1;
    if(hintInput){hintInput.setAttribute('aria-expanded','false');hintInput.removeAttribute('aria-activedescendant');}
  }
  function chooseHint(index){
    const r=hintRows[index];if(!r)return;
    hideHints();hintInput=null;
    setSearch('sap',r.material,true);page=1;load();
  }
  function stock(data){
    lastSync=data.last.at||'';checkSync();
    const input=hintInput;
    if(!input||document.activeElement!==input||!input.value.trim()||!data.rows.length||tabId!=='st'||input.value.trim().includes('\n')||(searchMode()==='sap'&&/[,;\s]/.test(input.value.trim())))return;
    hintRows=Array.from(new Map(data.rows.map(r=>[r.material,r])).values()).slice(0,6);
    hints.innerHTML=hintRows.map((r,i)=>'<button type="button" role="option" tabindex="-1" id="hint-'+i+'" data-hint="'+i+'"><b>'+esc(r.material)+'</b><span>'+esc(r.descr||'—')+'</span><small>'+esc(r.part_no||'')+'</small></button>').join('');
    const box=input.getBoundingClientRect();
    hints.style.left=Math.max(6,Math.min(box.left,innerWidth-468))+'px';
    hints.style.top=box.bottom+4+'px';hints.style.maxHeight=Math.max(80,innerHeight-box.bottom-14)+'px';
    hints.hidden=false;input.setAttribute('aria-expanded','true');
  }
  hints.onmousedown=e=>e.preventDefault();
  hints.onclick=e=>{const b=e.target.closest('[data-hint]');if(b)chooseHint(Number(b.dataset.hint));};
  {
    const input=searchBox;
    input.setAttribute('aria-controls','stock-hints');input.setAttribute('aria-autocomplete','list');input.autocomplete='off';
    input.addEventListener('input',()=>{hideHints();hintInput=input;});
    input.addEventListener('blur',()=>{hideHints();hintInput=null;});
    input.addEventListener('keydown',e=>{
      if(hints.hidden||e.isComposing)return;
      if(e.key==='Escape'){hideHints();return;}
      if(e.key==='Enter'&&highlight>=0){e.preventDefault();chooseHint(highlight);return;}
      if(!['ArrowDown','ArrowUp'].includes(e.key))return;
      e.preventDefault();highlight=(highlight+(e.key==='ArrowDown'?1:highlight<0?0:-1)+hintRows.length)%hintRows.length;
      [...hints.children].forEach((el,i)=>el.setAttribute('aria-selected',String(i===highlight)));
      input.setAttribute('aria-activedescendant','hint-'+highlight);
      hints.children[highlight].scrollIntoView({block:'nearest'});
    });
  }
  let pasteField='sap';
  function pastedValues(){
    const column=Number($('excel-column').value)||0;
    const unique=new Map();
    for(const row of sheet.slice($('excel-header').checked?1:0)){
      const cell=row[column]||'';
      for(const value of pasteField==='sap'?cell.split(/[,;\s]+/):[cell]){
        const key=pasteField==='sap'?value:value.toLowerCase();
        if(value&&!unique.has(key))unique.set(key,value);
      }
    }
    return [...unique.values()];
  }
  function applyValues(){
    const values=pastedValues(),field=stockFields[pasteField];
    if(!values.length||values.length>100||values.some(v=>[...v].length>field.limit)){
      flash(field.label+' cần 1–100 giá trị khác nhau, tối đa '+field.limit+' ký tự mỗi dòng.','warn');
      return;
    }
    if($('excel-paste').open)$('excel-paste').close();
    hideHints();hintInput=null;
    const target=searchBox;
    target.value=values.join('\n');
    target.scrollTop=0;
    if(pasteField==='sap')$('f-exact').checked=true;
    page=1;load();
    flash('Đã dán '+values.length+' giá trị vào ô '+field.label+(pasteField==='sap'?' · Khớp chính xác':''));
    sheet=[];
  }
  function previewValues(){
    const values=pastedValues();
    $('excel-preview').textContent=values.length+' giá trị khác nhau · '+values.slice(0,5).join(' / ')+(values.length>5?'…':'');
  }
  $('excel-column').onchange=$('excel-header').onchange=previewValues;
  $('excel-apply').onclick=applyValues;
  {
    const input=searchBox;
    input.title='Dán cột Excel, mỗi dòng một giá trị. Tối đa 100 giá trị khác nhau.';
    input.addEventListener('paste',e=>{
      const key=searchMode(),field=stockFields[key];
      const raw=e.clipboardData?.getData('text/plain')||'';
      if(!/[\n\r\t]/.test(raw))return;
      e.preventDefault();
      if(raw.length>500000){flash('Hãy dán vùng nhỏ hơn, tối đa 100 giá trị khác nhau.','warn');return;}
      const table=raw.split(/\r\n?|\n/).filter(r=>r.trim()).map(r=>r.split('\t').map(s=>
        s.trim().replace(/^="([^"]+)"$/,'$1').replace(/^'(?=\d)/,'').replace(/^"(.*)"$/,(_,v)=>v.replace(/""/g,'"')).trim()));
      if(!table.length)return;
      const count=table.reduce((v,r)=>Math.max(v,r.length),0);
      if(table.length>10000||count>256){flash('Hãy thu hẹp vùng Excel và chỉ chọn cột cần tìm.','warn');return;}
      sheet=table;pasteField=key;
      const col=table[0].findIndex(v=>field.header.test(v));
      $('excel-label').textContent='Chọn cột cho ô '+field.label;
      $('excel-column').innerHTML=Array.from({length:count},(_,i)=>'<option value="'+i+'">Cột '+(i+1)+' · '+esc((table[0][i]||'').slice(0,60))+'</option>').join('');
      $('excel-column').value=String(Math.max(0,col));
      $('excel-header').checked=col>=0&&table.length>1;
      if(count===1)applyValues();
      else{previewValues();$('excel-paste').showModal();}
    });
  }

  const randomId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const emptyCart=()=>({id:randomId(),items:[],note:'',due:''});
  const key=()=> 'lx02-cart-v1-'+JSON.stringify([me.id,me.scope,me.role]);
  let cart,sending=false;
  function updateCartBadge(){
    $('cart-count').textContent=cart.items.length;
    $('cart-open').setAttribute('aria-label','Giỏ vật tư, '+cart.items.length+' dòng');
  }
  function saveCart(){
    updateCartBadge();
    try{
      if(cart.items.length)localStorage.setItem(key(),JSON.stringify(cart));else localStorage.removeItem(key());
    }catch{flash('Trình duyệt không lưu được giỏ. Hãy giữ trang này mở.','warn');}
  }
  function add(row,qty=1,type=null,note='',due=''){
    if(!enabled()||sending||!rows.includes(row)||$('rows').inert)return;
    const available=stockLimit(row);
    const item=cart.items.find(r=>r.material===row.material&&r.bin===row.bin&&r.uom===(row.uom||''));
    if(note&&cart.note&&cart.note!==note)return flash('Giỏ đã có ghi chú chung khác. Hãy sửa ghi chú trong giỏ.','warn');
    if(item){item.qty=Number(item.qty||0)+qty;item.available=available;if(type)item.request_type=type;}
    else{
      if(cart.items.length>=50)return flash('Giỏ đã đạt 50 dòng.','warn');
      cart.items.push({material:row.material,bin:row.bin,uom:row.uom||'',available,descr:row.descr,qty,request_type:type||'receive'});
    }
    if(note)cart.note=note;
    if(due&&type==='loan')cart.due=due;
    saveCart();
    const over=(item?.qty||qty)>available;
    setTimeout(()=>flash(row.material+' · '+(over?'Số lượng trong giỏ vượt tồn khả dụng tại Bin.':'Đã thêm vào giỏ'),over?'warn':'success'),0);
    return true;
  }
  function summarize(){
    $('cart-due-field').hidden=!cart.items.some(r=>r.request_type==='loan');
    const totals=new Map();
    cart.items.forEach((r,i)=>{
      const u=r.uom||'ĐV';
      totals.set(u,(totals.get(u)||0)+Number(r.qty||0));
      const warning=$('cart-lines').children[i].querySelector('.line-warning');
      warning.textContent=Number(r.qty)>r.available?'Vượt tồn':'';
    });
    $('cart-summary').textContent=cart.items.length+' dòng · '+Array.from(totals,([unit,v])=>num(v)+' '+unit).join(' · ');
    $('cart-send').disabled=$('cart-template').disabled=sending||!cart.items.length;
  }
  function drawCart(){
    $('cart-lines').innerHTML=cart.items.map((r,i)=>'<div class="cart-line" data-line="'+i+'"><div><b>'+esc(r.material)+'</b> · Bin '+esc(r.bin)+'<small>'+esc(r.descr||'')+'</small><small>Khả dụng lúc chọn '+num(r.available)+' '+esc(r.uom)+' <strong class="line-warning"></strong></small></div>'+
      '<select aria-label="Loại yêu cầu '+esc(r.material)+'"><option value="receive">Nhận</option><option value="loan" '+(r.request_type==='loan'?'selected':'')+'>Mượn</option></select>'+
      '<div class="step"><button data-delta="-1" aria-label="Giảm">−</button><input type="number" min="0" step="any" required aria-label="Số lượng '+esc(r.material)+'" value="'+esc(r.qty)+'"><button data-delta="1" aria-label="Tăng">+</button></div><button data-remove-line aria-label="Bỏ '+esc(r.material)+'">×</button></div>').join('')||
      '<p>Chọn “+ Giỏ” trên dòng vật tư hoặc “Thêm vào giỏ” trong menu chuột phải.</p>';
    $('cart-note').value=cart.note;$('cart-due').value=cart.due||'';
    $('cart-lines').inert=$('cart-note').disabled=$('cart-due').disabled=sending;
    summarize();
  }
  $('cart-open').onclick=()=>{drawCart();$('cart-dialog').showModal();};
  $('cart-lines').oninput=e=>{
    const line=cart.items[e.target.closest('[data-line]').dataset.line];
    if(e.target.tagName==='SELECT')line.request_type=e.target.value;else line.qty=e.target.value===''?'':Number(e.target.value);
    summarize();saveCart();
  };
  $('cart-lines').onclick=e=>{
    const b=e.target.closest('button');if(!b||sending)return;
    const i=Number(b.closest('[data-line]').dataset.line);
    if(b.hasAttribute('data-remove-line'))cart.items.splice(i,1);
    else cart.items[i].qty=Math.max(1,Number(cart.items[i].qty)+Number(b.dataset.delta));
    if(!cart.items.length){cart=emptyCart();message('cart-error');}
    saveCart();drawCart();
  };
  $('cart-template').onclick=()=>{
    const days=cart.due?Math.max(0,Math.round((Date.parse(cart.due)-Date.parse(dayVN()))/86400000)):null;
    extras.saveTemplate(cart.items.map(({material,bin,uom,descr,qty,request_type})=>({material,bin,uom,descr,qty,request_type,days})),cart.note);
  };
  $('cart-note').oninput=e=>{cart.note=e.target.value;saveCart();};
  $('cart-due').oninput=e=>{cart.due=e.target.value;saveCart();};
  $('cart-send').onclick=async()=>{
    if(!cart.items.length||sending||!me)return;
    const user=me,active=cart;
    if(cart.items.some(r=>!Number.isFinite(r.qty)||r.qty<=0))return message('cart-error','Số lượng từng dòng phải lớn hơn 0.');
    const exceeds=cart.items.some(r=>r.qty>r.available);
    if(exceeds&&!confirm('Có dòng vượt tồn khả dụng tại Bin. Vẫn gửi để thủ kho kiểm tra?'))return;
    sending=true;drawCart();message('cart-error');
    try{
      const result=await send('/api/requests/cart',{client_id:active.id,note:active.note,due_date:active.items.some(r=>r.request_type==='loan')?active.due||undefined:undefined,accept_over:exceeds,balances:active.items.map(r=>r.available),
        items:active.items.map(({material,bin,uom,qty,request_type})=>({material,bin,uom,qty,request_type}))});
      if(user!==me||active!==cart)return;
      if(result.stock){
        active.items.forEach((r,i)=>r.available=result.stock[i]);
        saveCart();message('cart-error','Tồn kho đã thay đổi. Kiểm tra các dòng vượt tồn rồi gửi lại.');return;
      }
      cart=emptyCart();saveCart();$('cart-dialog').close();
      flash((result.replayed?'Đã ghi nhận trước đó · Phiếu G':'Đã ghi nhận phiếu G')+result.id+' · '+result.count+' dòng');
      if(tabId==='inbox'||tabId==='requests')refreshRequests(tabId);
    }catch(error){
      if(me===user)message('cart-error',error.message+(error.status?'':' Hãy thử lại với giỏ này.'));
    }finally{if(user===me){sending=false;drawCart();}}
  };
  // Send a whole old slip again as a new one. Only the quantities can change.
  let slipCopy=null;
  function summarizeCopy(){
    const used=slipCopy.items.filter(r=>r.qty>0);
    slipCopy.items.forEach((r,i)=>{
      $('copy-lines').children[i].querySelector('.line-warning').textContent=r.missing?'Không còn trong tồn kho':r.qty>r.available?'Vượt tồn':'';
    });
    $('copy-summary').textContent='Sẽ gửi '+used.length+' / '+slipCopy.items.length+' dòng';
    $('copy-send').disabled=slipCopy.sending||!used.length;
  }
  function drawCopy(){
    $('copy-lines').innerHTML=slipCopy.items.map((r,i)=>'<div class="copy-line" data-line="'+i+'"><div><b>'+esc(r.material)+'</b> · Bin '+esc(r.bin)+' · '+(r.request_type==='loan'?'Mượn':'Nhận')+
      '<small>'+esc(r.descr||'')+'</small><small>'+(r.missing?'':'Khả dụng '+num(r.available)+' '+esc(r.uom)+' ')+(r.dropped?'· '+r.dropped+' ở phiếu cũ ':'')+'<strong class="line-warning"></strong></small></div>'+
      '<div class="step"><button type="button" data-delta="-1" aria-label="Giảm"'+(r.missing?' disabled':'')+'>−</button><input type="number" min="0" step="any" aria-label="Số lượng '+esc(r.material)+'" value="'+esc(r.qty)+'"'+(r.missing?' disabled':'')+'>'+
      '<button type="button" data-delta="1" aria-label="Tăng"'+(r.missing?' disabled':'')+'>+</button></div></div>').join('');
    summarizeCopy();
  }
  // The lines of an old slip. A partial issue split one line in two, so join them again.
  function linesOf(list){
    const lines=new Map();
    for(const r of list){
      const id=JSON.stringify([r.material,r.bin,r.uom||'']),dropped=r.deleted_by?'Đã xóa':r.cancelled_by?'Đã hủy':'';
      const line=lines.get(id)||{material:r.material,bin:r.bin,uom:r.uom||'',descr:r.descr,request_type:r.request_type,due:loanDue(r),qty:0,dropped};
      // Lines removed or cancelled on the old slip start at 0, so they are not sent by accident.
      if(!dropped){line.qty=Number((line.qty+r.qty).toFixed(6));line.dropped='';}
      lines.set(id,line);
    }
    // One slip has one note, so join notes that were edited later.
    const note=Array.from(new Set(list.map(r=>r.note).filter(Boolean))).join(' · ').slice(0,500);
    return {lines:Array.from(lines.values()),note};
  }
  async function openCopy(from,lines,note,partial=false){
    const user=me;
    try{
      const found=await stockFor(lines);
      if(me!==user||document.querySelector('dialog[open]'))return;
      const items=lines.map((r,i)=>({...r,missing:!found[i],available:found[i]?stockLimit(found[i]):0,qty:found[i]?r.qty:0}));
      // One slip also has one due date: keep the earliest.
      const due=items.map(r=>r.request_type==='loan'&&r.due).filter(Boolean).sort()[0];
      slipCopy={id:randomId(),from,items,note,due,sending:false};
      $('copy-title').textContent='Tạo lại từ '+from;
      $('copy-note').textContent=[note&&'Ghi chú: '+note,due&&'Hạn trả dòng mượn: '+dateVN(due),
        partial&&'Chỉ gồm các Bin bạn được cấp quyền.'].filter(Boolean).join('\n');
      message('copy-error');drawCopy();$('copy-dialog').showModal();
      $('copy-lines').querySelector('input:enabled')?.select();
    }catch(error){if(me===user)flash(error.message,'error');}
  }
  async function copySlip(id){
    const user=me;
    try{
      const d=await api('/api/requests/slip?id='+encodeURIComponent(id));
      if(me!==user)return;
      const {lines,note}=linesOf(d.rows);
      await openCopy('phiếu '+d.number,lines,note,d.partial);
    }catch(error){if(me===user)flash(error.message,'error');}
  }
  $('copy-lines').oninput=e=>{
    slipCopy.items[e.target.closest('[data-line]').dataset.line].qty=e.target.valueAsNumber||0;summarizeCopy();
  };
  $('copy-lines').onclick=e=>{
    const b=e.target.closest('[data-delta]');if(!b||slipCopy.sending)return;
    const line=slipCopy.items[b.closest('[data-line]').dataset.line];
    line.qty=Math.max(0,Number((line.qty+Number(b.dataset.delta)).toFixed(6)));
    b.parentElement.querySelector('input').value=line.qty;summarizeCopy();
  };
  $('copy-send').onclick=async()=>{
    const active=slipCopy,user=me;
    if(!active||active.sending||!user)return;
    if(active.items.some(r=>r.qty<0))return message('copy-error','Số lượng không được nhỏ hơn 0.');
    const used=active.items.filter(r=>r.qty>0),exceeds=used.some(r=>r.qty>r.available);
    if(!used.length||(exceeds&&!confirm('Có dòng vượt tồn khả dụng tại Bin. Vẫn gửi để thủ kho kiểm tra?')))return;
    active.sending=true;summarizeCopy();message('copy-error');
    try{
      const result=await send('/api/requests/cart',{client_id:active.id,note:active.note,due_date:active.due,accept_over:exceeds,balances:used.map(r=>r.available),
        items:used.map(({material,bin,uom,qty,request_type})=>({material,bin,uom,qty,request_type}))});
      if(user!==me||active!==slipCopy)return;
      if(result.stock){
        used.forEach((r,i)=>r.available=result.stock[i]);
        active.sending=false;drawCopy();message('copy-error','Tồn kho đã thay đổi. Kiểm tra các dòng vượt tồn rồi gửi lại.');return;
      }
      $('copy-dialog').close();
      flash((result.replayed?'Đã ghi nhận trước đó · Phiếu G':'Đã tạo phiếu G')+result.id+' từ '+active.from+' · '+result.count+' dòng');
      if(tabId==='inbox'||tabId==='requests')refreshRequests(tabId);
    }catch(error){
      if(user===me&&active===slipCopy)message('copy-error',error.message+(error.status?'':' Hãy gửi lại ngay trên phiếu này.'));
    }finally{if(active===slipCopy){active.sending=false;summarizeCopy();}}
  };
  const slip=$('slip-dialog');
  let slipId,version=0,documentData,slipRefresh;
  const pendingRows=d=>d.rows.filter(r=>requestState(r)==='pending').map(r=>[r.id,r.revision]);
  function slipButton(row){
    return enabled()?'<button type="button" class="slip-link" title="Xem và in phiếu QR" data-slip="'+(row.cart_id?'G'+row.cart_id:row.id)+'">'+esc(row.id)+(row.cart_id?'<small>G'+row.cart_id+'</small>':'')+'</button>':esc(row.id);
  }
  function renderSlip(d){
    const first=d.rows[0],pending=pendingRows(d);
    const sharedNote=first.note&&d.rows.every(r=>r.note===first.note)?first.note:'';
    $('slip-title').textContent='Phiếu cấp phát · '+d.number;
    $('slip-content').innerHTML='<div class="slip-head"><div><strong>'+esc(first.owner_label||first.owner)+'</strong><p>'+esc(stamp(first.created))+' · '+(d.rows.length-pending.length)+'/'+d.rows.length+' dòng đã xử lý</p>'+
      (d.partial?'<b>Chỉ hiển thị các Bin được cấp quyền</b>':'')+(sharedNote?'<p class="slip-note">Ghi chú · '+esc(sharedNote)+'</p>':'')+'</div><canvas aria-label="Mã QR của phiếu"></canvas></div>'+
      '<div class="slip-table"><table><thead><tr><th>Mã SAP</th><th>Bin</th><th>Số lượng</th><th>Loại</th><th>Trạng thái</th></tr></thead><tbody>'+
      d.rows.map(r=>'<tr><td>'+esc(r.material)+'</td><td>'+esc(r.bin)+'</td><td>'+num(r.qty)+' '+esc(r.uom)+(r.asked_qty?'<br><small>Xin '+num(r.asked_qty)+'</small>':'')+'</td><td>'+(r.request_type==='loan'?'Mượn'+(r.due_date?'<br><small>Hạn trả '+esc(dateVN(r.due_date))+'</small>':''):'Nhận')+'</td><td>'+esc(requestLabels[requestState(r)])+'</td></tr>'+
      (r.deleted_by?'<tr><td colspan="5" class="slip-note">Lý do xóa · '+esc(r.delete_reason)+'</td></tr>':'')+
      (!sharedNote&&r.note?'<tr><td colspan="5" class="slip-note">'+esc(r.note)+'</td></tr>':'')).join('')+
      '</tbody></table></div><div class="signatures"><span>Người nhận</span><span>Thủ kho</span></div>';
    const canvas=slip.querySelector('canvas'),ctx=canvas.getContext('2d');
    canvas.width=canvas.height=(d.qr.length+8)*6;
    ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='black';
    d.qr.forEach((line,y)=>[...line].forEach((bit,x)=>{if(bit==='1')ctx.fillRect(24+x*6,24+y*6,6,6);}));
    $('slip-approve').hidden=!d.approve||!pending.length;
    $('slip-approve').textContent='Xác nhận '+pending.length+' dòng chờ';
    $('slip-print').disabled=false;
  }
  async function openSlip(id,refresh=false){
    const seq=++version,user=me;
    if(!refresh){
      clearInterval(slipRefresh);
      slipRefresh=setInterval(()=>{if(slip.open&&!document.hidden)openSlip(slipId,true);},15000);
      slipId=id;documentData=null;
      $('slip-approve').hidden=true;$('slip-print').disabled=true;
      $('slip-content').textContent='Đang tải phiếu…';$('slip-title').textContent='Phiếu cấp phát';
      if(!slip.open)slip.showModal();
    }
    try{
      const d=await api('/api/requests/slip?id='+encodeURIComponent(id));
      if(seq!==version||me!==user||!slip.open)return;
      message('slip-error');
      if(JSON.stringify(d.rows)!==JSON.stringify(documentData?.rows))renderSlip(d);
      documentData=d;
    }catch(error){
      if(seq===version&&me===user){documentData=null;$('slip-approve').hidden=true;$('slip-print').disabled=true;
        $('slip-content').textContent='';message('slip-error',error.message);}
    }
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-slip]');if(b)openSlip(b.dataset.slip);
  });
  function updateSlip(list){
    if(!slip.open||!documentData)return;
    const rowsNow=documentData.rows;
    const changed=list.some(r=>rowsNow.some(old=>r.id===old.id&&r.revision!==old.revision));
    if(changed)openSlip(slipId,true);
  }
  slip.addEventListener('close',()=>{version++;documentData=null;clearInterval(slipRefresh);});
  $('slip-print').onclick=()=>window.print();
  $('slip-approve').onclick=()=>busy($('slip-approve'),async()=>{
    const current=documentData;
    if(!current?.approve)return;
    let reason;
    if(current.rows.some(r=>requestState(r)==='pending'&&r.owner===me.id)){
      reason=prompt('Phiếu '+current.number+' là của bạn. Nhập lý do tự duyệt:')?.trim();
      if(!reason)return;
    }else if(!confirm('Xác nhận tất cả các dòng chờ trong phiếu '+current.number+'?'))return;
    try{
      const [first]=pendingRows(current);
      const result=current.cart?await send('/api/requests/confirm-cart',{cart:current.cart,pending:pendingRows(current),reason}):
        {count:1,...await send('/api/requests',{action:'confirm',id:first[0],revision:first[1],reason})};
      if(slip.open&&slipId)await openSlip(slipId,true);
      if(['inbox','requests'].includes(tabId))refreshRequests(tabId);
      flash('Đã xác nhận '+result.count+' dòng · '+current.number);
    }catch(error){message('slip-error',error.message);}
  });
  function start(){
    updateClock();status('slow','Đang kiểm tra kết nối');
    $('cart-open').hidden=!enabled();
    if(!enabled()){
      status('unknown','Chưa có thông tin kết nối');
      return;
    }
    cart=emptyCart();
    try{
      const saved=JSON.parse(localStorage.getItem(key()));
      if(saved&&Array.isArray(saved.items)&&saved.items.length<=50&&saved.items.every(i=>i&&typeof i.material==='string')&&/^[\da-f]{32}$/.test(saved.id))cart=saved;
    }catch{}
    updateCartBadge();
    ping();
  }
  function tabChanged(){hideQuick();hidePhoto();hideHints();}
  function stop(){
    tabChanged();cart=null;sending=false;connected=null;
    clearTimeout(heartbeat);controller?.abort();controller=null;
    lastSync='';syncWarned=false;hintInput=null;hintRows=[];sheet=[];toast.hidden=true;
    for(const id of ['cart-lines','online-list','stock-hints','slip-content','excel-preview','cart-error','copy-lines','copy-note','copy-summary','copy-error','sync-summary'])$(id).replaceChildren();
    $('cart-note').value=$('cart-due').value='';$('excel-column').replaceChildren();
  }
  return {start,stop,tabChanged,notify,stock,enabled,add,hideQuick,hidePhoto,slipButton,updateSlip,openSlip,copySlip,openCopy,linesOf,flash};
}
