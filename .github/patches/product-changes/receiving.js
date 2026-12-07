// Receiving side of "name and price changes in a dispatch". Applied after the till-receipt patch,
// because these two functions are created by it.
function nitramReceivedChanges(data){
 // Works out, against this computer's own products, what a dispatch would change.
 const list=Array.isArray(data.changes)?data.changes:[],apply=[],missing=[];let unchanged=0;
 list.forEach(c=>{
  const p=prod(String(c.productId));
  if(!p){missing.push({productId:String(c.productId),name:String(c.name||c.productId)});return}
  const fields=[];
  for(const [key,label] of nitramWatchedFields()){
   if(c[key]===undefined||c[key]===null)continue;
   const to=key==='name'?String(c[key]).trim():Number(c[key]);
   if(key==='name'?!to:(!Number.isFinite(to)||to<0))continue;
   if(nitramNormField(key,to)!==nitramNormField(key,p[key]))fields.push({key,label,from:p[key],to});
  }
  if(fields.length)apply.push({p,fields});else unchanged++;
 });
 return {total:list.length,apply,missing,unchanged};
}
function _nitramShowReceiptCheck(data){
 const esc=escapeScanHtml;
 const prepared=data.items.map(x=>{const p=prod(String(x.productId));const q=Number(x.quantity);if(!p||!Number.isInteger(q)||q<=0)throw new Error('Invalid product or quantity in dispatch: '+(x.productId||''));return {p,q,item:x}});
 const lines=prepared.map(({p,q})=>'<label style="display:grid;grid-template-columns:1fr 90px;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid #eee"><span><b>'+esc(p.name)+'</b><small style="display:block;color:#667085">Sent: '+q+'</small></span><input type=number min=0 max='+q+' step=1 value='+q+' data-received-product="'+esc(p.id)+'" data-sent-qty="'+q+'" style="width:100%"></label>').join('');
 const ch=nitramReceivedChanges(data);
 const shown=ch.apply.slice(0,200).map(({p,fields})=>'<div data-product-change="'+esc(p.id)+'" style="padding:9px 0;border-bottom:1px solid #eee"><b>'+esc(p.name)+'</b>'+fields.map(f=>'<small style="display:block;color:#667085">'+f.label+': '+esc(nitramChangeValue(f.key,f.from))+' → <b>'+esc(nitramChangeValue(f.key,f.to))+'</b></small>').join('')+'</div>').join('');
 const more=ch.apply.length>200?'<p class=muted>…and '+(ch.apply.length-200)+' more products.</p>':'';
 const missing=ch.missing.length?'<p data-product-change-missing style="color:#b42318">'+ch.missing.length+' product(s) are not on this computer, so their changes cannot be applied: '+esc(ch.missing.slice(0,5).map(x=>x.name).join(', '))+(ch.missing.length>5?'…':'')+'</p>':'';
 const changeHtml=ch.total?'<h3 style="margin:18px 0 4px">Product changes</h3><p class=muted>'+(ch.apply.length?'These names and prices are updated on this computer when you confirm.':'No names or prices need changing on this computer.')+(ch.unchanged?' '+ch.unchanged+' product(s) already match.':'')+'</p>'+shown+more+missing:'';
 window.pendingStockDispatch=data;
 document.getElementById('modal').style.display='grid';
 document.getElementById('modal').innerHTML='<div class="modalbox" style="max-width:680px;max-height:88vh;overflow:auto"><h2>'+(prepared.length?'Verify stock received':'Product changes received')+'</h2><p class=muted>Dispatch '+esc(data.dispatchId)+' from '+esc(data.sender||'Owner')+'.'+(prepared.length?' Check each quantity physically. Reduce the received quantity for shortages or damaged goods.':'')+'</p>'+lines+changeHtml+'<div class=pay-actions><button class=ghost onclick="closeModal()">Cancel</button><button class=btn onclick="confirmStockDispatchReceipt()">Confirm receipt & export acknowledgement</button></div></div>';
}
function confirmStockDispatchReceipt(){
 const data=window.pendingStockDispatch;if(!data)return toast('No pending dispatch to receive');
 if(S.activeRole!=='Cashier')return toast('Only the Cashier account can receive stock dispatches.');
 const known=(S.stockDispatches||[]).find(x=>x.dispatchId===data.dispatchId);if(known&&(known.role!=='sender'||known.acknowledgement||known.status==='received'))return toast('This dispatch has already been received.');
 const inputs=[...document.querySelectorAll('[data-received-product]')],accepted=[],discrepancies=[];
 for(const el of inputs){const sent=Number(el.dataset.sentQty),received=Number(el.value),p=prod(el.dataset.receivedProduct);if(!p||!Number.isInteger(received)||received<0||received>sent)return toast('Received quantities must be whole numbers between zero and sent quantity');accepted.push({productId:p.id,name:p.name,sent,received});if(received!==sent)discrepancies.push({productId:p.id,name:p.name,sent,received,shortage:sent-received})}
 const ch=nitramReceivedChanges(data);
 if(!accepted.length&&!ch.total&&!data.changeCount)return toast('No dispatch lines found');
 accepted.forEach(x=>{const p=prod(x.productId);p.stock=Number(p.stock||0)+x.received});
 ch.apply.forEach(({p,fields})=>fields.forEach(f=>{p[f.key]=f.to}));
 if(ch.apply.length&&(S.cart||[]).length)invalidatePaymentConfirmation();
 const productChanges=ch.total?{applied:ch.apply.length,unchanged:ch.unchanged,notFound:ch.missing.slice(0,200)}:null;
 const status=(discrepancies.length||ch.missing.length)?'received-with-discrepancy':'received';
 const ack={schema:'NITRAM-STOCK-ACK',version:1,dispatchId:data.dispatchId,sender:data.sender||'Owner',receiver:S.currentUser?.name||'Cashier',receivedAt:new Date().toISOString(),acknowledgedAt:new Date().toISOString(),discrepancies,items:accepted,...(productChanges?{productChanges}:{})};
 S.stockDispatches=S.stockDispatches||[];if(known)Object.assign(known,{acknowledgedAt:ack.acknowledgedAt,status,acknowledgement:ack});else S.stockDispatches.unshift({dispatchId:data.dispatchId,sender:data.sender||'Owner',receiver:data.receiver||'',createdAt:data.createdAt||'',acknowledgedAt:ack.acknowledgedAt,status,role:'receiver',items:data.items.map(x=>({...x})),...(data.syncAll?{syncAll:true,changeCount:ch.total,changes:[]}:{changes:Array.isArray(data.changes)?data.changes:[]}),acknowledgement:ack});
 logActivity('Stock dispatch received',data.dispatchId+' · '+accepted.map(x=>x.name+' '+x.received+'/'+x.sent).join('; ')+(ch.total?' · product details updated: '+ch.apply.length:''));save();
 if(known){window.pendingStockDispatch=null;closeModal();render('dispatch');return toast('Receipt confirmed. Stock updated.')}
 const blob=new Blob([JSON.stringify(ack,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=data.dispatchId+'.ack.nitram.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
 window.pendingStockDispatch=null;closeModal();render('dispatch');toast(status==='received'?'Receipt confirmed. Send acknowledgement to Owner.':'Receipt saved with discrepancies. Send acknowledgement to Owner.');
}
