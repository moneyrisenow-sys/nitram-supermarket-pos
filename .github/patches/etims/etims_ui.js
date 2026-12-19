// ---- KRA eTIMS: what the cashier and the Owner see. The KRA rules themselves are in etims.js. ----
const nitramEtimsLabels={awaiting:'Awaiting submission',submitted:'Submitted, awaiting KRA response',accepted:'Accepted by KRA',rejected:'Rejected by KRA',unknown:'Submission outcome unknown',attention:'Requires Owner attention'};
function nitramEtimsLabel(r){const d=r.data||{};if(r.status==='rejected'&&d.ownerResolved)return 'Closed by the Owner (never accepted by KRA)';if(r.status==='accepted'&&!d.saleId&&!d.orphan)return 'Accepted by KRA, not yet used by a sale';if(r.status==='accepted'&&d.orphan)return 'Accepted by KRA, then cancelled by credit note';return nitramEtimsLabels[r.status]||r.status}
const nitramEtimsE=v=>escapeScanHtml(String(v==null?'':v));
function nitramEtimsKraTime(s){const t=String(s||'');return /^\d{14}$/.test(t)?t.slice(0,4)+'-'+t.slice(4,6)+'-'+t.slice(6,8)+' '+t.slice(8,10)+':'+t.slice(10,12)+':'+t.slice(12,14):t}

// ---- a message window that does not disturb the sale window underneath ----
function nitramEtimsDialog(title,html,ok){
 let d=document.getElementById('etimsDlg');
 if(!d){d=document.createElement('div');d.id='etimsDlg';d.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,.55);display:grid;place-items:center;z-index:99999;padding:16px';document.body.appendChild(d)}
 d.innerHTML='<div style="background:#fff;color:#111;border-radius:12px;padding:22px;max-width:560px;width:100%;max-height:88vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.35)"><h2 style="margin:0 0 10px">'+nitramEtimsE(title)+'</h2><div id="etimsDlgBody">'+html+'</div>'+(ok?'<div style="margin-top:16px;text-align:right"><button class="btn" id="etimsDlgOk" onclick="nitramEtimsDialogOff()">'+nitramEtimsE(ok)+'</button></div>':'')+'</div>';
}
function nitramEtimsDialogOff(){const d=document.getElementById('etimsDlg');if(d)d.remove()}
function nitramEtimsStop(title,text){nitramEtimsDialog(title,'<p style="line-height:1.5">'+nitramEtimsE(text).replace(/\n/g,'<br>')+'</p>','OK')}
function nitramEtimsWait(text){nitramEtimsDialog('Sending to KRA…','<p class="muted">'+nitramEtimsE(text)+'</p><p class="muted">Please wait. A receipt can only be printed after KRA has answered. Do not close NITRAM.</p>')}
// The words shown for each way an invoice can end.
function nitramEtimsOutcomeText(row,what){
 const d=row.data||{};
 if(row.status==='rejected')return 'KRA refused the '+what+' ('+((d.rejection&&d.rejection.code)||'')+'): '+((d.rejection&&d.rejection.message)||'no reason given')+'\nNothing was sold and nothing was changed. Fix the cause and press Complete Sale again.';
 if(row.status==='attention')return ((d.attention&&d.attention.message)||'This needs the Owner.')+'\nNothing was completed. Ask the Owner to look at Settings, KRA eTIMS, Invoices.';
 if(row.status==='unknown')return 'KRA did not give a usable answer, so it is not known whether it took the '+what+'.\nDo not give the customer a receipt yet. Press Complete Sale again in a moment: the very same invoice number is sent again, never a new one.\nIf it still does not work the Owner will see it in Settings, KRA eTIMS, Invoices.';
 if(row.status==='awaiting')return 'NITRAM could not reach KRA ('+((d.lastError&&d.lastError.note)||'no connection')+').\nKRA does not allow invoicing without its answer, so the sale was not completed. Check the internet connection and press Complete Sale again.';
 if(row.status==='submitted')return 'KRA has not finished with this '+what+' yet. Wait a few seconds and press Complete Sale again.';
 return 'The '+what+' is in the state: '+row.status;
}

// ---- the customer's KRA PIN, optional, kept with the current sale ----
function nitramEtimsSaleBox(){
 if(!nitramEtimsOn())return '';
 const ref=S.cart.length?currentReference():'',cu=S.cartCustomer&&S.cartCustomer.ref===ref?S.cartCustomer:null;
 return '<div class="muted" style="margin-top:10px;font-size:12px">KRA eTIMS · <b>Sandbox test</b> · <button class="ghost" style="padding:3px 8px" onclick="nitramEtimsCustomer()">Customer PIN: '+(cu?nitramEtimsE(cu.tin):'none')+'</button></div>';
}
function nitramEtimsCustomer(){
 if(!S.cart.length)return toast('Add an item first');
 const ref=currentReference(),now=S.cartCustomer&&S.cartCustomer.ref===ref?S.cartCustomer:null;
 const tin=prompt('Customer KRA PIN (leave empty if the customer did not give one)',now?now.tin:'');
 if(tin===null)return;
 const t=String(tin).trim().toUpperCase();
 if(!t){S.cartCustomer=null;save();render('sale');return}
 if(!/^[A-Z]\d{9}[A-Z]$/.test(t))return toast('A KRA PIN looks like P051234567Z: a letter, nine digits, a letter');
 const name=prompt('Customer name (optional)',now?now.name:'');
 S.cartCustomer={ref,tin:t,name:String(name||'').trim().slice(0,60)};save();render('sale');
}

// ---- Complete Sale ----
// With eTIMS on, the sale is completed only after KRA accepted the invoice.
async function nitramEtimsCompleteSale(){
 if(window._nitramEtimsBusy)return toast('KRA is still working on a sale. Please wait.');
 if(S._completing)return;
 if(!nitramCompleteSaleLocal(true))return;   // the till's own checks first (shift, stock, payment step). They explain themselves.
 window._nitramEtimsBusy=true;
 try{await nitramEtimsRunSale()}
 catch(e){nitramEtimsStop('The sale was not completed','Something went wrong before KRA could be asked: '+String(e&&e.message||e)+'\nNothing was sold. Your cart is still here.')}
 finally{window._nitramEtimsBusy=false}
}
// Gets one stored invoice to a final answer: sends it, or waits for whoever already is.
async function nitramEtimsSettle(c,row){
 for(let round=0;round<3;round++){
  if(row.status==='accepted'||row.status==='rejected'||row.status==='attention')return row;
  if(row.status==='submitted'){row=await nitramEtimsAwait(row.id)||row;if(row.status==='submitted')return row;continue}
  const r=await nitramEtimsSend(c,row.id);row=r.row||row;
  if(r.busy&&row.status==='submitted'){row=await nitramEtimsAwait(row.id)||row}
  return row;
 }
 return row;
}
async function nitramEtimsRunSale(){
 const c=nitramEtimsConfig(),why=nitramEtimsProblems(c);
 if(why.length)return nitramEtimsStop('KRA eTIMS is on but not ready','The sale was not completed.\n'+why.join('\n')+'\nThe Owner can finish this in Settings, KRA eTIMS.');
 const ref=currentReference(),items=S.cart.map(x=>{const p=prod(x.id);return {id:x.id,name:p.name,qty:Number(x.qty),price:p.price}});
 const map=await nitramEtimsItemMap();
 let b=nitramEtimsLines(c,items,map);
 if(b.problems.length)return nitramEtimsStop('This sale cannot be sent to KRA yet','The sale was not completed.\n'+b.problems.join('\n'));
 nitramEtimsWait('Checking the products with KRA…');
 const reg=await nitramEtimsRegister(c,items,map);
 if(!reg.ok)return nitramEtimsStop('The sale was not completed',reg.message+'\nNothing was sold.');
 b=nitramEtimsLines(c,items,map);
 if(b.problems.length||b.lines.some(l=>!l.itemCd))return nitramEtimsStop('This sale cannot be sent to KRA yet','The sale was not completed.\n'+(b.problems.join('\n')||'A product has no KRA item code.'));
 const cu=S.cartCustomer&&S.cartCustomer.ref===ref?S.cartCustomer:null;
 const request=nitramEtimsRequest(c,{ref,lines:b.lines,sums:b.sums,stamp:nitramMpesaStamp(),pmtTyCd:nitramEtimsPay[S.payment]||'07',custTin:cu&&cu.tin,custNm:cu&&cu.name,cashier:S.shift&&S.shift.cashier||S.currentUser&&S.currentUser.name});
 if(nitramEtimsCents(request.totAmt)!==Math.round(total()*100))return nitramEtimsStop('The sale was not completed','The invoice total ('+money(request.totAmt)+') is not the same as the sale total ('+money(total())+'). Nothing was sent to KRA.');
 const prep=await nitramEtimsPrepare(c,'sale',ref,request,{lineRefs:b.refs,payment:S.payment,saleTotal:request.totAmt});
 if(prep.blocked)return nitramEtimsStop('The sale was not completed',prep.blocked);
 nitramEtimsWait('Sending invoice '+prep.row.invc_no+' to KRA…');
 const row=await nitramEtimsSettle(c,prep.row);
 if(row.status!=='accepted')return nitramEtimsStop(row.status==='rejected'?'KRA refused the invoice':row.status==='attention'?'Needs the Owner':'The sale was not completed',nitramEtimsOutcomeText(row,'invoice'));
 // KRA accepted it. Now the sale itself is recorded, carrying KRA's data.
 const rec=nitramEtimsRecordOf(row,c);
 window._nitramEtimsAttach=rec;
 nitramEtimsDialogOff();
 try{nitramCompleteSaleLocal()}finally{window._nitramEtimsAttach=null}
 const sale=S.sales&&S.sales[0];
 if(!sale||sale.receipt!==ref||!sale.etims||sale.etims.docId!==row.id)return nitramEtimsStop('Invoice accepted, sale not recorded','KRA accepted invoice '+row.invc_no+' for receipt '+ref+', but NITRAM could not record the sale.\nPress Complete Sale again: the same accepted invoice is used. Do NOT make a second invoice.');
 await nitramEtimsLink(row.id,sale);
 logActivity('KRA invoice accepted','Receipt '+sale.receipt+' · KRA invoice '+row.invc_no+' · KRA receipt '+rec.curRcptNo+'/'+rec.totRcptNo+' · '+rec.env);save();
}

// ---- returns: a credit note first, then the stock return ----
function nitramEtimsReasonCode(text){
 const t=String(text||'').toLowerCase();
 if(/damag|broken|spoil|expire/.test(t))return '03';
 if(/missing quantity|short/.test(t))return '01';
 if(/wrong|incorrect|data/.test(t))return '02';
 return '06';
}
function nitramEtimsCreditLines(c,orig,refs,picks){
 const lines=[],sums={};for(const k of ['A','B','C','D','E'])sums[k]={taxbl:0,tax:0};
 for(const {item,qty} of picks){
  const ref=refs.find(r=>String(r.id)===String(item.id)),line=ref&&orig.itemList[ref.itemSeq-1];
  if(!line)return {problem:'The original KRA invoice has no line for "'+(item.name||item.id)+'".'};
  const rate=Number(orig['taxRt'+line.taxTyCd]),priceC=nitramEtimsCents(line.prc),totC=priceC*qty,taxC=nitramEtimsTaxOf(totC,rate);
  sums[line.taxTyCd].taxbl+=totC-taxC;sums[line.taxTyCd].tax+=taxC;
  lines.push(Object.assign({},line,{itemSeq:lines.length+1,pkg:qty,qty,splyAmt:nitramEtimsMoney(totC),taxblAmt:nitramEtimsMoney(totC-taxC),totTaxAmt:nitramEtimsMoney(taxC),totAmt:nitramEtimsMoney(totC)}));
 }
 return {lines,sums,rates:{A:orig.taxRtA,B:orig.taxRtB,C:orig.taxRtC,D:orig.taxRtD,E:orig.taxRtE}};
}
function nitramEtimsFiscalised(s){return !!(s&&s.etims&&typeof s.etims==='object'&&s.etims.status==='accepted')}
function nitramReadReturnPicks(s,only){
 const picks=[];
 for(const x of s.items){
  if(only!==null&&String(x.id)!==String(only))continue;
  const input=document.getElementById('return-'+safeId(x.id)),qty=Number(input&&input.value||0),already=Number((s.returnedItems||{})[x.id]||0);
  if(only===null&&qty===0)continue;
  if(!Number.isInteger(qty)||qty<(only!==null?1:0)||qty>Number(x.qty)-already)return {error:only!==null?'Enter a valid return quantity within the remaining quantity':'Check return quantities. They cannot exceed the unreturned quantity.'};
  if(qty>0)picks.push({item:x,qty});
 }
 if(!picks.length)return {error:'Enter a return quantity first'};
 for(const {item} of picks)if(!prod(item.id))return {error:'Product missing: '+(item.name||item.id)+'. No return processed.'};
 return {picks};
}
async function nitramEtimsReturn(id,only){
 const s=S.sales.find(x=>String(x.id)===String(id));if(!s)return;
 if(!['Owner','Admin'].includes(S.activeRole))return toast('Only Owner/Admin can return sold stock');
 if(window._nitramEtimsBusy)return toast('KRA is still working. Please wait.');
 const got=nitramReadReturnPicks(s,only===undefined?null:only);if(got.error)return toast(got.error);
 const reason=document.getElementById('returnReason')?.value||'Customer returned item';
 if(!confirm('Return the selected items? NITRAM first sends a credit note to KRA for the original invoice '+s.etims.invcNo+'. If KRA does not accept it, nothing is changed.'))return;
 window._nitramEtimsBusy=true;
 try{await nitramEtimsRunReturn(s,only===undefined?null:only,got.picks,reason)}
 catch(e){nitramEtimsStop('The return was not recorded','Something went wrong before KRA could be asked: '+String(e&&e.message||e)+'\nNothing was changed.')}
 finally{window._nitramEtimsBusy=false}
}
async function nitramEtimsRunReturn(s,only,picks,reason){
 const c=nitramEtimsConfig(),why=nitramEtimsProblems(c);
 if(why.length)return nitramEtimsStop('KRA eTIMS is not ready','This sale has a KRA invoice, so a credit note is needed before stock is returned.\n'+why.join('\n'));
 const doc=await nitramFiscalGet({id:s.etims.docId});
 if(!doc||!doc.data.request||!doc.data.lineRefs)return nitramEtimsStop('The original invoice record is not on this computer','This sale has KRA invoice '+s.etims.invcNo+', but its full record is not in this computer\'s KRA ledger, so NITRAM cannot build the credit note. Ask the Owner. Nothing was changed.');
 const orig=doc.data.request,made=nitramEtimsCreditLines(c,orig,doc.data.lineRefs,picks);
 if(made.problem)return nitramEtimsStop('The return was not recorded',made.problem);
 const request=nitramEtimsRequest(Object.assign({},c,{rates:made.rates}),{ref:s.receipt+'-CN',lines:made.lines,sums:made.sums,stamp:nitramMpesaStamp(),credit:true,orgInvcNo:doc.invc_no,reasonCd:nitramEtimsReasonCode(reason),pmtTyCd:orig.pmtTyCd,custTin:orig.custTin,custNm:orig.custNm,cashier:S.currentUser&&S.currentUser.name});
 const prep=await nitramEtimsPrepare(c,'credit_note',s.receipt+'-CN',request,{lineRefs:made.lines.map((l,i)=>({id:String(picks[i].item.id),itemSeq:l.itemSeq})),originalDocId:doc.id,originalInvcNo:doc.invc_no,reason});
 if(prep.blocked)return nitramEtimsStop('The return was not recorded',prep.blocked);
 nitramEtimsWait('Sending credit note '+prep.row.invc_no+' for invoice '+doc.invc_no+' to KRA…');
 const row=await nitramEtimsSettle(c,prep.row);
 if(row.status!=='accepted')return nitramEtimsStop(row.status==='rejected'?'KRA refused the credit note':row.status==='attention'?'Needs the Owner':'The return was not recorded',nitramEtimsOutcomeText(row,'credit note').replace('press Complete Sale again','press Return again').replace('Press Complete Sale again','Press Return again'));
 const before=Number(s.returnedQty||0),rec=nitramEtimsRecordOf(row,c);
 nitramEtimsDialogOff();
 const keep=window.confirm;window.confirm=()=>true;   // the Owner already confirmed above
 try{only!==null?nitramReturnItemLocal(s.id,only):nitramReturnLocal(s.id)}finally{window.confirm=keep}
 const s2=S.sales.find(x=>String(x.id)===String(s.id));
 if(!s2||Number(s2.returnedQty||0)<=before)return nitramEtimsStop('Credit note accepted, stock not returned','KRA accepted credit note '+row.invc_no+', but NITRAM could not record the stock return.\nPress Return again: the same accepted credit note is used. Do NOT make a second one.');
 s2.creditNotes=s2.creditNotes||[];
 rec.items=picks.map(({item,qty})=>({id:item.id,name:item.name,qty,price:item.price}));rec.reason=reason;rec.at=new Date().toISOString();
 s2.creditNotes.push(rec);
 logActivity('KRA credit note accepted','Receipt '+s2.receipt+' · credit note '+row.invc_no+' for invoice '+doc.invc_no);save();
 await nitramEtimsLink(row.id,{id:s2.id,receipt:s2.receipt,paymentDetails:null});
 try{saleDetails(s2)}catch(e){}
}

// ---- receipts ----
function nitramEtimsTaxLines(r){return Object.keys(r.tax||{}).map(k=>'  '+k+'  '+Number(r.tax[k].rate).toFixed(2)+'%   taxable '+Number(r.tax[k].taxable).toFixed(2)+'   tax '+Number(r.tax[k].tax).toFixed(2))}
function nitramEtimsPlainLines(s){
 const r=s&&s.etims;
 if(!r||typeof r!=='object'||r.status!=='accepted')return [];   // an ordinary receipt prints exactly as before
 const out=[];
 if(r.env==='sandbox')out.push('[C][B]KRA SANDBOX TEST','[C]NOT A REAL TAX INVOICE');
 out.push('[L]------------------------------------------','[B]KRA '+(r.type==='credit_note'?'CREDIT NOTE':'INVOICE')+' No: '+r.invcNo,'KRA receipt: '+r.curRcptNo+' / '+r.totRcptNo);
 if(r.orgInvcNo)out.push('Original KRA invoice: '+r.orgInvcNo);
 out.push('Taxpayer PIN: '+r.tin+(r.custTin?'   Customer PIN: '+r.custTin:''),'KRA time: '+nitramEtimsKraTime(r.sdcDateTime),'SCU ID: '+(r.sdcId||'-')+'   MRC: '+(r.mrcNo||'-'),'Internal data: '+r.intrlData,'Receipt signature: '+r.rcptSign);
 nitramEtimsTaxLines(r).forEach(l=>out.push(l));
 out.push('KRA QR code: not printed (format not confirmed)');
 return out;
}
function nitramEtimsReceiptHtml(s){
 const r=s&&s.etims;
 if(!r||typeof r!=='object'||r.status!=='accepted')return '<div class="receipt-small">eTIMS: DEMO ONLY — NOT A KRA INVOICE</div>';
 const row=(a,b)=>'<div class="rrow"><span>'+nitramEtimsE(a)+'</span><b style="word-break:break-all;text-align:right">'+nitramEtimsE(b)+'</b></div>';
 return '<div class="receipt-small" style="text-align:left">'+(r.env==='sandbox'?'<div style="text-align:center;font-weight:700;border:2px solid #b42318;color:#b42318;padding:6px;margin-bottom:6px">KRA SANDBOX TEST<br>NOT A REAL TAX INVOICE</div>':'')
  +'<div style="text-align:center;font-weight:700">KRA '+(r.type==='credit_note'?'CREDIT NOTE':'TAX INVOICE')+' DATA</div>'
  +row('KRA invoice no',r.invcNo)+row('KRA receipt no',r.curRcptNo+' / '+r.totRcptNo)+(r.orgInvcNo?row('Original KRA invoice',r.orgInvcNo):'')
  +row('Taxpayer PIN',r.tin)+(r.custTin?row('Customer PIN',r.custTin):'')+row('KRA time',nitramEtimsKraTime(r.sdcDateTime))
  +row('SCU ID',r.sdcId||'-')+row('MRC no',r.mrcNo||'-')+row('Internal data',r.intrlData)+row('Receipt signature',r.rcptSign)
  +nitramEtimsTaxLines(r).map(l=>'<div style="font-family:monospace;white-space:pre">'+nitramEtimsE(l)+'</div>').join('')
  +'<div style="margin-top:6px;color:#555">The KRA QR code is not printed yet: its format has not been confirmed by KRA.</div></div>';
}
// The receipt of one credit note, opened from the sale details.
function nitramEtimsCreditNoteView(saleId,i){
 const s=S.sales.find(x=>String(x.id)===String(saleId)),cn=s&&(s.creditNotes||[])[i];if(!cn)return;
 const lines=['[C][B]'+(S.storeName||'STORE'),'[C]CREDIT NOTE','[L]------------------------------------------','[B]Receipt No: '+s.receipt,'Reason: '+(cn.reason||''),'[L]------------------------------------------'];
 (cn.items||[]).forEach(x=>{lines.push('[B]'+x.name);lines.push('  '+x.qty+' x '+Number(x.price||0).toFixed(2)+'   '+(Number(x.price||0)*Number(x.qty||0)).toFixed(2))});
 lines.push('[L]------------------------------------------','[B]CREDIT TOTAL: KES '+Number(cn.totAmt||0).toFixed(2),...nitramEtimsPlainLines({etims:cn}),'');
 window._nitramReceiptToPrint={__plain:lines.join('\n')};
 const m=document.getElementById('modal');m.style.display='grid';
 m.innerHTML='<div class="modalbox receipt-modal"><div class="receipt"><header style="text-align:center"><h2 style="margin:0">'+nitramEtimsE(S.storeName||'STORE')+'</h2><div class="receipt-subtitle">CREDIT NOTE</div></header><hr><div class="receipt-meta"><div><b>Receipt No:</b> '+nitramEtimsE(s.receipt)+'</div><div><b>Reason:</b> '+nitramEtimsE(cn.reason||'')+'</div></div><hr>'
  +(cn.items||[]).map(x=>'<div class="rrow receipt-item-row"><span>'+nitramEtimsE(x.name)+'<br><small>Qty '+x.qty+' × '+money(x.price)+'</small></span><b>'+money(Number(x.price||0)*Number(x.qty||0))+'</b></div>').join('')
  +'<hr><div class="rrow receipt-grand-total"><b>CREDIT TOTAL</b><b>'+money(cn.totAmt||0)+'</b></div><hr>'+nitramEtimsReceiptHtml({etims:cn})+'</div><div class="receipt-actions" style="text-align:center;margin-top:14px"><button class="btn" onclick="printReceiptDirect()">🖨 Print</button> <button class="btn gray" onclick="closeModal()">Close</button></div></div>';
}
// Shown under the sale details: the KRA invoice and any credit notes.
function nitramEtimsDecorate(s){
 const box=document.querySelector('#modal .modalbox');if(!box||!s)return;
 const r=s.etims;let html;
 if(r&&typeof r==='object'&&r.status==='accepted')html='<b>KRA eTIMS</b>'+(r.env==='sandbox'?' <span class="pill" style="background:#fee4e2;color:#b42318">Sandbox test</span>':'')+'<div class="muted" style="margin-top:4px">Invoice '+nitramEtimsE(r.invcNo)+' · KRA receipt '+nitramEtimsE(r.curRcptNo)+'/'+nitramEtimsE(r.totRcptNo)+' · accepted '+nitramEtimsE(nitramEtimsKraTime(r.sdcDateTime))+'</div>';
 else html='<b>KRA eTIMS</b><div class="muted" style="margin-top:4px">This sale was not sent to KRA.</div>';
 const cns=(s.creditNotes||[]).map((cn,i)=>'<div class="muted" style="margin-top:4px">Credit note '+nitramEtimsE(cn.invcNo)+' · '+money(cn.totAmt)+' <button class="ghost" style="padding:3px 8px" onclick="nitramEtimsCreditNoteView('+Number(s.id)+','+i+')">View / print</button></div>').join('');
 box.insertAdjacentHTML('beforeend','<div class="card" style="margin-top:12px">'+html+cns+'</div>');
}

// ---- Settings: KRA eTIMS (Owner only) ----
function nitramEtimsSettingsPanel(){
 if(S.activeRole!=='Owner')return '<section class="panel"><div class="payment-note">Only the Owner can change the KRA eTIMS settings.</div></section>';
 setTimeout(()=>{nitramEtimsLoadCodes().then(()=>{nitramEtimsProductsPaint();nitramEtimsUnitsPaint()});nitramEtimsInvoicesPaint()},0);
 const c=nitramEtimsConfig(),e=S.etims||{},problems=nitramEtimsProblems(c);
 const f=(id,label,val,ph,extra)=>'<label>'+label+'<input id="'+id+'" value="'+nitramEtimsE(val)+'" placeholder="'+nitramEtimsE(ph||'')+'" '+(extra||'')+'></label>';
 return '<section class="panel"><div class="section-heading"><div><h3>KRA eTIMS (OSCU)</h3><p class="muted">Sends each sale to KRA as an electronic tax invoice, and each return as a credit note.</p></div><span class="settings-icon">🧾</span></div>'
  +'<div class="payment-note" style="border-color:#b42318"><b>SANDBOX ONLY.</b> This build talks to KRA\'s test system, not the real one. It has not been approved by KRA and is not certified. Invoices made here are test invoices and are marked so on the receipt. Do not use it for real customers until KRA has approved NITRAM and a production build is released.</div>'
  +'<div class="preference-row"><div><b>Send sales to KRA eTIMS (Sandbox)</b><p class="muted">When on, a sale completes only after KRA accepts its invoice. KRA does not allow invoicing without its answer, so with no internet or no answer from KRA, sales cannot be completed.</p></div><label class="switch"><input id="etimsSetEnabled" type="checkbox" '+(c.enabled?'checked':'')+'><span></span></label></div>'
  +'<div class="formgrid" style="margin-top:12px">'
  +f('etimsSetTin','Taxpayer KRA PIN',e.tin||'','for example P051234567Z','maxlength="11" style="text-transform:uppercase"')
  +f('etimsSetBhf','Branch ID (head office is 00)',e.bhfId||'00','00','maxlength="2" inputmode="numeric"')
  +f('etimsSetDvc','Device serial number (from KRA)',e.dvcSrlNo||'','given by KRA when the OSCU was approved')
  +f('etimsSetBiz','Registered business name',e.bizName||'','as registered with KRA')
  +f('etimsSetAdr','Address (printed on receipts)',e.address||'','optional')
  +f('etimsSetTop','Receipt top message (20 letters)',e.topMsg||'','optional','maxlength="20"')
  +f('etimsSetBtm','Receipt bottom message (20 letters)',e.btmMsg||'','optional','maxlength="20"')
  +f('etimsSetCls','KRA item classification code (10 digits) for general goods',e.defaultClass||'','from the KRA item classification list','maxlength="10" inputmode="numeric"')
  +'<label>Packaging unit code<input id="etimsSetPkg" list="etimsPkgList" value="'+nitramEtimsE(e.pkgUnit||'')+'" placeholder="for example NT" maxlength="5" style="text-transform:uppercase"><datalist id="etimsPkgList">'+nitramEtimsCodeOptions('pkg').map(o=>'<option value="'+nitramEtimsE(o.cd)+'">'+nitramEtimsE(o.nm)+'</option>').join('')+'</datalist></label>'
  +f('etimsSetStart','First invoice number to use',e.startNo||1,'1','inputmode="numeric"')
  +'</div>'
  +'<div class="preference-row"><div><b>Register products with KRA automatically</b><p class="muted">Before a product is sold for the first time (or after its name, price, tax class or unit changes), NITRAM registers it with KRA.</p></div><label class="switch"><input id="etimsSetAuto" type="checkbox" '+(c.autoRegister?'checked':'')+'><span></span></label></div>'
  +'<h4 style="margin-top:16px">Tax rates (prices in NITRAM include the tax)</h4><div class="formgrid">'+['A','B','C','D','E'].map(k=>'<label>'+nitramEtimsE(nitramEtimsTax[k])+' (%)<input id="etimsRate'+k+'" value="'+nitramEtimsE(c.rates[k])+'" inputmode="decimal"></label>').join('')+'</div>'
  +'<p class="muted" id="etimsRateHint"></p>'
  +'<div class="settings-actions"><button class="btn" onclick="nitramEtimsSaveSettings()">Save KRA settings</button><button class="ghost" onclick="nitramEtimsDoInit()">Set up the device with KRA</button><button class="ghost" onclick="nitramEtimsDoSync()">Fetch KRA\'s code lists</button><button class="ghost" onclick="nitramEtimsSelfTest()">Run the KRA Sandbox self-test</button></div>'
  +'<div id="etimsMsg" class="payment-note" style="display:none;margin-top:12px;white-space:pre-wrap"></div>'
  +'<div class="payment-note" style="margin-top:12px"><b>Status.</b> '+(problems.length?'Not ready: '+nitramEtimsE(problems[0])+(problems.length>1?' (and '+(problems.length-1)+' more)':''):'Settings complete. Device set up with KRA'+(e.device&&e.device.taxprNm?' for '+nitramEtimsE(e.device.taxprNm):'')+'.')+' Nothing here has been checked by KRA\'s Sandbox until you run the self-test.</div>'
  +'<h4 style="margin-top:18px">Units of measure</h4><div id="etimsUnits" class="muted">Loading…</div>'
  +'<h4 style="margin-top:18px">Products: KRA tax class</h4><div id="etimsProducts" class="muted">Loading…</div>'
  +'<h4 style="margin-top:18px">Invoices</h4><div id="etimsInvoices" class="muted">Loading…</div>'
  +'<div class="settings-actions"><button class="ghost" onclick="nitramEtimsExport()">Export all KRA invoices and credit notes (CSV)</button></div>'
  +'<p class="muted" style="margin-top:12px">The KRA communication key is kept by the NITRAM desktop app in Windows protected storage, is never shown, and is left out of backup files. Invoice records are kept separately from backups, and are never deleted: a sale that has a KRA invoice is corrected only with a credit note.</p></section>';
}
// The settings page is redrawn after a change; the message is kept and shown again so the Owner always sees what happened.
function nitramEtimsRedraw(){const l=window._nitramEtimsLastMsg;render('settings');if(l)nitramEtimsMsg(l.text,l.good)}
function nitramEtimsMsg(text,good){window._nitramEtimsLastMsg={text,good};const b=document.getElementById('etimsMsg');if(!b)return;b.style.display='block';b.style.color=good?'#0a7a3b':'#b42318';b.textContent=text}
async function nitramEtimsSaveSettings(quiet){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 const v=id=>{const el=document.getElementById(id);return el?el.value.trim():''},rates={};
 for(const k of ['A','B','C','D','E']){const r=v('etimsRate'+k);if(r===''||!Number.isFinite(Number(r))||Number(r)<0||Number(r)>100){nitramEtimsMsg('The tax rate for class '+k+' must be a number from 0 to 100.');return false}rates[k]=Number(r)}
 const start=Math.floor(Number(v('etimsSetStart')||1));if(!(start>=1)){nitramEtimsMsg('The first invoice number must be 1 or more.');return false}
 const had=!!(S.etims&&S.etims.enabled),want=!!document.getElementById('etimsSetEnabled').checked;
 S.etims=Object.assign({},S.etims,{tin:v('etimsSetTin').toUpperCase(),bhfId:v('etimsSetBhf')||'00',dvcSrlNo:v('etimsSetDvc'),bizName:v('etimsSetBiz'),address:v('etimsSetAdr'),topMsg:v('etimsSetTop'),btmMsg:v('etimsSetBtm'),defaultClass:v('etimsSetCls'),pkgUnit:v('etimsSetPkg').toUpperCase(),autoRegister:!!document.getElementById('etimsSetAuto').checked,rates,env:'sandbox'});
 const notes=[];
 let started=false;try{started=Object.keys((await nitramLedger('fiscal_counts',{env:'sandbox'})).counts||{}).length>0}catch(e){}
 if(!started)S.etims.startNo=start;else if(start!==(Number(S.etims.startNo)||1)){notes.push('The first invoice number cannot change once an invoice exists. Other settings were saved.')}
 let enabled=want;
 if(want&&!had){
  const why=nitramEtimsProblems(nitramEtimsConfig());
  if(why.length){enabled=false;notes.push('KRA eTIMS stays off until the settings are complete:\n'+why.join('\n'))}
  else if(!confirm('Switch on KRA eTIMS (Sandbox)?\n\nEvery sale on this computer will then be sent to KRA\'s TEST system and cannot be completed without KRA\'s answer. Receipts are marked as a sandbox test. Use this only on a test computer or while testing.')){enabled=false;notes.push('KRA eTIMS was not switched on.')}
 }
 S.etims.enabled=enabled;
 if(enabled!==had)logActivity(enabled?'KRA eTIMS switched on (Sandbox)':'KRA eTIMS switched off','by '+(S.currentUser&&S.currentUser.name||'Owner'));
 save();
 if(!quiet){toast('KRA settings saved');window._nitramEtimsLastMsg={text:notes.length?notes.join('\n\n'):'Saved.',good:!notes.length};nitramEtimsRedraw()}
 return true;
}
async function nitramEtimsDoInit(){
 if(!(await nitramEtimsSaveSettings(true)))return;
 nitramEtimsMsg('Asking KRA to verify the device…',true);
 const r=await nitramEtimsInit();nitramEtimsMsg(r.message,r.ok);if(r.ok)nitramEtimsRedraw();
}
async function nitramEtimsDoSync(){
 nitramEtimsMsg('Asking KRA for its code lists…',true);
 const r=await nitramEtimsSyncCodes();nitramEtimsMsg(r.message,r.ok);
 if(r.ok){const t=nitramEtimsCodeOptions('tax'),hint=document.getElementById('etimsRateHint');if(hint&&t.length)hint.textContent='KRA\'s tax types: '+t.map(o=>o.cd+' = '+o.nm).join(' · ')+'. Check that the rates above match.';nitramEtimsUnitsPaint();nitramEtimsRedraw()}
}
function nitramEtimsUnitsPaint(){
 const box=document.getElementById('etimsUnits');if(!box)return;
 const c=nitramEtimsConfig(),keys=[...new Set((S.products||[]).map(nitramEtimsUnitKey))].sort(),opts=nitramEtimsCodeOptions('qty');
 box.innerHTML='<datalist id="etimsQtyList">'+opts.map(o=>'<option value="'+nitramEtimsE(o.cd)+'">'+nitramEtimsE(o.nm)+'</option>').join('')+'</datalist>'
  +'<table class="table"><thead><tr><th>Unit used by products</th><th>KRA quantity unit code</th></tr></thead><tbody>'+keys.map(k=>'<tr><td>'+nitramEtimsE(k)+'</td><td><input list="etimsQtyList" value="'+nitramEtimsE(c.unitMap[k]||'')+'" maxlength="5" style="width:90px;text-transform:uppercase" onchange="nitramEtimsSetUnit(\''+nitramEtimsE(k).replace(/'/g,"\\'")+'\',this.value)"></td></tr>').join('')+'</tbody></table>'
  +(opts.length?'':'<p class="muted">Fetch KRA\'s code lists to choose from KRA\'s own unit codes.</p>');
}
function nitramEtimsSetUnit(key,value){
 if(S.activeRole!=='Owner')return;const v=String(value||'').trim().toUpperCase();
 if(v&&!/^[A-Z0-9]{1,5}$/.test(v))return toast('A KRA unit code is 1 to 5 letters or digits');
 const map=Object.assign({},(S.etims||{}).unitMap);if(v)map[key]=v;else delete map[key];
 S.etims=Object.assign({},S.etims,{unitMap:map});logActivity('KRA unit code set',key+' → '+(v||'none'));save();
}
window._nitramEtimsPage=0;window._nitramEtimsOnlyOpen=false;
function nitramEtimsProductsPaint(){
 const box=document.getElementById('etimsProducts');if(!box)return;
 const per=25,all=(S.products||[]),list=window._nitramEtimsOnlyOpen?all.filter(p=>!nitramEtimsTax[p.kraTax]):all,pages=Math.max(1,Math.ceil(list.length/per));
 window._nitramEtimsPage=Math.max(0,Math.min(window._nitramEtimsPage,pages-1));
 const unset=all.filter(p=>!nitramEtimsTax[p.kraTax]).length,rows=list.slice(window._nitramEtimsPage*per,window._nitramEtimsPage*per+per);
 const sel=(p)=>'<select onchange="nitramEtimsSetProduct(\''+nitramEtimsE(String(p.id)).replace(/'/g,"\\'")+'\',this.value)"><option value="">— choose —</option>'+Object.keys(nitramEtimsTax).map(k=>'<option value="'+k+'" '+(p.kraTax===k?'selected':'')+'>'+nitramEtimsE(nitramEtimsTax[k])+'</option>').join('')+'</select>';
 box.innerHTML='<p class="muted">'+unset+' of '+all.length+' products have no KRA tax class. NITRAM never guesses it: a sale containing such a product cannot be invoiced. The old system\'s VAT column is shown only as a hint.</p>'
  +'<div class="settings-actions"><label><input type="checkbox" '+(window._nitramEtimsOnlyOpen?'checked':'')+' onchange="window._nitramEtimsOnlyOpen=this.checked;window._nitramEtimsPage=0;nitramEtimsProductsPaint()"> Show only products without a class</label>'
  +'<select id="etimsBulk"><option value="">Set every product without a class to…</option>'+Object.keys(nitramEtimsTax).map(k=>'<option value="'+k+'">'+nitramEtimsE(nitramEtimsTax[k])+'</option>').join('')+'</select><button class="ghost" onclick="nitramEtimsBulk()">Apply</button></div>'
  +'<table class="table"><thead><tr><th>Product</th><th>Old system said</th><th>KRA tax class</th><th>Item class (10 digits, blank = general goods)</th></tr></thead><tbody>'+rows.map(p=>'<tr><td>'+nitramEtimsE(p.name)+'<div class="muted">'+nitramEtimsE(p.barcode||p.id)+'</div></td><td>'+nitramEtimsE(p.vatType||'')+(p.taxIncluded?' · '+nitramEtimsE(p.taxIncluded):'')+'</td><td>'+sel(p)+'</td><td><input value="'+nitramEtimsE(p.kraClass||'')+'" maxlength="10" inputmode="numeric" style="width:120px" onchange="nitramEtimsSetClass(\''+nitramEtimsE(String(p.id)).replace(/'/g,"\\'")+'\',this.value)"></td></tr>').join('')+'</tbody></table>'
  +'<div class="settings-actions"><button class="ghost" '+(window._nitramEtimsPage<=0?'disabled':'')+' onclick="window._nitramEtimsPage--;nitramEtimsProductsPaint()">Previous</button><span class="muted">Page '+(window._nitramEtimsPage+1)+' of '+pages+'</span><button class="ghost" '+(window._nitramEtimsPage>=pages-1?'disabled':'')+' onclick="window._nitramEtimsPage++;nitramEtimsProductsPaint()">Next</button></div>';
}
function nitramEtimsSetProduct(id,value){
 if(S.activeRole!=='Owner')return;const p=prod(id);if(!p)return;
 if(value&&!nitramEtimsTax[value])return;
 p.kraTax=value||'';logActivity('KRA tax class set',p.name+' → '+(value||'none'));save();
}
function nitramEtimsSetClass(id,value){
 if(S.activeRole!=='Owner')return;const p=prod(id);if(!p)return;const v=String(value||'').trim();
 if(v&&!/^\d{10}$/.test(v))return toast('An item classification code is 10 digits');
 p.kraClass=v;logActivity('KRA item class set',p.name+' → '+(v||'general goods'));save();
}
function nitramEtimsBulk(){
 if(S.activeRole!=='Owner')return;const v=document.getElementById('etimsBulk').value;if(!v)return toast('Choose a tax class first');
 const open=(S.products||[]).filter(p=>!nitramEtimsTax[p.kraTax]);if(!open.length)return toast('Every product already has a class');
 if(!confirm('Set the KRA tax class of '+open.length+' product(s) to '+nitramEtimsTax[v]+'? Check that this is true for ALL of them. This is a tax decision. It is recorded in the activity log.'))return;
 open.forEach(p=>{p.kraTax=v});logActivity('KRA tax class set for many products',open.length+' products → '+v);save();nitramEtimsProductsPaint();toast(open.length+' products set');
}

// ---- invoices: what the Owner can see and do ----
async function nitramEtimsInvoicesPaint(){
 const box=document.getElementById('etimsInvoices');if(!box||S.activeRole!=='Owner')return;
 let counts,rows;
 try{counts=(await nitramLedger('fiscal_counts',{env:'sandbox'})).counts||{};rows=(await nitramLedger('fiscal_list',{env:'sandbox',limit:60})).rows}catch(e){box.textContent='The invoice record could not be read.';return}
 const saleRefs=new Set((S.sales||[]).map(s=>String(s.receipt)));
 const orphan=r=>r.status==='accepted'&&r.doc_type==='sale'&&!(r.data&&r.data.saleId)&&!(r.data&&r.data.orphan)&&Date.now()-Date.parse(r.updated_at)>120000;
 const head=Object.keys(nitramEtimsLabels).map(k=>nitramEtimsLabels[k]+': <b>'+(counts[k]||0)+'</b>').join(' · ');
 if(!rows.length){box.innerHTML='<p>'+head+'</p><p>No invoices yet.</p>';return}
 box.innerHTML='<p>'+head+'</p><table class="table"><thead><tr><th>Time (Nairobi)</th><th>Type</th><th>Receipt</th><th>KRA no</th><th>State</th><th>Detail</th><th></th></tr></thead><tbody>'+rows.map(r=>{
  const d=r.data||{},detail=(d.rejection&&d.rejection.message)||(d.attention&&d.attention.message)||(d.lastUnknown&&d.lastUnknown.note)||(d.lastError&&d.lastError.note)||(d.ownerResolved&&d.ownerResolved.note)||(orphan(r)?'KRA accepted this invoice but no sale used it.':'');
  const acts=[];
  if(['awaiting','unknown'].includes(r.status))acts.push('<button class="ghost" onclick="nitramEtimsRetry(\''+r.id+'\')">Send again now</button>');
  if(['awaiting','unknown','attention'].includes(r.status))acts.push('<button class="ghost" onclick="nitramEtimsResolve(\''+r.id+'\')">Resolve…</button>');
  if(orphan(r))acts.push('<button class="ghost" onclick="nitramEtimsCancelOrphan(\''+r.id+'\')">Cancel with credit note</button>');
  acts.push('<button class="ghost" onclick="nitramEtimsHistory(\''+r.id+'\')">History</button>');
  return '<tr><td>'+nitramEtimsE(nitramNairobi(r.created_at))+'</td><td>'+(r.doc_type==='credit_note'?'Credit note':'Sale')+(d.selfTest?' (self-test)':'')+'</td><td>'+nitramEtimsE(r.local_ref)+'</td><td>'+r.invc_no+'</td><td>'+nitramEtimsE(nitramEtimsLabel(r))+'</td><td>'+nitramEtimsE(detail)+'</td><td>'+acts.join(' ')+'</td></tr>';
 }).join('')+'</tbody></table>';
}
async function nitramEtimsRetry(id){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 if(window._nitramEtimsBusy)return toast('KRA is working on a sale. Try again in a moment.');
 window._nitramEtimsBusy=true;
 try{const c=nitramEtimsConfig(),r=await nitramEtimsSend(c,id);toast(r.busy?'It is already being sent.':'Now: '+(nitramEtimsLabels[(r.row||{}).status]||'done'))}
 catch(e){toast('Could not send: '+String(e&&e.message||e))}
 finally{window._nitramEtimsBusy=false}
 nitramEtimsInvoicesPaint();
}
// The Owner closes an invoice that will never be accepted, after dealing with it outside NITRAM.
async function nitramEtimsResolve(id){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 const row=await nitramFiscalGet({id});if(!row)return;
 const note=prompt('Write what you found out and decided (at least 5 letters). Only close this invoice if you have checked with KRA that it is NOT on KRA\'s records, or you accept that it may be. For example: "Checked in the KRA portal on 10 Dec: no such invoice." This cannot be undone.');
 if(note===null)return;
 if(String(note).trim().length<5)return toast('Write a few words about what was checked, so it can be understood later');
 const by=String(S.currentUser&&S.currentUser.name||'Owner');
 const r=await nitramFiscalUpdate(id,['awaiting','unknown','attention'],'rejected',{ownerResolved:{note:String(note).trim().slice(0,300),by,at:new Date().toISOString(),was:row.status}},{name:'owner_resolved',detail:{by,was:row.status}});
 if(r.changed){logActivity('KRA invoice closed by the Owner','Invoice '+row.invc_no+' · '+row.local_ref+' · was '+row.status);save();toast('Closed. The note is kept with the invoice record.')}
 else toast('This invoice changed in the meantime. Look at it again.');
 nitramEtimsInvoicesPaint();
}
// An accepted invoice that no sale used (the cart was abandoned, or the sale could not be saved) is cancelled by a credit note for all of it.
async function nitramEtimsCancelOrphan(id){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 if(window._nitramEtimsBusy)return toast('KRA is working. Try again in a moment.');
 const doc=await nitramFiscalGet({id});if(!doc||doc.status!=='accepted'||doc.data.saleId)return toast('This invoice is not available for that');
 if(!confirm('KRA accepted invoice '+doc.invc_no+' (receipt '+doc.local_ref+') but no sale used it. Send a credit note to KRA that cancels all of it?'))return;
 window._nitramEtimsBusy=true;
 try{
  const c=nitramEtimsConfig(),orig=doc.data.request,picks=doc.data.lineRefs.map(r=>({item:{id:r.id,name:orig.itemList[r.itemSeq-1].itemNm},qty:orig.itemList[r.itemSeq-1].qty}));
  const made=nitramEtimsCreditLines(c,orig,doc.data.lineRefs,picks);
  const request=nitramEtimsRequest(Object.assign({},c,{rates:made.rates}),{ref:doc.local_ref+'-CN',lines:made.lines,sums:made.sums,stamp:nitramMpesaStamp(),credit:true,orgInvcNo:doc.invc_no,reasonCd:'06',pmtTyCd:orig.pmtTyCd,custTin:orig.custTin,custNm:orig.custNm,cashier:S.currentUser&&S.currentUser.name});
  const prep=await nitramEtimsPrepare(c,'credit_note',doc.local_ref+'-CN',request,{lineRefs:made.lines.map((l,i)=>({id:picks[i].item.id,itemSeq:l.itemSeq})),originalDocId:doc.id,originalInvcNo:doc.invc_no,reason:'Invoice not used by any sale'});
  if(prep.blocked){toast(prep.blocked);return}
  const row=await nitramEtimsSettle(c,prep.row);
  if(row.status==='accepted'){await nitramFiscalUpdate(doc.id,['accepted'],'accepted',{orphan:'credited',creditNoteDocId:row.id},{name:'cancelled_by_credit_note',detail:{creditNote:row.invc_no}});await nitramFiscalUpdate(row.id,['accepted'],'accepted',{saleId:'none',note:'cancels an invoice no sale used'},{name:'linked_to_original',detail:{invoice:doc.invc_no}});logActivity('KRA invoice cancelled by credit note','Invoice '+doc.invc_no+' · credit note '+row.invc_no);save();toast('Credit note '+row.invc_no+' accepted by KRA.')}
  else toast(nitramEtimsOutcomeText(row,'credit note').split('\n')[0]);
 }catch(e){toast('Could not do that: '+String(e&&e.message||e))}
 finally{window._nitramEtimsBusy=false}
 nitramEtimsInvoicesPaint();
}
async function nitramEtimsHistory(id){
 const row=await nitramFiscalGet({id});if(!row)return;
 const ev=(await nitramLedger('fiscal_events',{id})).rows;
 nitramEtimsDialog('Invoice '+row.invc_no+' · '+row.local_ref,'<table class="table"><tbody>'+ev.map(e=>'<tr><td>'+nitramEtimsE(nitramNairobi(e.at))+'</td><td>'+nitramEtimsE(e.name)+'</td><td>'+nitramEtimsE(e.detail&&(e.detail.note||e.detail.code||e.detail.by||e.detail.receipt||e.detail.attempt)||'')+'</td></tr>').join('')+'</tbody></table>','Close');
}
async function nitramEtimsExport(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 let rows;try{rows=(await nitramLedger('fiscal_list',{limit:100000})).rows}catch(e){return toast('The invoice record could not be read')}
 const q=v=>'"'+String(v==null?'':v).replace(/"/g,'""')+'"',bySale=new Map((S.sales||[]).map(s=>[String(s.receipt),s]));
 const head=['Time (Nairobi)','Environment','Type','Receipt / reference','KRA invoice no','Original KRA invoice no','State','KRA receipt no','KRA total receipts','KRA time','Internal data','Receipt signature','Customer PIN','Total KES','Total taxable','Total tax','Taxable A','Tax A','Taxable B','Tax B','Taxable C','Tax C','Taxable D','Tax D','Taxable E','Tax E','Payment','M-Pesa CheckoutRequestID','Sale id','Detail','Owner note'];
 const lines=[head.map(q).join(',')].concat(rows.map(r=>{
  const d=r.data||{},x=d.request||{},y=d.response||{},sale=bySale.get(String(r.local_ref).split(/[~-]/)[0]),pd=sale&&sale.paymentDetails||{};
  return [nitramNairobi(r.created_at),r.env,r.doc_type==='credit_note'?'Credit note':'Sale',r.local_ref,r.invc_no,x.orgInvcNo||'',nitramEtimsLabel(r),y.curRcptNo||'',y.totRcptNo||'',nitramEtimsKraTime(y.sdcDateTime),y.intrlData||'',y.rcptSign||'',x.custTin||'',x.totAmt,x.totTaxblAmt,x.totTaxAmt,x.taxblAmtA,x.taxAmtA,x.taxblAmtB,x.taxAmtB,x.taxblAmtC,x.taxAmtC,x.taxblAmtD,x.taxAmtD,x.taxblAmtE,x.taxAmtE,d.payment||(sale&&sale.payment)||'',pd.checkoutRequestId||d.checkoutRequestId||'',d.saleId||'',(d.rejection&&d.rejection.message)||(d.attention&&d.attention.message)||(d.lastUnknown&&d.lastUnknown.note)||'',d.ownerResolved?d.ownerResolved.note:''].map(q).join(',');
 }));
 const blob=new Blob(['﻿'+lines.join('\r\n')],{type:'text/csv'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='nitram-kra-invoices.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
 logActivity('KRA invoice records exported',rows.length+' records');save();
}

// ---- the Owner-run Sandbox self-test: a real call to KRA's test system, step by step, with a report to send back ----
async function nitramEtimsSelfTest(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 if(window._nitramEtimsBusy)return toast('KRA is working. Try again in a moment.');
 if(!(await nitramEtimsSaveSettings(true)))return;
 if(!confirm('Run the KRA Sandbox self-test?\n\nThis sends one test invoice and one test credit note to KRA\'s TEST system, using your first classified product. It uses two invoice numbers.'))return;
 window._nitramEtimsBusy=true;
 const log=[];const say=(ok,text)=>{log.push((ok?'PASS  ':'FAIL  ')+text);nitramEtimsMsg(log.join('\n'),ok)};
 const stamp=nitramMpesaStamp();log.push('KRA Sandbox self-test · '+nitramNairobi(new Date().toISOString())+' · this is a REAL call to KRA\'s test system');
 try{
  const c=nitramEtimsConfig(),why=nitramEtimsProblems(c);
  if(why.length){say(false,'Settings: '+why[0]);return}
  say(true,'Settings are complete and the device key is saved');
  const sync=await nitramEtimsSyncCodes();say(sync.ok,'Code lists: '+sync.message);
  const p=(S.products||[]).find(x=>nitramEtimsTax[x.kraTax]&&Number(x.price)>0&&c.unitMap[nitramEtimsUnitKey(x)]);
  if(!p){say(false,'No product has a tax class, a price and a unit code yet');return}
  const items=[{id:p.id,name:p.name,qty:1,price:p.price}],map=await nitramEtimsItemMap();
  const reg=await nitramEtimsRegister(c,items,map);say(reg.ok,'Item registration of "'+p.name+'": '+(reg.ok?'accepted by KRA':reg.message));if(!reg.ok)return;
  const b=nitramEtimsLines(c,items,map),ref='T'+stamp;
  const request=nitramEtimsRequest(c,{ref,lines:b.lines,sums:b.sums,stamp,pmtTyCd:'01',cashier:S.currentUser&&S.currentUser.name});
  const prep=await nitramEtimsPrepare(c,'sale',ref,request,{lineRefs:b.refs,selfTest:true,orphan:'selftest'});
  let row=await nitramEtimsSettle(c,prep.row);
  const d=row.data||{};
  say(row.status==='accepted','Test invoice '+row.invc_no+': '+nitramEtimsLabel(row)+(d.rejection?' · KRA code '+d.rejection.code+': '+d.rejection.message:'')+(d.attention?' · '+d.attention.message:'')+(d.lastUnknown?' · '+d.lastUnknown.note:'')+(d.response?' · KRA receipt '+d.response.curRcptNo+'/'+d.response.totRcptNo+', signature '+d.response.rcptSign+', internal data '+d.response.intrlData:''));
  if(row.status!=='accepted')return;
  const made=nitramEtimsCreditLines(c,request,b.refs,[{item:{id:p.id,name:p.name},qty:1}]);
  const cnReq=nitramEtimsRequest(Object.assign({},c,{rates:made.rates}),{ref:ref+'-CN',lines:made.lines,sums:made.sums,stamp:nitramMpesaStamp(),credit:true,orgInvcNo:row.invc_no,reasonCd:'06',pmtTyCd:'01',cashier:S.currentUser&&S.currentUser.name});
  const cp=await nitramEtimsPrepare(c,'credit_note',ref+'-CN',cnReq,{lineRefs:[{id:p.id,itemSeq:1}],selfTest:true,orphan:'selftest',originalInvcNo:row.invc_no});
  const cn=await nitramEtimsSettle(c,cp.row),e=cn.data||{};
  say(cn.status==='accepted','Test credit note '+cn.invc_no+' for invoice '+row.invc_no+': '+nitramEtimsLabel(cn)+(e.rejection?' · KRA code '+e.rejection.code+': '+e.rejection.message:'')+(e.attention?' · '+e.attention.message:''));
 }catch(e){say(false,'Stopped: '+String(e&&e.message||e))}
 finally{window._nitramEtimsBusy=false;nitramEtimsInvoicesPaint();log.push('','Copy this report and send it to the person helping you. It contains no keys.')}
 const box=document.getElementById('etimsMsg');if(box){box.textContent=log.join('\n')}
}

// ---- the three entry points that were renamed by apply-etims.mjs ----
// With eTIMS off, and for sales that never had a KRA invoice, they do exactly what they did before.
function completeSale(){return nitramEtimsOn()?nitramEtimsCompleteSale():nitramCompleteSaleLocal()}
function processReturn(id){
 const s=S.sales.find(x=>String(x.id)===String(id));
 return nitramEtimsFiscalised(s)?nitramEtimsReturn(id):nitramReturnLocal(id);
}
function processReturnItem(id,productId){
 const s=S.sales.find(x=>String(x.id)===String(id));
 return nitramEtimsFiscalised(s)?nitramEtimsReturn(id,productId):nitramReturnItemLocal(id,productId);
}
// The sale details also show the KRA invoice and its credit notes.
{const base=saleDetails;saleDetails=function(s){base(s);try{nitramEtimsDecorate(s)}catch(e){console.error(e)}}}
nitramEtimsBoot();
