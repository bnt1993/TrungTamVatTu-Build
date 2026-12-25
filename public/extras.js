'use strict';
// Notices, marked materials, request templates, the report and slip scanning.
function warehouseExtras(){
  const {flash}=ops;
  const refOf=row=>row.cart_id?'G'+row.cart_id:String(row.id);

  // Notices
  let notices=null,noticeSeq=0;
  function remindToday(ids){
    // The daily loan reminder shows once per browser. The badge stays until the material is back.
    const key='lx02-loans-'+me.id,value=dayVN()+' '+ids;
    try{if(localStorage.getItem(key)===value)return false;localStorage.setItem(key,value);}catch{}
    return true;
  }
  async function checkNotices(){
    if(!me?.server_version||me.must)return;
    const user=me,seq=++noticeSeq;
    let d;
    try{d=await api('/api/notices');}catch{return;}
    if(me!==user||seq!==noticeSeq)return;
    const before=notices,newest=before?.items[0]?.at||'';
    notices=d;
    const waiting=d.unread+d.loans.length+d.restocked.length;
    $('notice-count').hidden=!waiting;$('notice-count').textContent=waiting>99?'99+':waiting;
    $('notice-open').setAttribute('aria-label','Thông báo'+(waiting?', '+waiting+' mục cần xem':''));
    const late=d.overdue;
    $('overdue-count').hidden=!late;$('overdue-count').textContent=late;
    $('overdue-count').title=late+' phiếu mượn quá hạn';
    $('overdue-loans').textContent='Mượn quá hạn'+(late?' ('+num(late)+')':'');
    if($('notice-dialog').open)drawNotices();
    const fresh=d.items.filter(r=>!r.seen&&r.at>newest);
    const restocked=d.restocked.filter(r=>!before?.restocked.some(old=>old.material===r.material));
    if(fresh.length)flash(fresh.length===1?fresh[0].message:'Có '+fresh.length+' thông báo mới về phiếu của bạn.');
    else if(d.loans.length&&remindToday(d.loans.map(r=>r.id).join()))
      flash(d.loans.length+' vật tư mượn đến hạn trả. Mở Thông báo để xem.','warn');
    else if(restocked.length)flash('Đã có hàng lại: '+restocked.map(r=>r.material).slice(0,3).join(', ')+(restocked.length>3?'…':''));
  }
  function drawNotices(){
    const d=notices,group=(title,list,draw)=>list.length?'<section><h3>'+title+'</h3><ul>'+list.map(r=>'<li>'+draw(r)+'</li>').join('')+'</ul></section>':'';
    const slip=(ref,label)=>'<button type="button" class="compact" data-open="'+esc(ref)+'">'+label+'</button>';
    $('notice-list').innerHTML=
      group('Vật tư mượn cần trả',d.loans,r=>'<div><strong class="code">'+esc(r.material)+'</strong> · '+esc(num(r.qty)+' '+r.uom)+
        '<p>'+esc(r.descr||'')+'</p><p class="'+(r.late?'late':'')+'">'+(r.late?'Trễ, hạn ':r.due_date===dayVN()?'Hạn trả hôm nay, ':'Hạn trả ')+esc(dateVN(r.due_date))+'</p></div>'+slip(refOf(r),'Xem phiếu'))+
      group('Đã có hàng lại',d.restocked,r=>'<div><strong class="code">'+esc(r.material)+'</strong> · còn '+esc(num(r.qty)+' '+(r.uom||''))+'<p>'+esc(r.descr||'')+'</p></div>'+
        '<button type="button" class="compact" data-find="'+esc(r.material)+'">Xem tồn</button><button type="button" class="compact" data-unwatch="'+esc(r.material)+'">Đã biết</button>')+
      group('Phiếu của bạn',d.items,r=>'<div'+(r.seen?'':' class="unread"')+'>'+esc(r.message)+'<p>'+esc(stamp(r.at))+'</p></div>'+slip(r.slip,'Xem phiếu'))||
      '<p class="muted">Chưa có thông báo.</p>';
  }
  $('notice-open').onclick=async()=>{
    const user=me;
    await checkNotices();
    if(me!==user||!notices||document.querySelector('dialog[open]'))return;
    drawNotices();$('notice-dialog').showModal();
    const until=notices.items[0]?.at;
    if(notices.unread&&until)try{await send('/api/notices',{until});if(me===user)checkNotices();}catch{/* They stay unread. */}
  };
  $('notice-list').onclick=async e=>{
    const button=e.target.closest('button');if(!button)return;
    const {open,find,unwatch}=button.dataset;
    if(open){$('notice-dialog').close();ops.openSlip(open);}
    if(find){$('notice-dialog').close();findMaterial(find);}
    if(unwatch)busy(button,()=>mark(unwatch,'watch',false).then(checkNotices));
  };
  function findMaterial(material){
    clearFilters(false);setSearch('sap',material);$('f-exact').checked=true;page=1;switchTab('st');
  }
  $('overdue-count').onclick=e=>{e.stopPropagation();switchTab('inbox');$('overdue-loans').click();};

  // Favourite and watched materials
  const marked={star:new Set(),watch:new Set()};
  async function loadMarks(){
    const user=me;
    try{
      const list=await api('/api/marks');
      if(me!==user)return;
      for(const kind in marked)marked[kind]=new Set(list.filter(r=>r.kind===kind).map(r=>r.material));
      drawMarks();
    }catch{/* The table works without marks. */}
  }
  const has=(material,kind)=>marked[kind].has(material);
  function drawMarks(){
    for(const tr of $('rows').querySelectorAll('tr[data-index]'))
      tr.querySelector('.sap-cell')?.classList.toggle('starred',has(rows[Number(tr.dataset.index)]?.material,'star'));
    drawItemMarks();
  }
  const starLabel=row=>has(row.material,'star')?'Bỏ yêu thích':'Thêm vào yêu thích';
  const watchLabel=row=>has(row.material,'watch')?'Bỏ báo khi có hàng':'Báo khi có hàng lại';
  const canWatch=row=>has(row.material,'watch')||!(row.qty>0);
  function drawItemMarks(){
    if(!currentItem)return;
    $('item-star').title=starLabel(currentItem);$('item-star').setAttribute('aria-pressed',String(has(currentItem.material,'star')));
    $('item-watch').title=watchLabel(currentItem);$('item-watch').textContent=has(currentItem.material,'watch')?'Bỏ báo có hàng':'Báo khi có hàng';$('item-watch').hidden=!canWatch(currentItem);
  }
  async function mark(material,kind,on){
    const user=me;
    try{
      await send('/api/marks',{material,kind,on});
      if(me!==user)return;
      marked[kind][on?'add':'delete'](material);drawMarks();
      flash(material+' · '+(kind==='star'?(on?'Đã thêm vào yêu thích':'Đã bỏ yêu thích'):on?'Sẽ báo khi có hàng lại':'Đã bỏ báo khi có hàng'));
      if(kind==='star'&&starredOnly()&&tabId==='st')load();
    }catch(error){if(me===user)flash(error.message,'warn');}
  }
  const toggle=(row,kind)=>mark(row.material,kind,!has(row.material,kind));
  $('item-star').onclick=()=>currentItem&&toggle(currentItem,'star');
  $('item-watch').onclick=()=>currentItem&&toggle(currentItem,'watch');
  $('star-filter').onclick=()=>{setStarredOnly(!starredOnly());page=1;load();};

  // Request templates
  let templates=[];
  async function saveTemplate(items,note){
    const name=prompt('Tên phiếu mẫu, ví dụ: Bảo trì Line 3')?.trim();
    if(!name)return;
    const user=me,body={action:'save',name,note,items};
    try{
      try{await send('/api/templates',body);}
      catch(error){
        if(!error.details?.exists||!confirm('Đã có phiếu mẫu “'+name+'”. Thay bằng nội dung mới?'))throw error;
        await send('/api/templates',{...body,replace:true});
      }
      if(me===user)flash('Đã lưu phiếu mẫu “'+name+'”');
    }catch(error){if(me===user)flash(error.message,'warn');}
  }
  async function saveSlip(ref){
    const user=me;
    try{
      const d=await api('/api/requests/slip?id='+encodeURIComponent(ref));
      if(me!==user)return;
      const {lines,note}=ops.linesOf(d.rows);
      const items=lines.filter(r=>r.qty>0).map(({due,dropped,...r})=>({...r,days:due?Math.round((Date.parse(due)-Date.parse(dayVN()))/86400000):null}));
      if(!items.length)return flash('Phiếu này không còn dòng nào để lưu.','warn');
      await saveTemplate(items,note);
    }catch(error){if(me===user)flash(error.message,'error');}
  }
  async function openTemplates(){
    const user=me;
    try{templates=await api('/api/templates');}catch(error){if(me===user)flash(error.message,'error');return;}
    if(me!==user)return;
    $('template-list').innerHTML=templates.length?'<ul>'+templates.map((t,i)=>'<li data-template="'+i+'"><div><strong>'+esc(t.name)+'</strong><p>'+t.items.length+' dòng · '+
      esc(t.items.slice(0,3).map(r=>r.descr||r.material).join(', '))+(t.items.length>3?'…':'')+'</p></div><button type="button" class="compact primary" data-use>Dùng</button><button type="button" class="compact" data-drop aria-label="Xóa '+esc(t.name)+'">Xóa</button></li>').join('')+'</ul>':
      '<p class="muted">Chưa có phiếu mẫu. Chọn vật tư vào giỏ rồi bấm “Lưu thành mẫu”, hoặc nhấp chuột phải vào một yêu cầu cũ.</p>';
    if(!$('template-dialog').open)$('template-dialog').showModal();
  }
  $('template-list').onclick=e=>{
    const button=e.target.closest('button');if(!button)return;
    const t=templates[button.closest('[data-template]').dataset.template],user=me;
    if(button.hasAttribute('data-use')){
      $('template-dialog').close();
      return ops.openCopy('mẫu '+t.name,t.items.map(({days,...r})=>({...r,due:days==null?'':dayVN(days)})),t.note);
    }
    if(!confirm('Xóa phiếu mẫu “'+t.name+'”?'))return;
    busy(button,async()=>{
      try{await send('/api/templates',{action:'delete',id:t.id});if(me===user)await openTemplates();}
      catch(error){if(me===user)flash(error.message,'error');}
    });
  };
  for(const button of document.querySelectorAll('[data-templates]'))button.onclick=()=>{
    if($('cart-dialog').open)$('cart-dialog').close();
    openTemplates();
  };

  // Weekly or monthly report
  let reportSeq=0,reportDay='',reportShown=null;
  function reportTable(title,headers,list,draw,empty){
    return '<section class="surface report-block"><h2>'+title+'</h2>'+(list.length?
      '<div class="table-scroll"><table><thead><tr>'+headers.map(h=>'<th scope="col"'+(h.startsWith('#')?' class="num"':'')+'>'+h.replace('#','')+'</th>').join('')+'</tr></thead><tbody>'+
      list.map(r=>'<tr>'+draw(r).map((v,i)=>'<td'+(headers[i].startsWith('#')?' class="num"':'')+'>'+esc(v||'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':
      '<p class="muted">'+empty+'</p>')+'</section>';
  }
  async function loadReport(){
    const user=me,seq=++reportSeq,query=new URLSearchParams({period:$('report-period').value,day:reportDay,hall:$('report-hall').value});
    message('report-msg','Đang tải báo cáo…',true);
    try{
      const d=await api('/api/report?'+query);
      if(me!==user||seq!==reportSeq)return;
      reportShown=d;
      $('report-range').textContent=dateVN(d.from)+' – '+dateVN(d.to);
      $('report-next').disabled=d.to>=dayVN();
      $('report-export').href='/api/report.xlsx?'+query;
      const items=['Mã SAP','Tên vật tư','#Số phiếu','#Số lượng','ĐVT'],item=r=>[r.material,r.descr,num(r.times),num(r.qty),r.uom];
      $('report-body').innerHTML=
        reportTable('Vật tư đã nhận',items,d.received,item,'Không có phiếu nhận nào được duyệt trong kỳ này.')+
        reportTable('Vật tư đã mượn',[...items,'#Chưa trả'],d.borrowed,r=>[...item(r),num(r.open)],'Không có phiếu mượn nào được duyệt trong kỳ này.')+
        reportTable('Người mượn trả trễ',['Người mượn','#Phiếu trễ','#Chưa trả','#Trễ lâu nhất'],d.late,r=>[r.label||r.owner,num(r.late),num(r.open),num(r.days)+' ngày'],'Không có ai trả trễ trong kỳ này.');
      message('report-msg');
    }catch(error){if(me===user&&seq===reportSeq){$('report-body').replaceChildren();message('report-msg',error.message);}}
  }
  function movePeriod(edge,days){
    if(!reportShown)return;
    reportDay=new Date(Date.parse(reportShown[edge])+days*86400000).toISOString().slice(0,10);loadReport();
  }
  $('report-prev').onclick=()=>movePeriod('from',-1);
  $('report-next').onclick=()=>movePeriod('to',1);
  $('report-hall').onchange=loadReport;
  $('report-period').onchange=()=>{reportDay='';loadReport();};

  // A USB scanner types the printed code very fast and ends with Enter.
  let typed='',lastKey=0,field=null,fieldValue='';
  document.addEventListener('keydown',e=>{
    if(!me||$('app').hidden||e.ctrlKey||e.altKey||e.metaKey||e.key==='Shift')return;
    if(e.timeStamp-lastKey>80)typed='';
    lastKey=e.timeStamp;
    if(e.key==='Enter'||e.key==='Tab'){
      const code=/^LX02-(G?\d+)$/.exec(typed);typed='';
      if(!code||!ops.enabled())return;
      e.preventDefault();e.stopImmediatePropagation();
      // The code also went into the focused box. Put back what was there.
      if(field?.isConnected&&field.value!==fieldValue){field.value=fieldValue;field.dispatchEvent(new Event('input',{bubbles:true}));}
      const open=document.querySelector('dialog[open]');
      if(open&&open.id!=='slip-dialog')return flash('Đóng hộp thoại đang mở rồi quét lại.','warn');
      ops.openSlip(code[1]);
      return;
    }
    // Use the physical key, so a Vietnamese keyboard mode cannot change the code.
    const key=/^(?:Key([A-Z])|(?:Digit|Numpad)(\d)|(Minus|NumpadSubtract))$/.exec(e.code);
    if(!typed){field=e.target.matches?.('input:not([type=date]),textarea')?e.target:null;fieldValue=field?.value;}
    typed=key?(typed+(key[1]||key[2]||'-')).slice(-24):'';
  },true);

  function start(){
    notices=null;reportDay=$('report-hall').value='';$('report-period').value='week';reportShown=null;$('report-body').replaceChildren();
    loadMarks();checkNotices();
  }
  function stop(){
    noticeSeq++;reportSeq++;notices=null;templates=[];typed='';
    marked.star=new Set();marked.watch=new Set();setStarredOnly(false);
    $('notice-count').hidden=$('overdue-count').hidden=true;$('overdue-loans').textContent='Mượn quá hạn';
    for(const id of ['notice-list','template-list','report-body','report-msg','report-range'])$(id).replaceChildren();
  }
  return {start,stop,checkNotices,drawMarks,drawItemMarks,toggle,starLabel,watchLabel,canWatch,has,saveTemplate,saveSlip,loadReport};
}
