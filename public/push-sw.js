'use strict';
self.addEventListener('push',event=>{
  let request;
  try{request=event.data?.json();}catch{}
  const details=request&&Number.isSafeInteger(request.id)&&Number.isFinite(request.quantity);
  const quantity=details?new Intl.NumberFormat('vi-VN',{maximumFractionDigits:12}).format(request.quantity):'';
  const body=details
    ? 'Người yêu cầu: '+request.owner+'\nSAP: '+request.sap+' · Số lượng: '+quantity+(request.unit?' '+request.unit:'')+'\nVị trí: '+request.bin
    : 'Có yêu cầu vật tư mới. Mở ứng dụng để xem.';
  event.waitUntil(self.registration.showNotification('Yêu cầu vật tư mới',{
    body,
    icon:'/app-192.png',
    tag:details?'warehouse-request-'+request.id:'warehouse-requests'
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const client=windows.find(window=>{
      const url=new URL(window.url);
      return url.origin===self.location.origin&&['/','/index.html'].includes(url.pathname);
    });
    if(client){
      client.postMessage({type:'open-warehouse-inbox'});
      await client.focus();
    }else{
      await self.clients.openWindow('/?view=inbox');
    }
  })());
});
