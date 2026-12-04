function nitramRecordStockReceipt(product,before,quantity,reason){
 S.stockAdjustments=Array.isArray(S.stockAdjustments)?S.stockAdjustments:[];
 let id=Date.now();while(S.stockAdjustments.some(m=>Number(m.id)===id))id++;
 S.stockAdjustments.unshift({id,productId:product.id,name:product.name,date:new Date().toLocaleString(),delta:quantity,before,after:before+quantity,reason,by:S.currentUser?.name||S.activeRole});
}
function _nitramDispatchAge(x){
 const n=x.ageMinutes;
 if(n<1)return 'Less than 1 min ago';
 if(n<60)return n+' min ago';
 const hours=Math.floor(n/60),minutes=n%60;
 return hours+' hr'+(hours===1?'':'s')+(minutes?' '+minutes+' min':'')+' ago';
}
function nitramDispatchGroups(rows){
 const limits=[[30,'Received in the last 30 minutes'],[60,'30 minutes to 1 hour ago'],[120,'1 to 2 hours ago'],[300,'2 to 5 hours ago'],[Infinity,'5 to 24 hours ago']];
 return limits.map(([upTo,label],i)=>({label,rows:rows.filter(x=>x.ageMinutes<upTo&&x.ageMinutes>=(i?limits[i-1][0]:0))})).filter(g=>g.rows.length);
}
function nitramTickDispatch(master){
 const lines=[...document.querySelectorAll('[data-dispatch-select]')];
 if(master&&master.id==='dispatchSelectAll')lines.forEach(x=>x.checked=master.checked);
 else if(master&&master.dataset.dispatchGroupAll!==undefined)lines.filter(x=>x.dataset.dispatchGroup===master.dataset.dispatchGroupAll).forEach(x=>x.checked=master.checked);
 const show=(box,list)=>{if(!box)return;const n=list.filter(x=>x.checked).length;box.checked=!!list.length&&n===list.length;box.indeterminate=n>0&&n<list.length};
 show(document.getElementById('dispatchSelectAll'),lines);
 document.querySelectorAll('[data-dispatch-group-all]').forEach(box=>show(box,lines.filter(x=>x.dataset.dispatchGroup===box.dataset.dispatchGroupAll)));
 const picked=lines.filter(x=>x.checked),units=picked.reduce((n,x)=>n+Number(x.dataset.dispatchQty||0),0);
 const count=document.getElementById('dispatchSelectedCount');if(count)count.textContent='Selected: '+picked.length+' line(s) · '+units+' unit(s)';
}
function dispatchNewlyReceivedStock(){
 if(!['Owner','Stock Controller'].includes(S.activeRole))return toast('Dispatch permission required');
 const ticked=[...document.querySelectorAll('[data-dispatch-select]:checked')];
 if(!ticked.length)return toast('Select one or more newly received items');
 const items=_nitramSelectedDispatchItems();
 // Send only what is ticked, in exactly the quantity shown. If the list is out of date, redraw it and send nothing.
 const changed=items.length!==ticked.length||ticked.some(box=>{const item=items.find(x=>x.receiptKey===box.value);return !item||Number(item.quantity)!==Number(box.dataset.dispatchQty)});
 if(changed){render('dispatch');return toast('The new stock list changed, so nothing was sent. Check your selection and send again.')}
 const receiver=String(document.getElementById('dispatchReceiver')?.value||S.dispatchReceiver||S.defaultCashier||'Cashier').trim()||'Cashier';
 S.dispatchReceiver=receiver;
 const d={schema:'NITRAM-STOCK-DISPATCH',version:1,dispatchId:'DSP-'+Date.now()+'-'+Math.random().toString(36).slice(2,8).toUpperCase(),sender:S.currentUser?.name||S.activeRole,receiver,createdAt:new Date().toISOString(),status:'sent',source:'selected-received-stock',items};
 try{_nitramCommitDispatch(d,true);render('dispatch');toast('Selected received quantities dispatched. Send the downloaded file to the cashier.')}catch(e){toast(e.message||'Dispatch failed; stock was not changed')}
}
function dispatch(){
 const canSend=['Owner','Stock Controller'].includes(S.activeRole),cashier=S.activeRole==='Cashier',eligible=canSend?_nitramReceivedMovements():[],history=(S.stockDispatches||[]).slice(0,30),total=eligible.reduce((n,x)=>n+x.quantity,0);
 const esc=escapeScanHtml,tick='style="width:16px;height:16px;margin:0"';
 const rows=nitramDispatchGroups(eligible).map((group,g)=>'<tr data-dispatch-heading><th colspan=7 style="text-align:left;background:#f2f4f7;text-transform:none;font-size:13px;color:#101828"><label style="display:flex;align-items:center;gap:8px;margin:0"><input type=checkbox '+tick+' data-dispatch-group-all="'+g+'" onchange="nitramTickDispatch(this)"><span>'+group.label+' · '+group.rows.length+' line(s)</span></label></th></tr>'+
  group.rows.map(x=>'<tr><td><input type=checkbox '+tick+' data-dispatch-select data-dispatch-group="'+g+'" data-dispatch-qty="'+x.quantity+'" value="'+esc(x.key)+'" aria-label="Select '+esc(x.name)+', quantity '+x.quantity+'" onchange="nitramTickDispatch()"></td><td><b>'+esc(x.name)+'</b> <span class=pill>Just received</span></td><td>'+esc(x.barcode)+'</td><td><b>'+x.sourceQuantity+'</b></td><td><b>'+x.quantity+'</b>'+(x.quantity<x.sourceQuantity?'<small class=muted style="display:block">The rest was already sent, sold or removed</small>':'')+'</td><td>'+esc(new Date(x.receivedAt).toLocaleString())+'</td><td>'+_nitramDispatchAge(x)+'</td></tr>').join('')).join('');
 const when=v=>{const d=new Date(v||'');return isNaN(d.getTime())?(v||'—'):d.toLocaleString()};
 const hist=history.map(x=>'<tr><td>'+esc(x.dispatchId)+'</td><td>'+((x.items||[]).map(i=>esc(i.name||i.productId)+' × '+esc(i.quantity)).join('<br>')||'—')+'</td><td>'+esc(x.receiver||x.sender||'—')+'</td><td>'+esc(when(x.createdAt))+'</td><td>'+esc(x.status||'sent')+'</td><td>'+((x.acknowledgement||x.status==='received')?'Received':'Awaiting acknowledgement')+'</td></tr>').join('');
 let html='<div class=title><div><h1>Dispatch</h1><p>Stock received in the last 24 hours, newest first. Tick only what you want to send to the till.</p></div></div><div class=cards><div class=card><div class=muted>Just received lines</div><div class=metric>'+eligible.length+'</div></div><div class=card><div class=muted>Units ready to send</div><div class=metric>'+total+'</div></div><div class=card><div class=muted>Recorded transfers</div><div class=metric>'+history.length+'</div></div></div>';
 if(canSend)html+='<section class=panel style="margin-top:14px"><h2>Just received</h2><label style="display:block;max-width:360px">Cashier / destination<input id=dispatchReceiver class=field value="'+esc(S.dispatchReceiver||S.defaultCashier||'Cashier')+'" style="width:100%"></label><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:12px 0"><label style="display:flex;align-items:center;gap:8px;margin:0"><input id=dispatchSelectAll type=checkbox '+tick+' onchange="nitramTickDispatch(this)"'+(eligible.length?'':' disabled')+'> Select all</label><b id=dispatchSelectedCount>Selected: 0 line(s) · 0 unit(s)</b><button class=btn onclick="dispatchNewlyReceivedStock()">Dispatch selected offline</button></div><div style="overflow-x:auto"><table class=table style="min-width:760px"><thead><tr><th>Select</th><th>Product</th><th>Barcode</th><th>Received qty</th><th>Qty to send</th><th>Received at</th><th>How long ago</th></tr></thead><tbody>'+(rows||'<tr><td colspan=7 class=muted>No stock received in the last 24 hours is waiting. Stock shows here after '+(S.activeRole==='Owner'?'Adjust Stock with the reason Delivery received, or ':'')+'Add Stock on a product.</td></tr>')+'</tbody></table></div></section>';
 if(cashier)html+='<section class=panel style="margin-top:14px"><h2>Receive dispatch</h2><p class=muted>Import the offline file or retrieve a dispatch from the online relay.</p><label class=btn style="cursor:pointer">Import offline file<input type=file accept=".json,application/json" style="display:none" onchange="importStockDispatch(event)"></label> <button class=ghost onclick="receiveOnlineDispatches()">Check online dispatches</button></section>';
 html+='<section class=panel style="margin-top:14px"><h2>Online relay configuration</h2><p class=muted>Optional HTTPS relay contract: POST /dispatches and GET /dispatches?receiver=NAME. The relay must support NITRAM-STOCK-DISPATCH JSON. Offline transfer works without internet.</p><div class=formgrid><label>Relay base URL<input id=dispatchRelayUrl placeholder="https://your-relay.example/api" value="'+esc(localStorage.getItem('nitramDispatchRelayUrl')||'')+'"></label><label>Access token (optional)<input id=dispatchRelayToken type=password value="'+esc(localStorage.getItem('nitramDispatchRelayToken')||'')+'"></label></div><button class=ghost style="margin-top:10px" onclick="saveDispatchRelayConfig()">Save relay settings</button>'+(canSend?' <button class=ghost onclick="dispatchSelectedOnline()">Dispatch selected online</button>':'')+'</section>';
 html+='<section class=panel style="margin-top:14px"><h2>Dispatch history</h2>'+(S.activeRole==='Owner'?'<label class=ghost style="display:inline-block;cursor:pointer;margin-bottom:10px">Import cashier acknowledgement<input id=dispatchAckFile type=file accept=".json,application/json" style="display:none" onchange="importStockDispatch(event)"></label>':'')+'<div style="overflow-x:auto"><table class=table><thead><tr><th>Reference</th><th>Items sent</th><th>Other party</th><th>Date</th><th>Status</th><th>Reconciliation</th></tr></thead><tbody>'+(hist||'<tr><td colspan=6 class=muted>No dispatches recorded.</td></tr>')+'</tbody></table></div></section>';
 return html;
}
