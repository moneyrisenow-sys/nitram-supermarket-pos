// ---- KRA eTIMS (OSCU), core: the KRA rules, the invoice records and the recovery. No screens in this file. ----
// Built from KRA's published OSCU specification v2.0 (April 2023). It has NOT been checked against the KRA
// taxpayer portal documents and NOT against KRA's Sandbox yet, and nothing here is KRA-certified.
// This build can reach the KRA Sandbox only (the network gate refuses every other KRA address).
//
// The rules this file keeps:
//  * A sale is only recorded as fiscalised when KRA answered "000" AND sent the receipt signature data.
//  * Every invoice is saved in the ledger (outside business backups) before anything is sent to KRA, with the
//    request frozen. A request that timed out is sent again with the SAME invoice number, never a new one.
//  * KRA's answer is never guessed: no answer is "outcome unknown", never "accepted".
//  * KRA does not allow offline invoicing with OSCU, so no sale completes without KRA's answer.
const nitramEtimsHosts={sandbox:'https://etims-api-sbx.kra.go.ke/etims-api'};
const nitramEtimsTax={A:'A · Exempt',B:'B · VAT standard',C:'C · Zero-rated',D:'D · Not VAT',E:'E · VAT reduced'};
const nitramEtimsPay={Cash:'01','M-Pesa':'06',Card:'05',Other:'07'};
window._nitramEtimsInflight=window._nitramEtimsInflight||new Set();
window._nitramEtimsBusy=window._nitramEtimsBusy||false;
window._nitramEtimsCodes=window._nitramEtimsCodes||null;

function nitramEtimsOn(){return !!(S.etims&&S.etims.enabled)}
function nitramEtimsTiming(){return Object.assign({sweep:30000,boot:1500,stale:60000,backoff:30000,wait:40000,poll:700,maxTries:6},window.__nitramEtimsTiming||{})}
function nitramEtimsClean(v,n){return String(v==null?'':v).trim().slice(0,n)}
function nitramEtimsConfig(){
 const e=S.etims||{},rates={A:0,B:16,C:0,D:0,E:8};
 for(const k of Object.keys(rates)){const raw=e.rates&&e.rates[k];if(raw!==undefined&&raw!==''&&Number.isFinite(Number(raw)))rates[k]=Number(raw)}
 return {enabled:!!e.enabled,env:'sandbox',tin:nitramEtimsClean(e.tin,11).toUpperCase(),bhfId:nitramEtimsClean(e.bhfId||'00',2),dvcSrlNo:nitramEtimsClean(e.dvcSrlNo,100),
  bizName:nitramEtimsClean(e.bizName,60),address:nitramEtimsClean(e.address,200),tel:nitramEtimsClean(e.tel,20),topMsg:nitramEtimsClean(e.topMsg,20),btmMsg:nitramEtimsClean(e.btmMsg,20),
  startNo:Math.max(1,Math.floor(Number(e.startNo)||1)),defaultClass:nitramEtimsClean(e.defaultClass,10),pkgUnit:nitramEtimsClean(e.pkgUnit,5).toUpperCase(),
  unitMap:e.unitMap&&typeof e.unitMap==='object'?e.unitMap:{},rates,autoRegister:e.autoRegister!==false,device:e.device||null};
}
function nitramEtimsKeySaved(){const k=window._nitramKeys;return !!(k&&k.loaded&&k.names.includes('kra.cmcKey'))}
// What is wrong with the shop's KRA settings. Empty means the settings are complete.
function nitramEtimsProblems(c){
 const p=[];
 if(!/^[A-Z0-9]{11}$/.test(c.tin))p.push('The KRA PIN must be 11 letters and digits (for example P051234567Z).');
 if(!/^\d{2}$/.test(c.bhfId))p.push('The branch ID must be two digits. The head office is 00.');
 if(!/^[A-Za-z0-9._-]{1,100}$/.test(c.dvcSrlNo))p.push('Enter the device serial number KRA gave you when the OSCU was approved.');
 if(!c.bizName)p.push('Enter the registered business name to print on receipts.');
 if(!/^\d{10}$/.test(c.defaultClass))p.push('Enter the KRA item classification code (10 digits) for your general goods.');
 if(!/^[A-Z0-9]{1,5}$/.test(c.pkgUnit))p.push('Enter the KRA packaging unit code (for example NT).');
 for(const k of Object.keys(c.rates))if(!(c.rates[k]>=0&&c.rates[k]<=100))p.push('The tax rate for class '+k+' must be between 0 and 100.');
 if(!nitramEtimsKeySaved())p.push('This computer has not been set up with KRA yet. Press "Set up the device with KRA".');
 return p;
}
function nitramEtimsBase(c){return window.__nitramEtimsBase||nitramEtimsHosts[c.env]}

// ---- amounts, always in whole cents so nothing drifts ----
function nitramEtimsCents(v){const n=Number(v);return Math.round(n*100+(n<0?-1:1)*1e-7)}
function nitramEtimsMoney(cents){return Math.round(cents)/100}
// Prices are tax-inclusive: the tax is the share of the price that is tax.
function nitramEtimsTaxOf(totalCents,rate){const bp=Math.round(Number(rate)*100);if(!bp)return 0;return Math.round(totalCents*bp/(10000+bp))}
function nitramEtimsUnitKey(p){return nitramEtimsClean(p&&(p.unit||p.uom)||'pcs',30).toLowerCase()}
function nitramEtimsClassOf(c,p){return /^\d{10}$/.test(String(p&&p.kraClass||''))?String(p.kraClass):c.defaultClass}

// Builds the item lines and the totals. `items`: [{id,name,qty,price}]. `map`: item records from the ledger.
// Pure: returns what is wrong instead of showing anything.
function nitramEtimsLines(c,items,map,lookup){
 const problems=[],lines=[],refs=[],sums={};
 for(const k of Object.keys(c.rates))sums[k]={taxbl:0,tax:0};
 const find=lookup||prod;
 items.forEach((it,i)=>{
  const p=find(it.id),name=nitramEtimsClean(it.name||(p&&p.name)||it.id,200),qty=Number(it.qty),priceC=nitramEtimsCents(it.price!==undefined?it.price:(p&&p.price));
  if(!p){problems.push(name+': the product is no longer in the catalogue.');return}
  if(!Number.isInteger(qty)||qty<1){problems.push(name+': the quantity is not a whole number.');return}
  if(!(priceC>0)){problems.push(name+': the price must be more than 0 to be invoiced.');return}
  const tax=String(p.kraTax||'');
  if(!nitramEtimsTax[tax]){problems.push(name+': no KRA tax class is set. The Owner sets it in Settings, KRA eTIMS.');return}
  const unitKey=nitramEtimsUnitKey(p),qtyUnit=String(c.unitMap[unitKey]||'').toUpperCase();
  if(!/^[A-Z0-9]{1,5}$/.test(qtyUnit)){problems.push(name+': the unit "'+unitKey+'" has no KRA unit code. The Owner sets it in Settings, KRA eTIMS.');return}
  const rec=map&&map.byId&&map.byId[String(p.id)];
  const totC=priceC*qty,taxC=nitramEtimsTaxOf(totC,c.rates[tax]),taxblC=totC-taxC;
  sums[tax].taxbl+=taxblC;sums[tax].tax+=taxC;
  lines.push({itemSeq:lines.length+1,itemClsCd:nitramEtimsClassOf(c,p),itemCd:rec&&rec.cd||'',itemNm:name,bcd:String(p.barcode||'').length>0&&String(p.barcode).length<=20?String(p.barcode):undefined,pkgUnitCd:c.pkgUnit,pkg:qty,qtyUnitCd:qtyUnit,qty,prc:nitramEtimsMoney(priceC),splyAmt:nitramEtimsMoney(totC),dcRt:0,dcAmt:0,taxTyCd:tax,taxblAmt:nitramEtimsMoney(taxblC),totTaxAmt:nitramEtimsMoney(taxC),totAmt:nitramEtimsMoney(totC)});
  refs.push({id:String(p.id),itemSeq:lines.length});
 });
 return {problems,lines,refs,sums};
}
function nitramEtimsTotals(c,lines,sums){
 const out={};let taxbl=0,tax=0,tot=0;
 for(const k of Object.keys(c.rates)){out['taxblAmt'+k]=nitramEtimsMoney(sums[k].taxbl);out['taxRt'+k]=c.rates[k];out['taxAmt'+k]=nitramEtimsMoney(sums[k].tax);taxbl+=sums[k].taxbl;tax+=sums[k].tax}
 lines.forEach(l=>{tot+=nitramEtimsCents(l.totAmt)});
 return Object.assign(out,{totItemCnt:lines.length,totTaxblAmt:nitramEtimsMoney(taxbl),totTaxAmt:nitramEtimsMoney(tax),totAmt:nitramEtimsMoney(tot)});
}
// The request that is saved and frozen. invcNo (given by the ledger) and cmcKey (added by the desktop app) are added when it is sent.
function nitramEtimsRequest(c,x){
 const lines=x.lines,t=nitramEtimsTotals(c,lines,x.sums),by=nitramEtimsClean(x.cashier||'Cashier',60);
 const rcpt={rcptPbctDt:x.stamp,prchrAcptcYn:'N'};
 if(x.custTin)rcpt.custTin=x.custTin;
 if(c.bizName)rcpt.trdeNm=c.bizName.slice(0,20);if(c.address)rcpt.adrs=c.address;if(c.topMsg)rcpt.topMsg=c.topMsg;if(c.btmMsg)rcpt.btmMsg=c.btmMsg;
 const req=Object.assign({tin:c.tin,bhfId:c.bhfId,trdInvcNo:x.ref,orgInvcNo:x.orgInvcNo||0},x.custTin?{custTin:x.custTin}:{},x.custNm?{custNm:nitramEtimsClean(x.custNm,60)}:{},
  {rcptTyCd:x.credit?'R':'S',pmtTyCd:x.pmtTyCd||'01',salesSttsCd:'02',cfmDt:x.stamp,salesDt:x.stamp.slice(0,8)},
  x.credit?{rfdDt:x.stamp,rfdRsnCd:x.reasonCd||'06'}:{},t,
  {prchrAcptcYn:'N',regrId:'POS',regrNm:by,modrId:'POS',modrNm:by,receipt:rcpt,itemList:lines});
 return JSON.parse(JSON.stringify(req)); // drops the empty optional fields
}
function nitramEtimsFingerprint(req){return JSON.stringify([req.rcptTyCd,req.orgInvcNo,req.pmtTyCd,req.custTin||'',(req.itemList||[]).map(l=>[l.itemCd,l.qty,l.prc,l.taxTyCd])])}

// ---- the ledger, for KRA ----
async function nitramFiscalGet(args){return (await nitramLedger('fiscal_get',args)).row||null}
async function nitramFiscalUpdate(id,from,to,patch,event){return nitramLedger('fiscal_update',{id,from,to,patch:patch||{},event:event||{name:to,detail:{}}})}
async function nitramFiscalFamily(base,type,env){return (await nitramLedger('fiscal_family',{base,doc_type:type,env})).rows}

// ---- talking to KRA ----
// Answers: {answered:false,sent:false}  the request never left this computer (safe to try again)
//          {answered:false,sent:true}   it may have reached KRA but no usable answer came back
//          {answered:true,code,msg,data,at}  KRA answered
async function nitramEtimsCall(c,path,payload,opts){
 const o=opts||{},body=Object.assign({tin:c.tin,bhfId:c.bhfId},o.noKey?{}:{cmcKey:'{{kra.cmcKey}}'},payload);
 let r;
 try{r=await nitramGate('kra','POST',nitramEtimsBase(c)+path,{'Content-Type':'application/json',Accept:'application/json'},JSON.stringify(body),o.capture)}
 catch(e){
  const k=String(e&&e.kind||'');
  if(k==='refused'||k==='setup'||k==='not_sent')return {answered:false,sent:false,kind:k,message:String(e.message||e)};
  return {answered:false,sent:true,kind:k||'unknown',message:String(e&&e.message||e)};
 }
 const j=nitramMpesaParse(r.text);
 if(!j||typeof j!=='object'||typeof j.resultCd!=='string')return {answered:false,sent:true,kind:'unreadable',message:'KRA answered (HTTP '+r.status+') but not in the expected form.'};
 return {answered:true,code:j.resultCd,msg:String(j.resultMsg||'').slice(0,300),data:j.data===undefined?null:j.data,at:String(j.resultDt||''),status:r.status};
}
const nitramEtimsRejects=new Set(['891','892','893','894','895','896','899','900','901','902','903','910','911','912','921','922','990','991','992','993','995']);
// Decides what a reply to an invoice means. Only "000" with a complete receipt is accepted.
function nitramEtimsJudge(res){
 if(!res.answered)return res.sent?{state:'unknown',note:res.message}:{state:'not_sent',note:res.message};
 const code=res.code,msg=res.msg;
 if(code==='000'){
  const d=res.data&&typeof res.data==='object'?res.data:{};
  const num=v=>v!==null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>0;
  const ok=num(d.curRcptNo)&&num(d.totRcptNo)&&typeof d.intrlData==='string'&&d.intrlData.length>0&&typeof d.rcptSign==='string'&&d.rcptSign.length>0&&/^\d{14}$/.test(String(d.sdcDateTime||''));
  if(!ok)return {state:'attention',code,note:'KRA said "succeeded" but did not send the complete receipt signature data, so NITRAM does not count this invoice as accepted. Check it in the KRA portal.'};
  return {state:'accepted',code,receipt:{curRcptNo:Number(d.curRcptNo),totRcptNo:Number(d.totRcptNo),intrlData:d.intrlData,rcptSign:d.rcptSign,sdcDateTime:String(d.sdcDateTime)},resultDt:res.at};
 }
 if(code==='994')return {state:'attention',code,note:'KRA says it already holds data with this invoice number (994, overlapping data), but its signature never reached NITRAM, so NITRAM cannot print or count this invoice. Ask KRA, or look the invoice up in the KRA portal.'};
 if(code==='999')return {state:'unknown',code,note:'KRA reported an unknown server error (999). It is not known whether the invoice was taken.'};
 if(nitramEtimsRejects.has(code))return {state:'rejected',code,note:msg||'No reason was given.'};
 return {state:'attention',code,note:'KRA answered with a code NITRAM does not know ('+code+'): '+(msg||'no message')};
}
function nitramEtimsSayJudge(j,code){const why=String(j.note||'').slice(0,240);return j.state==='rejected'?'KRA refused the invoice ('+(j.code||code)+'): '+why:why}

// Sends one stored invoice. Safe to call twice: only one caller can claim it. Returns {row,judge,busy}.
async function nitramEtimsSend(c,id){
 const row=await nitramFiscalGet({id});
 if(!row)throw new Error('The invoice record was not found.');
 if(!['awaiting','unknown'].includes(row.status))return {row,busy:row.status==='submitted'};
 const attempts=(Number(row.data.attempts)||0)+1,wasSent=!!row.data.everSent;
 const claim=await nitramFiscalUpdate(id,['awaiting','unknown'],'submitted',{attempts,lastAttemptAt:new Date().toISOString()},{name:'submitted',detail:{attempt:attempts}});
 if(!claim.changed)return {row:claim.row||row,busy:true};
 window._nitramEtimsInflight.add(id);
 try{
  const body=Object.assign({invcNo:row.invc_no},row.data.request);
  const res=await nitramEtimsCall(c,'/saveTrnsSalesOsdc',body);
  const j=nitramEtimsJudge(res),when=new Date().toISOString();
  let to,patch={},ev={name:'',detail:{code:j.code||'',note:String(j.note||'').slice(0,300)}};
  if(j.state==='accepted'){to='accepted';patch={response:Object.assign({resultDt:j.resultDt,resultCd:'000'},j.receipt),acceptedAt:when,everSent:true};ev.name='accepted'}
  else if(j.state==='rejected'){to='rejected';patch={rejection:{code:j.code,message:j.note,at:when},everSent:true};ev.name='rejected'}
  else if(j.state==='attention'){to='attention';patch={attention:{code:j.code||'',message:j.note,at:when},everSent:true};ev.name='needs_attention'}
  else if(j.state==='unknown'){to='unknown';patch={lastUnknown:{note:j.note,at:when},everSent:true};ev.name='outcome_unknown'}
  else{to=wasSent?'unknown':'awaiting';patch={lastError:{note:j.note,at:when}};ev.name='not_sent'}
  // Too many tries without an answer: stop trying on its own and ask the Owner.
  if(to==='unknown'&&attempts>=nitramEtimsTiming().maxTries){to='attention';patch.attention={code:'',message:'KRA did not give a usable answer after '+attempts+' tries. Ask the Owner to check this invoice in the KRA portal.',at:when};ev.name='needs_attention'}
  const done=await nitramFiscalUpdate(id,['submitted'],to,patch,ev);
  return {row:done.row,judge:{state:j.state==='not_sent'?'not_sent':to,code:j.code||'',note:j.note||''}};
 }finally{window._nitramEtimsInflight.delete(id)}
}
// Waits for another caller (the recovery sweep) that is sending the same invoice.
async function nitramEtimsAwait(id){
 const t=nitramEtimsTiming();
 for(let waited=0;waited<t.wait;waited+=t.poll){
  const row=await nitramFiscalGet({id});
  if(!row||row.status!=='submitted')return row;
  await new Promise(r=>setTimeout(r,t.poll));
 }
 return nitramFiscalGet({id});
}

// ---- items: KRA item codes and registration ----
async function nitramEtimsItemMap(){
 const rows=(await nitramLedger('kv_list',{prefix:'item:'})).rows,byId={};let seq=0;
 for(const r of rows){byId[r.key.slice(5)]=r.value;seq=Math.max(seq,Number(r.value&&r.value.seq)||0)}
 return {byId,seq};
}
// Item codes follow KRA's pattern (country, product type, packaging unit, quantity unit, 7-digit number). Once given, a code never changes.
async function nitramEtimsAllocate(c,p,qtyUnit,map){
 let rec=map.byId[String(p.id)];
 if(rec&&rec.cd)return rec;
 map.seq+=1;
 rec={cd:'KE2'+c.pkgUnit+qtyUnit+String(map.seq).padStart(7,'0'),seq:map.seq};
 if(rec.cd.length>20)throw new Error('The KRA item code would be too long. Check the packaging and unit codes.');
 await nitramLedger('kv_set',{key:'item:'+p.id,value:rec});
 map.byId[String(p.id)]=rec;
 return rec;
}
function nitramEtimsItemHash(c,p,qtyUnit){return JSON.stringify([nitramEtimsClean(p.name,200),p.kraTax,c.pkgUnit,qtyUnit,nitramEtimsClassOf(c,p),nitramEtimsCents(p.price)])}
// Makes sure every product on the sale has a code, and is registered with KRA with its present details. Returns {ok,message}.
async function nitramEtimsRegister(c,items,map){
 const who=nitramEtimsClean(S.currentUser&&S.currentUser.name||'Cashier',60);
 for(const it of items){
  const p=prod(it.id),unit=String(c.unitMap[nitramEtimsUnitKey(p)]||'').toUpperCase(),rec=await nitramEtimsAllocate(c,p,unit,map),hash=nitramEtimsItemHash(c,p,unit);
  if(rec.regHash===hash)continue;
  if(!c.autoRegister)return {ok:false,message:'"'+p.name+'" is not registered with KRA yet. The Owner registers products in Settings, KRA eTIMS.'};
  const payload={itemClsCd:nitramEtimsClassOf(c,p),itemCd:rec.cd,itemTyCd:'2',itemNm:nitramEtimsClean(p.name,200),orgnNatCd:'KE',pkgUnitCd:c.pkgUnit,qtyUnitCd:unit,taxTyCd:p.kraTax,dftPrc:nitramEtimsMoney(nitramEtimsCents(p.price)),isrcAplcbYn:'N',useYn:'Y',regrId:'POS',regrNm:who,modrId:'POS',modrNm:who};
  const bcd=String(p.barcode||'');if(bcd&&bcd.length<=20)payload.bcd=bcd;
  const res=await nitramEtimsCall(c,'/saveItem',payload);
  if(!res.answered)return {ok:false,message:res.sent?'KRA did not answer while registering "'+p.name+'". Nothing was sold. Try again.':String(res.message)};
  // 994 = KRA already has this item code.
  if(res.code!=='000'&&res.code!=='994')return {ok:false,message:'KRA did not accept the product "'+p.name+'" ('+res.code+'): '+res.msg};
  const next=Object.assign({},rec,{regHash:hash,regAt:new Date().toISOString(),regCode:res.code});
  await nitramLedger('kv_set',{key:'item:'+p.id,value:next});map.byId[String(p.id)]=next;
 }
 return {ok:true};
}

// ---- the invoice record: create it, or carry on with the earlier attempt for the same receipt ----
// `base` is the receipt reference (sales) or receipt-CN (credit notes). Returns {row,reused} or {blocked:'text'}.
async function nitramEtimsPrepare(c,type,base,request,extra){
 const fam=await nitramFiscalFamily(base,type,c.env),last=fam[fam.length-1],fp=nitramEtimsFingerprint(request);
 const open=last&&['awaiting','submitted','unknown','attention'].includes(last.status);
 const linkedLess=last&&last.status==='accepted'&&!(last.data&&last.data.saleId)&&!(last.data&&last.data.orphan);
 if(last&&(open||linkedLess)){
  if(last.data.fingerprint===fp)return {row:last,reused:true};
  return {blocked:open?'An earlier KRA invoice attempt for this receipt number ('+last.local_ref+') has not been settled and the items are different now. Put the sale back exactly as it was, or ask the Owner (Settings, KRA eTIMS, Invoices).':'KRA already issued invoice '+last.invc_no+' for this receipt number, with different items. Put the sale back exactly as it was, or ask the Owner to cancel it with a credit note.'};
 }
 const ref=type==='sale'?(fam.length?base+'~'+(fam.length+1):base):base+'~'+(fam.length+1);
 request=Object.assign({},request,{trdInvcNo:ref});
 const out=await nitramLedger('fiscal_create',{id:'fd-'+nitramUid(),local_ref:ref,doc_type:type,env:c.env,bhf:c.bhfId,start:c.startNo,data:Object.assign({request,fingerprint:fp,createdBy:nitramEtimsClean(S.currentUser&&S.currentUser.name||'',60)},extra||{})});
 return {row:out.row,reused:!out.changed};
}
// What the sale (or credit note) keeps of KRA's answer, so a receipt can be reprinted even if the ledger is gone.
function nitramEtimsRecordOf(row,c){
 const q=row.data.request||{},r=row.data.response||{},dev=(c||nitramEtimsConfig()).device||{},tax={};
 for(const k of ['A','B','C','D','E'])if(Number(q['taxblAmt'+k])||Number(q['taxAmt'+k]))tax[k]={rate:q['taxRt'+k],taxable:q['taxblAmt'+k],tax:q['taxAmt'+k]};
 return {status:'accepted',docId:row.id,invcNo:row.invc_no,localRef:row.local_ref,env:row.env,type:row.doc_type,orgInvcNo:q.orgInvcNo||0,
  curRcptNo:r.curRcptNo,totRcptNo:r.totRcptNo,intrlData:r.intrlData,rcptSign:r.rcptSign,sdcDateTime:r.sdcDateTime,resultDt:r.resultDt||'',
  sdcId:dev.sdcId||'',mrcNo:dev.mrcNo||'',tin:q.tin||'',bhfId:q.bhfId||'',custTin:q.custTin||'',custNm:q.custNm||'',
  totAmt:q.totAmt,totTaxblAmt:q.totTaxblAmt,totTaxAmt:q.totTaxAmt,tax,acceptedAt:row.data.acceptedAt||''};
}
// The sale takes this record when it is saved (see the patch to the sale record in apply-etims.mjs).
function nitramEtimsSaleRecord(){
 const a=window._nitramEtimsAttach;window._nitramEtimsAttach=null;
 if(a){S.cartCustomer=null;return a}
 return 'DEMO ONLY — NOT CONNECTED';
}
// Joins an accepted invoice to the sale that used it, once that sale is saved.
async function nitramEtimsLink(id,sale){
 for(let i=0;i<30&&(typeof _nitramSaveBusy!=='undefined'&&_nitramSaveBusy||typeof _nitramPendingSave!=='undefined'&&_nitramPendingSave);i++)await new Promise(r=>setTimeout(r,100));
 try{await nitramFiscalUpdate(id,['accepted'],'accepted',{saleId:sale.id,receipt:sale.receipt,linkedAt:new Date().toISOString(),paymentAttemptId:sale.paymentDetails&&sale.paymentDetails.attemptId||'',checkoutRequestId:sale.paymentDetails&&sale.paymentDetails.checkoutRequestId||''},{name:'linked_to_sale',detail:{receipt:sale.receipt}});return true}
 catch(e){return false}
}

// ---- setting the device up and fetching KRA's codes ----
async function nitramEtimsInit(){
 const c=nitramEtimsConfig(),why=nitramEtimsProblems(c).filter(x=>!/not been set up with KRA/.test(x));
 if(why.length)return {ok:false,message:why[0]};
 const res=await nitramEtimsCall(c,'/selectInitOsdcInfo',{dvcSrlNo:c.dvcSrlNo},{noKey:true,capture:'kra.cmcKey'});
 if(!res.answered)return {ok:false,message:res.sent?'KRA did not give a usable answer. Try again in a minute.':res.message};
 if(res.code==='902')return {ok:false,message:'KRA says this device is already installed (902). A device is set up only once, and its key is shown only the first time. If the key was lost with an earlier installation of NITRAM, ask KRA to reset the device.'};
 if(res.code==='901')return {ok:false,message:'KRA does not recognise this device (901). Check the KRA PIN, the branch ID and the device serial number.'};
 if(res.code!=='000')return {ok:false,message:'KRA did not accept the set-up ('+res.code+'): '+res.msg};
 await nitramMpesaLoadKeys();
 if(!nitramEtimsKeySaved())return {ok:false,message:'KRA answered but no communication key came with the answer, so the device is not set up. Ask KRA about this.'};
 const info=(res.data&&(res.data.info||res.data))||{};
 if(info.tin&&String(info.tin).toUpperCase()!==c.tin)return {ok:false,message:'KRA answered for a different PIN than the one entered here.'};
 S.etims=Object.assign({},S.etims,{device:{taxprNm:nitramEtimsClean(info.taxprNm,60),bhfNm:nitramEtimsClean(info.bhfNm,60),sdcId:nitramEtimsClean(info.sdcId||info.sdicId,40),mrcNo:nitramEtimsClean(info.mrcNo,40),dvcId:nitramEtimsClean(info.dvcId,40),at:new Date().toISOString()}});
 logActivity('KRA device set up','Branch '+c.bhfId+' · '+(S.etims.device.bhfNm||''));save();
 return {ok:true,message:'KRA accepted the device'+(S.etims.device.taxprNm?' for '+S.etims.device.taxprNm:'')+'. The communication key is kept in Windows protected storage.'};
}
async function nitramEtimsLoadCodes(){
 try{const v=(await nitramLedger('kv_get',{key:'codes'})).value;window._nitramEtimsCodes=v&&v.cls?v:{cls:{}}}catch(e){window._nitramEtimsCodes={cls:{}}}
 return window._nitramEtimsCodes;
}
// KRA's own lists (tax types, units, packaging ...). Only newer entries are asked for; the date moves forward only after a good answer.
async function nitramEtimsSyncCodes(){
 const c=nitramEtimsConfig();if(!nitramEtimsKeySaved())return {ok:false,message:'Set up the device with KRA first.'};
 let last='20180101000000';try{const v=(await nitramLedger('kv_get',{key:'sync:codes'})).value;if(v&&/^\d{14}$/.test(String(v.lastReqDt)))last=v.lastReqDt}catch(e){}
 const res=await nitramEtimsCall(c,'/selectCodeList',{lastReqDt:last});
 if(!res.answered)return {ok:false,message:res.sent?'KRA did not give a usable answer.':res.message};
 if(res.code==='001')return {ok:true,message:'KRA has no newer code lists than the ones already saved.'};
 if(res.code!=='000')return {ok:false,message:'KRA did not send the code lists ('+res.code+'): '+res.msg};
 const have=await nitramEtimsLoadCodes(),cls=Object.assign({},have.cls),list=res.data&&Array.isArray(res.data.clsList)?res.data.clsList:[];
 if(!list.length)return {ok:false,message:'KRA answered without any code lists.'};
 for(const k of list){
  if(!k||!k.cdCls)continue;
  cls[k.cdCls]={name:nitramEtimsClean(k.cdClsNm,60),items:(Array.isArray(k.dtlList)?k.dtlList:[]).filter(d=>d&&d.cd&&d.useYn!=='N').map(d=>({cd:nitramEtimsClean(d.cd,5),nm:nitramEtimsClean(d.cdNm,60),u1:nitramEtimsClean(d.userDfnCd1,20)}))};
 }
 await nitramLedger('kv_set',{key:'codes',value:{cls}});
 await nitramLedger('kv_set',{key:'sync:codes',value:{lastReqDt:/^\d{14}$/.test(res.at)?res.at:nitramMpesaStamp()}});
 window._nitramEtimsCodes={cls};
 S.etims=Object.assign({},S.etims,{codesAt:new Date().toISOString()});save();
 return {ok:true,message:'Saved '+list.length+' KRA code list(s).'};
}
// Entries of one of KRA's lists, found by the list's name, not by its number.
function nitramEtimsCodeOptions(kind){
 const cls=(window._nitramEtimsCodes&&window._nitramEtimsCodes.cls)||{},re={qty:/quantity/i,pkg:/packag/i,tax:/tax/i}[kind];
 for(const k of Object.keys(cls))if(re.test(cls[k].name))return cls[k].items;
 return [];
}

// ---- recovery: after a restart, a lost connection, or KRA being away ----
window._nitramEtimsNext=window._nitramEtimsNext||{};
async function nitramEtimsSweep(){
 if(window._nitramEtimsSweeping||window._nitramEtimsBusy||!nitramEtimsOn())return;
 const c=nitramEtimsConfig();if(nitramEtimsProblems(c).length)return;
 window._nitramEtimsSweeping=true;const t=nitramEtimsTiming();
 try{
  // Only invoices that may already be at KRA are sent again on their own. One that was never sent waits for the cashier or the Owner,
  // so an abandoned sale can never turn into an invoice nobody asked for.
  const rows=(await nitramLedger('fiscal_list',{statuses:['submitted','unknown'],env:c.env,limit:100})).rows;
  for(const r of rows.reverse()){
   if(window._nitramEtimsBusy||window._nitramEtimsInflight.has(r.id))continue;
   let row=r;
   if(row.status==='submitted'){
    if(Date.now()-Date.parse(row.updated_at)<t.stale)continue;
    // Sent, but this program no longer knows how it ended (it was closed, or the connection dropped).
    const u=await nitramFiscalUpdate(row.id,['submitted'],'unknown',{lastUnknown:{note:'NITRAM was closed or lost the connection while waiting for KRA.',at:new Date().toISOString()},everSent:true},{name:'outcome_unknown',detail:{why:'restart_or_lost'}});
    if(!u.changed)continue;row=u.row;
   }
   const n=Number(row.data.attempts)||0;
   if((window._nitramEtimsNext[row.id]||0)>Date.now())continue;
   window._nitramEtimsNext[row.id]=Date.now()+t.backoff*Math.min(10,Math.max(1,n));
   try{await nitramEtimsSend(c,row.id)}catch(e){}
  }
 }catch(e){/* the ledger is not available: nothing can be recovered right now, and nothing is changed */}
 finally{window._nitramEtimsSweeping=false}
}
function nitramEtimsBoot(){
 const t=nitramEtimsTiming();
 window._nitramEtimsBootPromise=new Promise(resolve=>setTimeout(async()=>{
  try{if(nitramEtimsOn()||(S.etims&&S.etims.device)){await nitramMpesaLoadKeys();await nitramEtimsLoadCodes();await nitramEtimsSweep()}}catch(e){}
  resolve(true);
 },t.boot));
 if(!window._nitramEtimsTimer)window._nitramEtimsTimer=setInterval(()=>{nitramEtimsSweep()},t.sweep);
}
