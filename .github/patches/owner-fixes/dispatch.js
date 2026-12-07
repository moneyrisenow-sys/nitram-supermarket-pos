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
 const lines=[...document.querySelectorAll('[data-dispatch-select]')],changes=[...document.querySelectorAll('[data-dispatch-change]')],everything=[...lines,...changes];
 if(master&&master.id==='dispatchSelectAll')everything.forEach(x=>x.checked=master.checked);
 else if(master&&master.dataset.dispatchGroupAll!==undefined)lines.filter(x=>x.dataset.dispatchGroup===master.dataset.dispatchGroupAll).forEach(x=>x.checked=master.checked);
 const show=(box,list)=>{if(!box)return;const n=list.filter(x=>x.checked).length;box.checked=!!list.length&&n===list.length;box.indeterminate=n>0&&n<list.length};
 show(document.getElementById('dispatchSelectAll'),everything);
 document.querySelectorAll('[data-dispatch-group-all]').forEach(box=>show(box,lines.filter(x=>x.dataset.dispatchGroup===box.dataset.dispatchGroupAll)));
 const picked=lines.filter(x=>x.checked),units=picked.reduce((n,x)=>n+Number(x.dataset.dispatchQty||0),0);
 const count=document.getElementById('dispatchSelectedCount');if(count)count.textContent='Selected: '+picked.length+' line(s) · '+units+' unit(s)'+(changes.length?' · '+changes.filter(x=>x.checked).length+' product change(s)':'');
}
function dispatchNewlyReceivedStock(){
 if(!['Owner','Stock Controller'].includes(S.activeRole))return toast('Dispatch permission required');
 const ticked=[...document.querySelectorAll('[data-dispatch-select]:checked')],tickedChanges=[...document.querySelectorAll('[data-dispatch-change]:checked')];
 if(!ticked.length&&!tickedChanges.length)return toast('Select one or more newly received items or product changes');
 const items=_nitramSelectedDispatchItems(),changes=_nitramSelectedProductChanges();
 // Send only what is ticked, in exactly the quantity shown. If the list is out of date, redraw it and send nothing.
 const changed=items.length!==ticked.length||changes.length!==tickedChanges.length||ticked.some(box=>{const item=items.find(x=>x.receiptKey===box.value);return !item||Number(item.quantity)!==Number(box.dataset.dispatchQty)});
 if(changed){render('dispatch');return toast('The new stock list changed, so nothing was sent. Check your selection and send again.')}
 const receiver=String(document.getElementById('dispatchReceiver')?.value||S.dispatchReceiver||S.defaultCashier||'Cashier').trim()||'Cashier';
 S.dispatchReceiver=receiver;
 const d={schema:'NITRAM-STOCK-DISPATCH',version:1,dispatchId:'DSP-'+Date.now()+'-'+Math.random().toString(36).slice(2,8).toUpperCase(),sender:S.currentUser?.name||S.activeRole,receiver,createdAt:new Date().toISOString(),status:'sent',source:'selected-received-stock',items,...(changes.length?{changes}:{})};
 try{_nitramCommitDispatch(d,true);render('dispatch');toast(items.length?'Selected received quantities dispatched. Send the downloaded file to the cashier.':'Product changes dispatched. Send the downloaded file to the cashier.')}catch(e){toast(e.message||'Dispatch failed; stock was not changed')}
}
function dispatch(){
 const canSend=['Owner','Stock Controller'].includes(S.activeRole),cashier=S.activeRole==='Cashier',eligible=canSend?_nitramReceivedMovements():[],changes=canSend?nitramPendingProductChanges():[],history=(S.stockDispatches||[]).slice(0,30),total=eligible.reduce((n,x)=>n+x.quantity,0);
 const esc=escapeScanHtml,tick='style="width:16px;height:16px;margin:0"';
 const rows=nitramDispatchGroups(eligible).map((group,g)=>'<tr data-dispatch-heading><th colspan=7 style="text-align:left;background:#f2f4f7;text-transform:none;font-size:13px;color:#101828"><label style="display:flex;align-items:center;gap:8px;margin:0"><input type=checkbox '+tick+' data-dispatch-group-all="'+g+'" onchange="nitramTickDispatch(this)"><span>'+group.label+' · '+group.rows.length+' line(s)</span></label></th></tr>'+
  group.rows.map(x=>'<tr><td><input type=checkbox '+tick+' data-dispatch-select data-dispatch-group="'+g+'" data-dispatch-qty="'+x.quantity+'" value="'+esc(x.key)+'" aria-label="Select '+esc(x.name)+', quantity '+x.quantity+'" onchange="nitramTickDispatch()"></td><td><b>'+esc(x.name)+'</b> <span class=pill>Just received</span></td><td>'+esc(x.barcode)+'</td><td><b>'+x.sourceQuantity+'</b></td><td><b>'+x.quantity+'</b>'+(x.quantity<x.sourceQuantity?'<small class=muted style="display:block">The rest was already sent, sold or removed</small>':'')+'</td><td>'+esc(new Date(x.receivedAt).toLocaleString())+'</td><td>'+_nitramDispatchAge(x)+'</td></tr>').join('')).join('');
 const when=v=>{const d=new Date(v||'');return isNaN(d.getTime())?(v||'—'):d.toLocaleString()};
 const hist=history.map(x=>'<tr><td>'+esc(x.dispatchId)+'</td><td>'+nitramDispatchContents(x)+'</td><td>'+esc(x.receiver||x.sender||'—')+'</td><td>'+esc(when(x.createdAt))+'</td><td>'+esc(x.status||'sent')+'</td><td>'+((x.acknowledgement||x.status==='received')?'Received':'Awaiting acknowledgement')+nitramChangeResult(x)+'</td></tr>').join('');
 let html='<div class=title><div><h1>Dispatch</h1><p>Stock received in the last 24 hours, newest first, and any product name or price you have changed. Tick only what you want to send to the till.</p></div></div><div class=cards><div class=card><div class=muted>Just received lines</div><div class=metric>'+eligible.length+'</div></div><div class=card><div class=muted>Units ready to send</div><div class=metric>'+total+'</div></div><div class=card><div class=muted>Recorded transfers</div><div class=metric>'+history.length+'</div></div>'+(canSend?'<div class=card><div class=muted>Name and price changes</div><div class=metric>'+changes.length+'</div></div>':'')+'</div>';
 if(canSend)html+='<section class=panel style="margin-top:14px"><h2>Just received</h2><label style="display:block;max-width:360px">Cashier / destination<input id=dispatchReceiver class=field value="'+esc(S.dispatchReceiver||S.defaultCashier||'Cashier')+'" style="width:100%"></label><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:12px 0"><label style="display:flex;align-items:center;gap:8px;margin:0"><input id=dispatchSelectAll type=checkbox '+tick+' onchange="nitramTickDispatch(this)"'+(eligible.length||changes.length?'':' disabled')+'> Select all</label><b id=dispatchSelectedCount>Selected: 0 line(s) · 0 unit(s)'+(changes.length?' · 0 product change(s)':'')+'</b><button class=btn onclick="dispatchNewlyReceivedStock()">Dispatch selected offline</button></div><div style="overflow-x:auto"><table class=table style="min-width:760px"><thead><tr><th>Select</th><th>Product</th><th>Barcode</th><th>Received qty</th><th>Qty to send</th><th>Received at</th><th>How long ago</th></tr></thead><tbody>'+(rows||'<tr><td colspan=7 class=muted>No stock received in the last 24 hours is waiting. Stock shows here after '+(S.activeRole==='Owner'?'Adjust Stock with the reason Delivery received, or ':'')+'Add Stock on a product.</td></tr>')+'</tbody></table></div>'+nitramChangesTable(changes,tick)+'</section>'+nitramSendAllPanel();
 if(cashier)html+='<section class=panel style="margin-top:14px"><h2>Receive dispatch</h2><p class=muted>Import the offline file or retrieve a dispatch from the online relay.</p><label class=btn style="cursor:pointer">Import offline file<input type=file accept=".json,application/json" style="display:none" onchange="importStockDispatch(event)"></label> <button class=ghost onclick="receiveOnlineDispatches()">Check online dispatches</button></section>';
 html+='<section class=panel style="margin-top:14px"><h2>Online relay configuration</h2><p class=muted>Optional HTTPS relay contract: POST /dispatches and GET /dispatches?receiver=NAME. The relay must support NITRAM-STOCK-DISPATCH JSON. Offline transfer works without internet.</p><div class=formgrid><label>Relay base URL<input id=dispatchRelayUrl placeholder="https://your-relay.example/api" value="'+esc(localStorage.getItem('nitramDispatchRelayUrl')||'')+'"></label><label>Access token (optional)<input id=dispatchRelayToken type=password value="'+esc(localStorage.getItem('nitramDispatchRelayToken')||'')+'"></label></div><button class=ghost style="margin-top:10px" onclick="saveDispatchRelayConfig()">Save relay settings</button>'+(canSend?' <button class=ghost onclick="dispatchSelectedOnline()">Dispatch selected online</button>':'')+'</section>';
 html+='<section class=panel style="margin-top:14px"><h2>Dispatch history</h2>'+(S.activeRole==='Owner'?'<label class=ghost style="display:inline-block;cursor:pointer;margin-bottom:10px">Import cashier acknowledgement<input id=dispatchAckFile type=file accept=".json,application/json" style="display:none" onchange="importStockDispatch(event)"></label>':'')+'<div style="overflow-x:auto"><table class=table><thead><tr><th>Reference</th><th>Items sent</th><th>Other party</th><th>Date</th><th>Status</th><th>Reconciliation</th></tr></thead><tbody>'+(hist||'<tr><td colspan=6 class=muted>No dispatches recorded.</td></tr>')+'</tbody></table></div></section>';
 return html;
}

// ---- Product changes: a new name, buying price or selling price travels in the dispatch too ----
function nitramWatchedFields(){
 return [['name','Name'],['buy','Buying price'],['price','Selling price']];
}
function nitramNormField(key,value){
 return key==='name'?String(value??'').trim():Math.round((Number(value)||0)*100)/100;
}
function nitramChangeValue(key,value){
 if(key==='name')return String(value??'');
 const n=Number(value);
 return Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:2}):String(value??'');
}
// Called when a product is edited. Remembers what the till has not been told yet.
function nitramRecordProductEdit(before,after){
 S.productChanges=Array.isArray(S.productChanges)?S.productChanges:[];
 if(String(before.id)!==String(after.id))S.productChanges.forEach(c=>{if(c.productId===String(before.id))c.productId=String(after.id)});
 const from={},to={};let changed=false;
 for(const [key] of nitramWatchedFields()){from[key]=before[key];to[key]=after[key];if(nitramNormField(key,before[key])!==nitramNormField(key,after[key]))changed=true}
 if(!changed)return;
 S.productChanges.unshift({id:'PC-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,6),at:new Date().toISOString(),productId:String(after.id),from,to,by:S.currentUser?.name||S.activeRole||'Unknown'});
 S.productChanges=S.productChanges.slice(0,2000);
}
// One row per product: what it was when the till last heard about it, against what it is now.
// A change that was edited back to the old value is not a change, so it is not listed.
function nitramPendingProductChanges(){
 const groups=new Map();
 (Array.isArray(S.productChanges)?S.productChanges:[]).forEach(c=>{if(!groups.has(c.productId))groups.set(c.productId,[]);groups.get(c.productId).push(c)});
 const rows=[];
 groups.forEach((entries,productId)=>{
  const p=prod(productId);if(!p)return;
  const oldest=entries[entries.length-1],newest=entries[0],fields=[];
  for(const [key,label] of nitramWatchedFields())if(nitramNormField(key,oldest.from[key])!==nitramNormField(key,p[key]))fields.push({key,label,from:oldest.from[key],to:p[key]});
  if(fields.length)rows.push({productId:p.id,barcode:p.barcode||p.id,name:p.name,fields,at:newest.at,by:newest.by,changeIds:entries.map(e=>e.id)});
 });
 return rows.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}
function _nitramSelectedProductChanges(){
 const picked=new Set([...document.querySelectorAll('[data-dispatch-change]:checked')].map(x=>x.value));
 return nitramPendingProductChanges().filter(c=>picked.has(String(c.productId))).map(c=>{const p=prod(c.productId);return {productId:String(p.id),barcode:p.barcode||p.id,name:p.name,buy:Number(p.buy)||0,price:Number(p.price)||0,was:Object.fromEntries(c.fields.map(f=>[f.key,f.from])),changeIds:c.changeIds}});
}
function nitramChangesTable(changes,tick){
 const esc=escapeScanHtml,when=v=>{const d=new Date(v||'');return isNaN(d.getTime())?(v||'—'):d.toLocaleString()};
 const rows=changes.map(c=>'<tr><td><input type=checkbox '+tick+' data-dispatch-change value="'+esc(c.productId)+'" aria-label="Select product change for '+esc(c.name)+'" onchange="nitramTickDispatch()"></td><td><b>'+esc(c.name)+'</b></td><td>'+esc(c.barcode)+'</td><td>'+c.fields.map(f=>esc(f.label)+': '+esc(nitramChangeValue(f.key,f.from))+' → <b>'+esc(nitramChangeValue(f.key,f.to))+'</b>').join('<br>')+'</td><td>'+esc(when(c.at))+'</td><td>'+esc(c.by||'—')+'</td></tr>').join('');
 return '<h3 style="margin:22px 0 6px">Name and price changes</h3><p class=muted>Products whose name, buying price or selling price you changed. Tick them to send the new details to the till together with the stock.</p><div style="overflow-x:auto"><table class=table style="min-width:760px"><thead><tr><th>Select</th><th>Product</th><th>Barcode</th><th>What changed</th><th>Changed at</th><th>Changed by</th></tr></thead><tbody data-product-changes>'+(rows||'<tr><td colspan=6 class=muted>No name or price changes are waiting.</td></tr>')+'</tbody></table></div>';
}
function nitramSendAllPanel(){
 return '<section class=panel style="margin-top:14px"><h2>Send all product names and prices</h2><p class=muted>Use this to bring a till into line with this computer, for example after a price list was imported. The till only changes the products that are different.</p><button class=ghost onclick="dispatchAllProductDetails()">Send all product names and prices</button></section>';
}
function nitramDispatchContents(x){
 const esc=escapeScanHtml,lines=(x.items||[]).map(i=>esc(i.name||i.productId)+' × '+esc(i.quantity));
 if(x.syncAll)lines.push('All product names and prices ('+esc(x.changeCount||0)+' products)');
 else (x.changes||[]).forEach(c=>{const was=c.was||{},parts=nitramWatchedFields().filter(([key])=>was[key]!==undefined).map(([key,label])=>label+' '+esc(nitramChangeValue(key,was[key]))+' → '+esc(nitramChangeValue(key,c[key])));lines.push(esc(c.name||c.productId)+': '+(parts.join(', ')||'details updated'))});
 return lines.join('<br>')||'—';
}
function nitramChangeResult(x){
 const r=x.acknowledgement?.productChanges;if(!r)return '';
 const esc=escapeScanHtml,missing=(r.notFound||[]).length;
 return '<small class=muted style="display:block">Product details: '+esc(r.applied)+' updated'+(missing?', '+missing+' not found on the till':'')+'</small>';
}
function dispatchAllProductDetails(){
 if(!['Owner','Stock Controller'].includes(S.activeRole))return toast('Dispatch permission required');
 const products=(S.products||[]).filter(p=>p&&p.id!=null);
 if(!products.length)return toast('There are no products to send');
 if(!confirm('Send the name, buying price and selling price of all '+products.length+' products to the till? The till only changes the products that are different.'))return;
 const receiver=String(document.getElementById('dispatchReceiver')?.value||S.dispatchReceiver||S.defaultCashier||'Cashier').trim()||'Cashier';
 S.dispatchReceiver=receiver;
 const changes=products.map(p=>({productId:String(p.id),barcode:p.barcode||p.id,name:p.name,buy:Number(p.buy)||0,price:Number(p.price)||0}));
 const d={schema:'NITRAM-STOCK-DISPATCH',version:1,dispatchId:'DSP-'+Date.now()+'-'+Math.random().toString(36).slice(2,8).toUpperCase(),sender:S.currentUser?.name||S.activeRole,receiver,createdAt:new Date().toISOString(),status:'sent',source:'all-product-details',syncAll:true,items:[],changes};
 try{_nitramCommitDispatch(d,true);render('dispatch');toast('All product names and prices dispatched. Send the downloaded file to the cashier.')}catch(e){toast(e.message||'Dispatch failed')}
}
function _nitramCommitDispatch(d,download){
 for(const x of d.items){const p=prod(x.productId);if(!p||x.quantity<=0||x.quantity>Number(p.stock||0))throw new Error('Stock changed for '+x.name+'. Refresh Dispatch and retry.')}
 const a=S.stockDispatchAllocations||(S.stockDispatchAllocations={});
 d.items.forEach(x=>{const p=prod(x.productId);p.stock=Number(p.stock||0)-x.quantity;a[x.receiptKey]=Number(a[x.receiptKey]||0)+x.quantity});
 const changes=Array.isArray(d.changes)?d.changes:[];
 // What was sent is no longer waiting. Sending every product settles everything that was waiting.
 if(d.syncAll)S.productChanges=[];
 else{const sent=new Set(changes.flatMap(c=>c.changeIds||[]));if(sent.size)S.productChanges=(S.productChanges||[]).filter(e=>!sent.has(e.id))}
 S.stockDispatches=S.stockDispatches||[];
 S.stockDispatches.unshift({...d,...(d.syncAll?{changes:[],changeCount:changes.length}:{}),role:'sender',status:'sent',acknowledgedAt:null});
 logActivity(d.items.length?'Newly received stock dispatched':'Product details dispatched',d.dispatchId+' · '+[...d.items.map(x=>x.name+' × '+x.quantity),...(d.syncAll?['all '+changes.length+' product names and prices']:changes.map(c=>c.name+' (name or price)'))].join('; '));
 save();
 if(download){const blob=new Blob([JSON.stringify(d,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=d.dispatchId+'.nitram-dispatch.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1500)}
}
async function dispatchSelectedOnline(){
 if(!['Owner','Stock Controller'].includes(S.activeRole))return toast('Dispatch permission required');
 const c=_nitramRelay();if(!c.url)return toast('Enter the online relay URL');
 const items=_nitramSelectedDispatchItems(),changes=_nitramSelectedProductChanges();
 if(!items.length&&!changes.length)return toast('Select one or more received items or product changes');
 const d={schema:'NITRAM-STOCK-DISPATCH',version:1,dispatchId:'DSP-'+Date.now()+'-'+Math.random().toString(36).slice(2,8).toUpperCase(),sender:S.currentUser?.name||S.activeRole,receiver:String(document.getElementById('dispatchReceiver')?.value||S.dispatchReceiver||'Cashier'),createdAt:new Date().toISOString(),status:'sent',source:'selected-received-stock-online',items,...(changes.length?{changes}:{})};
 try{
  for(const x of items){const p=prod(x.productId);if(!p||x.quantity>Number(p.stock||0))throw new Error('Stock changed for '+x.name+'. Refresh and retry.')}
  const r=await fetch(c.url+'/dispatches',{method:'POST',headers:{'Content-Type':'application/json',...(c.token?{Authorization:'Bearer '+c.token}:{})},body:JSON.stringify(d)});
  if(!r.ok)throw new Error('Relay rejected dispatch: HTTP '+r.status);
  _nitramCommitDispatch(d,false);render('dispatch');toast('Online dispatch accepted by relay');
 }catch(e){console.error(e);toast('Online dispatch failed; local stock was not deducted. '+String(e.message||e))}
}
