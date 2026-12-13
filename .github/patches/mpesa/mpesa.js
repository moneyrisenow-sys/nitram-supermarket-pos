// ---- M-Pesa prompt (Safaricom Daraja "M-Pesa Express" STK push) ----
// The cashier sends a payment prompt to the customer's phone. The sale only completes after
// Safaricom itself reports the payment as successful. Nothing here marks a payment as paid on
// the cashier's say-so.
//
// How this stays safe (the rules live in the desktop app, not here):
//  * Safaricom is reached only through the desktop app's network gate ("gate_http"). The keys are
//    kept by the desktop app in Windows protected storage. This code writes markers such as
//    {{mpesa.basic}} and never holds the Consumer key, Consumer secret or Passkey.
//  * Every prompt is written to the payment ledger (SQLite, outside backups) BEFORE it is sent, and
//    each step after that is recorded, so a restart or power cut loses nothing.
//  * Only the ledger decides what state a payment is in. Safaricom's callback is a hint that makes
//    the till ask Safaricom straight away; Safaricom's own answer to a status query decides.
//  * A prompt whose outcome is not known is never sent a second time.
const nitramMpesaHosts={live:'https://api.safaricom.co.ke',sandbox:'https://sandbox.safaricom.co.ke'};
const nitramMpesaKeyNames={key:'mpesa.consumerKey',secret:'mpesa.consumerSecret',passkey:'mpesa.passkey'};
window._nitramKeys=window._nitramKeys||{loaded:false,names:[],relayHost:''};
window._nitramMpesaInflight=window._nitramMpesaInflight||new Set();
function nitramMpesaConfig(){
 const m=S.mpesa||{},clean=x=>String(x==null?'':x).trim();
 const till=clean(m.till).replace(/\s/g,'');
 return {enabled:!!m.enabled,env:m.env==='sandbox'?'sandbox':'live',type:m.type==='paybill'?'paybill':'till',till,shortCode:clean(m.shortCode).replace(/\s/g,'')||till,requireVerified:!!m.requireVerified};
}
// Which keys are saved on this computer. Before the desktop app has answered, the flag kept with the settings is used.
function nitramMpesaKeysSaved(){
 const k=window._nitramKeys;
 if(k.loaded)return ['key','secret','passkey'].every(f=>k.names.includes(nitramMpesaKeyNames[f]));
 return !!(S.mpesa&&S.mpesa.keysSaved);
}
function nitramMpesaRelaySaved(){const k=window._nitramKeys;return !!(k.relayHost&&k.names.includes('relay.pathToken')&&k.names.includes('relay.token'))}
// Everything needed to send a prompt is filled in (whether or not the Owner has switched prompts on for checkout).
function nitramMpesaConfigured(){const c=nitramMpesaConfig();return /^\d{4,10}$/.test(c.till)&&/^\d{4,10}$/.test(c.shortCode)&&nitramMpesaKeysSaved()&&nitramMpesaRelaySaved()&&window._nitramLedgerOk!==false}
// Checkout uses M-Pesa prompts only when the Owner switched them on AND the mode is Live. Sandbox is Safaricom's test area:
// what it answers is not real money, so it must never be able to complete a real sale. The KES 1 test prompt in Settings
// works in both modes.
function nitramMpesaReady(){const c=nitramMpesaConfig();return c.enabled&&c.env==='live'&&nitramMpesaConfigured()}
function nitramMpesaBlocks(){const d=S.paymentDetails;return S.payment==='M-Pesa'&&nitramMpesaReady()&&nitramMpesaConfig().requireVerified&&!(d&&d.mode==='stk'&&d.verified)}
function nitramMpesaBase(c){return window.__nitramMpesaBase||nitramMpesaHosts[c.env]}
function nitramMpesaTiming(){return Object.assign({first:10000,every:5000,max:100000,tick:1000,done:800,sweep:15000,sweepAfter:20000,boot:800,backoff:15000,minute:60000},window.__nitramMpesaTiming||{})}
function nitramMpesaPhone(raw){const d=String(raw||'').replace(/[\s+()-]/g,'');if(/^254[17]\d{8}$/.test(d))return d;if(/^0[17]\d{8}$/.test(d))return '254'+d.slice(1);if(/^[17]\d{8}$/.test(d))return '254'+d;return ''}
function nitramMpesaMask(phone){const local='0'+String(phone||'').slice(3);return local.slice(0,4)+'***'+local.slice(-3)}
function nitramMpesaStamp(date){const e=new Date((date||new Date()).getTime()+3*3600*1000),p=n=>String(n).padStart(2,'0');return String(e.getUTCFullYear())+p(e.getUTCMonth()+1)+p(e.getUTCDate())+p(e.getUTCHours())+p(e.getUTCMinutes())+p(e.getUTCSeconds())}
function nitramUid(){const b=new Uint8Array(12);if(window.crypto&&crypto.getRandomValues)crypto.getRandomValues(b);else b.forEach((_,i)=>{b[i]=Math.floor(Math.random()*256)});return Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')}
function nitramNairobi(iso){try{return new Date(iso).toLocaleString('en-GB',{timeZone:'Africa/Nairobi',hour12:false})}catch{return String(iso||'')}}

// ---- the three ways into the desktop app: the network gate, the key store and the ledger ----
function nitramInvoke(){return window.__TAURI__&&window.__TAURI__.core&&window.__TAURI__.core.invoke}
function nitramFailure(x,fallbackKind){const e=new Error(String(x&&x.message!==undefined?x.message:x));e.kind=String(x&&x.kind||fallbackKind||'io');return e}
async function nitramGate(service,method,url,headers,body,capture){
 const invoke=nitramInvoke();
 if(!invoke)throw nitramFailure('This needs the NITRAM desktop app.','setup');
 try{const r=await invoke('gate_http',{service,method,url,headers:Object.entries(headers||{}),body:body==null?null:body,capture:capture||null});return {status:Number(r.status),text:String(r.body==null?'':r.body)}}
 catch(x){throw nitramFailure(x)}
}
async function nitramMpesaHttp(method,url,headers,body){return nitramGate('mpesa',method,url,headers,body)}
async function nitramRelayHttp(method,path,body){
 const host=window._nitramKeys.relayHost;if(!host)throw nitramFailure('The callback relay address is not set.','setup');
 const headers={Authorization:'Bearer {{relay.token}}'};if(body!=null)headers['Content-Type']='application/json';
 return nitramGate('relay',method,(window.__nitramRelayBase||('https://'+host))+path,headers,body);
}
async function nitramLedger(op,args){
 const invoke=nitramInvoke();
 if(!invoke)throw new Error('The payment record is only available in the NITRAM desktop app.');
 return JSON.parse(await invoke('ledger_call',{op,args:JSON.stringify(args||{})}));
}
async function nitramMpesaLoadKeys(){
 const invoke=nitramInvoke();if(!invoke)return false;
 try{
  const s=await invoke('secret_status');
  window._nitramKeys={loaded:true,names:Array.isArray(s.names)?s.names:[],relayHost:s.relay_host||''};
  const saved=nitramMpesaKeysSaved();
  if(S.mpesa&&!!S.mpesa.keysSaved!==saved){S.mpesa.keysSaved=saved;save()}
  return true;
 }catch(e){window._nitramKeys.loaded=false;return false}
}
function nitramMpesaParse(text){try{return JSON.parse(text)}catch{return null}}
function nitramMpesaProblem(r){
 const j=r.json||{},msg=String(j.errorMessage||j.ResponseDescription||j.ResultDesc||'').trim(),code=String(j.errorCode||'');
 if(r.status===401||r.status===403||/access token|credentials/i.test(msg)||/^(404\.001\.03|400\.008\.0[12])$/.test(code))return 'Safaricom did not accept the Consumer key and secret. Check them in Settings, M-Pesa Prompt, and check that Mode (Live or Sandbox) matches where they were created.';
 if(code==='500.001.1001'||/lock subscriber|being processed/i.test(msg))return 'That phone already has an M-Pesa prompt open. Ask the customer to finish it, or wait about a minute, then send again.';
 if(/callback/i.test(msg))return 'Safaricom did not accept the callback address. Check the callback relay address in Settings, M-Pesa Prompt. Safaricom said: '+msg;
 if(/shortcode|party ?b|passkey|password|timestamp/i.test(msg))return 'Safaricom did not accept the Till or passkey details. Check them in Settings, M-Pesa Prompt. Safaricom said: '+msg;
 return 'Safaricom said: '+(msg||String(r.text||'').slice(0,160)||'no details')+' (code '+(code||r.status)+')';
}
function nitramMpesaConnectionText(e){
 if(e&&e.kind==='setup'||e&&e.kind==='refused')return String(e.message||e);
 return 'Could not reach Safaricom. Check that this computer is online, then try again. ('+String(e&&e.message||e).slice(0,160)+')';
}
async function nitramMpesaToken(c,force){
 const hold=window._nitramMpesaToken;
 if(!force&&hold&&hold.env===c.env&&hold.expires>Date.now()+30000)return hold.value;
 let r;try{r=await nitramMpesaHttp('GET',nitramMpesaBase(c)+'/oauth/v1/generate?grant_type=client_credentials',{Authorization:'Basic {{mpesa.basic}}'})}catch(e){throw new Error(nitramMpesaConnectionText(e))}
 const j=nitramMpesaParse(r.text);
 if(r.status!==200||!j||!j.access_token)throw new Error(nitramMpesaProblem({status:r.status===200?401:r.status,json:j,text:r.text}));
 window._nitramMpesaToken={env:c.env,value:j.access_token,expires:Date.now()+Math.max(60,Number(j.expires_in)||3500)*1000};
 return j.access_token;
}
async function nitramMpesaApi(c,path,payload){
 for(let attempt=0;attempt<2;attempt++){
  const token=await nitramMpesaToken(c,attempt>0);
  let r;try{r=await nitramMpesaHttp('POST',nitramMpesaBase(c)+path,{Authorization:'Bearer '+token,'Content-Type':'application/json'},JSON.stringify(payload))}catch(e){throw new Error(nitramMpesaConnectionText(e))}
  if(r.status===401&&attempt===0)continue;
  return {status:r.status,json:nitramMpesaParse(r.text),text:r.text};
 }
}
// The password is made by the desktop app from the shortcode, the saved Passkey and this time stamp.
function nitramMpesaSecurity(c){const stamp=nitramMpesaStamp();return {BusinessShortCode:c.shortCode,Password:'{{mpesa.password:'+c.shortCode+':'+stamp+'}}',Timestamp:stamp}}
// Sends one prompt. The answer says what is known about it:
//   sent     Safaricom accepted it (CheckoutRequestID given)
//   refused  Safaricom, or the desktop app, said no: nothing was sent to the customer
//   not_sent the request never left this computer: nothing was sent to the customer
//   unknown  the request may have reached Safaricom but the answer is missing or unreadable
async function nitramMpesaPush(c,amount,phone,account){
 const body=Object.assign(nitramMpesaSecurity(c),{TransactionType:c.type==='paybill'?'CustomerPayBillOnline':'CustomerBuyGoodsOnline',Amount:amount,PartyA:phone,PartyB:c.till,PhoneNumber:phone,CallBackURL:'{{relay.callbackUrl}}',AccountReference:account,TransactionDesc:'Payment'});
 let token;try{token=await nitramMpesaToken(c,false)}catch(e){return {outcome:'not_sent',message:String(e.message||e)}}
 for(let attempt=0;attempt<2;attempt++){
  let r;
  try{r=await nitramMpesaHttp('POST',nitramMpesaBase(c)+'/mpesa/stkpush/v1/processrequest',{Authorization:'Bearer '+token,'Content-Type':'application/json'},JSON.stringify(body))}
  catch(e){
   if(e.kind==='unknown')return {outcome:'unknown',message:'No answer came back from Safaricom, so it is not known whether the prompt was sent.'};
   return {outcome:e.kind==='refused'||e.kind==='setup'?'refused':'not_sent',message:nitramMpesaConnectionText(e)};
  }
  const j=nitramMpesaParse(r.text)||{};
  if(r.status===401&&attempt===0){try{token=await nitramMpesaToken(c,true)}catch(e){return {outcome:'not_sent',message:String(e.message||e)}}continue}
  if(r.status===200&&String(j.ResponseCode)==='0'&&j.CheckoutRequestID)return {outcome:'sent',checkoutId:String(j.CheckoutRequestID),merchantId:String(j.MerchantRequestID||'')};
  const busy=String(j.errorCode||'')==='500.001.1001';
  if((r.status>=500&&!busy)||(r.status===200&&j.ResponseCode===undefined))return {outcome:'unknown',message:'Safaricom answered in a way that cannot be read, so it is not known whether the prompt was sent.'};
  return {outcome:'refused',message:nitramMpesaProblem({status:r.status,json:j,text:r.text})};
 }
 return {outcome:'unknown',message:'It is not known whether the prompt was sent.'};
}
// Asks Safaricom how one prompt ended. state: paid | failed | pending | unknown
async function nitramMpesaQuery(c,checkoutId){
 let r;try{r=await nitramMpesaApi(c,'/mpesa/stkpushquery/v1/query',Object.assign(nitramMpesaSecurity(c),{CheckoutRequestID:checkoutId}))}catch(e){return {state:'unknown',detail:String(e.message||e)}}
 const j=r.json||{};
 if(j.ResultCode!==undefined&&j.ResultCode!==null&&String(j.ResultCode).trim()!==''){
  const raw=String(j.ResultCode).trim();
  // Only a plain number is one of Safaricom's final answers. A text code (for example an error name) is not a verdict:
  // it is kept as it came, shown to the Owner, and the prompt stays open until a real answer or callback arrives.
  if(!/^\d{1,6}$/.test(raw))return {state:'unknown',rawCode:raw.slice(0,40),rawDesc:String(j.ResultDesc||'').slice(0,160),detail:'Safaricom answered the status check with a code that is not a result number: '+raw.slice(0,40)+' '+String(j.ResultDesc||'').slice(0,120)};
  const code=Number(raw);return code===0?{state:'paid'}:{state:'failed',code,desc:String(j.ResultDesc||'')}
 }
 if(String(j.errorCode||'')==='500.001.1001'||/being processed/i.test(String(j.errorMessage||j.ResultDesc||'')))return {state:'pending'};
 return {state:'unknown',detail:nitramMpesaProblem(r)};
}
function nitramMpesaFailText(q){
 const code=Number(q.code);
 if(code===1032)return ['Customer cancelled','The customer cancelled the prompt on their phone.'];
 if(code===1037)return ['No answer','The prompt timed out. The customer did not enter their PIN in time.'];
 if(code===1)return ['Not enough M-Pesa balance','The customer does not have enough M-Pesa balance.'];
 if(code===2001)return ['Wrong PIN','The customer entered the wrong M-Pesa PIN.'];
 return ['Payment failed',(q.desc||'Safaricom did not complete the payment.')+' (code '+(q.code===undefined||q.code===null||q.code===''?'not given':q.code)+')'];
}

// ---- the payment ledger: what is known about each prompt, saved before and after every step ----
// Payment states: initiating (being sent) -> prompt_sent -> confirmed -> matched (used by its sale)
//   failed | unknown_push (sent, outcome not known) | orphan (Safaricom reported a payment we have no prompt for)
//   settled (the Owner resolved it, with a note). matched and settled are final.
const nitramPayOpen=['initiating','prompt_sent','unknown_push','confirmed'];
async function nitramPayUpdate(id,from,to,patch,event,checkoutId){
 const args={id,from,to,patch:patch||{},event:event||{name:to,detail:{}}};if(checkoutId)args.checkout_id=checkoutId;
 return nitramLedger('pay_update',args);
}
async function nitramPayGet(args){return (await nitramLedger('pay_get',args)).row||null}
// Records what Safaricom's status query said. Returns the payment as it now stands in the ledger.
// A callback and a status query that disagree never change the state: the Owner is told instead.
async function nitramMpesaRecord(attemptId,q,source){
 const row=await nitramPayGet({id:attemptId});if(!row)return null;
 const d=row.data||{},now=new Date().toISOString();
 // An answer that is not a result number settles nothing. It is written down once, so the Owner can see what Safaricom said.
 if(q.state==='unknown'&&q.rawCode&&['prompt_sent','unknown_push'].includes(row.status)&&d.oddQueryCode!==q.rawCode){
  try{const r=await nitramPayUpdate(attemptId,[row.status],row.status,{oddQueryCode:q.rawCode,oddQueryDesc:q.rawDesc||'',oddQueryAt:now},{name:'status_query_unclear',detail:{code:q.rawCode,desc:q.rawDesc||'',source}});return r.row||row}catch(e){return row}
 }
 if(q.state!=='paid'&&q.state!=='failed')return row;
 const final=['matched','settled'].includes(row.status);
 const flag=async(reason,detail)=>{
  const r=await nitramPayUpdate(attemptId,[row.status],row.status,{attention:reason},{name:'attention',detail:Object.assign({reason},detail||{})});
  logActivity('M-Pesa payment needs the Owner',reason+' · '+money(d.amount)+' · '+nitramMpesaMask(d.phone)+' · '+(row.checkout_id||''));save();
  return r.row||row;
 };
 if(d.callbackSays&&d.callbackSays!==(q.state==='paid'?'paid':'failed'))return flag('disagreement',{callback:d.callbackSays,statusQuery:q.state});
 if(q.state==='paid'&&d.callbackAmount!==undefined&&d.callbackAmount!==null&&Number(d.callbackAmount)!==Number(d.amount))return flag('amount_mismatch',{asked:d.amount,callback:d.callbackAmount});
 if(final)return row;
 const from=['prompt_sent','unknown_push'];
 if(q.state==='paid'){
  const r=await nitramPayUpdate(attemptId,from,'confirmed',{confirmedBy:source,confirmedAt:now,resultCode:0},{name:'confirmed',detail:{source}});
  if(r.changed)return r.row;
  if(r.row&&r.row.status==='failed')return flag('disagreement',{recorded:'failed',statusQuery:'paid'});
  return r.row||row;
 }
 const r=await nitramPayUpdate(attemptId,from,'failed',{failedBy:source,failedAt:now,resultCode:q.code,resultDesc:String(q.desc||'').slice(0,200)},{name:'failed',detail:{source,code:q.code}});
 if(r.changed)return r.row;
 if(r.row&&['confirmed','matched'].includes(r.row.status))return flag('disagreement',{recorded:r.row.status,statusQuery:'failed'});
 return r.row||row;
}
// ---- Safaricom's callback: read it carefully, then use it only as a hint ----
function nitramMpesaReadCallback(text){
 let j;try{j=JSON.parse(text)}catch{return null}
 const cb=j&&j.Body&&j.Body.stkCallback;if(!cb||typeof cb!=='object')return null;
 const id=cb.CheckoutRequestID,mid=cb.MerchantRequestID;
 if(typeof id!=='string'||!/^[A-Za-z0-9_\-]{6,100}$/.test(id)||typeof mid!=='string'||!/^[A-Za-z0-9_\-]{4,100}$/.test(mid))return null;
 if(cb.ResultCode===undefined||cb.ResultCode===null||String(cb.ResultCode).trim()==='')return null;
 const code=Number(cb.ResultCode);if(!Number.isInteger(code))return null;
 const out={checkoutId:id,merchantId:mid,resultCode:code,success:code===0,desc:String(cb.ResultDesc||'').slice(0,200)};
 if(code===0){
  const items=cb.CallbackMetadata&&Array.isArray(cb.CallbackMetadata.Item)?cb.CallbackMetadata.Item:[];
  const get=n=>{const it=items.find(x=>x&&x.Name===n);return it?it.Value:undefined};
  const amount=Number(get('Amount'));if(isFinite(amount)&&amount>0)out.amount=amount;
  const receipt=String(get('MpesaReceiptNumber')||'');if(/^[A-Za-z0-9]{8,14}$/.test(receipt))out.receipt=receipt.toUpperCase();
  const ph=get('PhoneNumber');if(ph!==undefined&&ph!==null)out.phone=String(ph).replace(/\D/g,'');
 }
 return out;
}
async function nitramMpesaHandleCallback(item){
 const stk=nitramMpesaReadCallback(item.body);
 if(!stk){logActivity('M-Pesa callback ignored','It was not a readable STK result · '+String(item.checkout_id||'').slice(0,60));save();return true}
 const c=nitramMpesaConfig();
 let row=await nitramPayGet({checkout_id:stk.checkoutId});
 if(!row&&stk.success)row=await nitramMpesaLinkOrOrphan(stk);
 if(!row)return true;
 const patch={callbackAt:item.received_at,callbackCode:stk.resultCode,callbackSays:stk.success?'paid':'failed'};
 if(stk.receipt)patch.mpesaReceipt=stk.receipt;
 if(stk.amount!==undefined)patch.callbackAmount=stk.amount;
 const noted=await nitramPayUpdate(row.id,[row.status],row.status,patch,{name:'callback_received',detail:{resultCode:stk.resultCode,receipt:stk.receipt||'',amount:stk.amount===undefined?null:stk.amount,duplicates:item.dup_count||0}});
 row=noted.row||row;
 logActivity('M-Pesa callback received',(stk.success?'paid':'not paid ('+stk.resultCode+')')+' · '+(row.data&&row.data.amount!==undefined?money(row.data.amount):'')+' · '+stk.checkoutId);save();
 if(row.status==='orphan')return true;
 // Ask Safaricom straight away. Its answer, not the callback, decides.
 const q=await nitramMpesaQuery(c,stk.checkoutId);
 await nitramMpesaRecord(row.id,q,'callback+query');
 return true;
}
// A paid callback for a prompt with no record. If exactly one prompt whose outcome was unknown fits (same amount, same phone,
// recent), the callback is the missing answer. Otherwise the payment is kept as one that needs the Owner.
async function nitramMpesaLinkOrOrphan(stk){
 const unknown=(await nitramLedger('pay_list',{statuses:['unknown_push'],limit:100})).rows;
 const fits=unknown.filter(r=>stk.phone&&stk.amount!==undefined&&Number(r.data.amount)===Number(stk.amount)&&String(r.data.phone)===String(stk.phone)&&Date.now()-Date.parse(r.created_at)<6*3600*1000);
 if(fits.length===1){
  const r=await nitramPayUpdate(fits[0].id,['unknown_push'],'prompt_sent',{merchantId:stk.merchantId,linkedBy:'callback'},{name:'linked_by_callback',detail:{checkoutId:stk.checkoutId}},stk.checkoutId);
  logActivity('M-Pesa callback matched an earlier prompt',money(fits[0].data.amount)+' · '+nitramMpesaMask(fits[0].data.phone)+' · '+stk.checkoutId);save();
  return r.row||null;
 }
 const created=await nitramLedger('pay_create',{id:nitramUid(),idem:'orphan:'+stk.checkoutId,sale_ref:'UNMATCHED',data:{amount:stk.amount===undefined?null:stk.amount,phone:stk.phone||'',mpesaReceipt:stk.receipt||'',merchantId:stk.merchantId,source:'callback',orphan:true}});
 const r=await nitramPayUpdate(created.row.id,['initiating'],'orphan',{},{name:'orphan',detail:{reason:'Safaricom reported a payment that matches no prompt from this till'}},stk.checkoutId);
 logActivity('M-Pesa payment with no matching prompt',(stk.amount!==undefined?money(stk.amount):'amount unknown')+' · '+stk.checkoutId);save();
 return r.row||null;
}
// ---- the callback relay: collect what Safaricom sent, keep it safely, then tell the relay it can forget it ----
async function nitramRelayPoll(){
 if(!nitramMpesaRelaySaved())return;
 let r;try{r=await nitramRelayHttp('GET','/pending')}catch(e){window._nitramRelayState={ok:false,at:Date.now(),message:String(e.message||e)};return}
 if(r.status!==200){window._nitramRelayState={ok:false,at:Date.now(),message:'The relay answered '+r.status+'. Check the relay passwords.'};return}
 window._nitramRelayState={ok:true,at:Date.now()};
 const j=nitramMpesaParse(r.text),items=j&&Array.isArray(j.items)?j.items:[],keep=[];
 for(const it of items){
  if(!it||typeof it.id!=='string'||typeof it.body!=='string'||it.body.length>20000)continue;
  const stk=nitramMpesaReadCallback(it.body);
  try{await nitramLedger('cb_put',{checkout_id:stk?stk.checkoutId:'unreadable',body:it.body,source:'relay'});keep.push(it.id)}catch(e){/* not saved, so it is not acknowledged and will be offered again */}
 }
 if(keep.length){try{await nitramRelayHttp('POST','/ack',JSON.stringify({ids:keep}))}catch(e){/* offered again next time; saving it twice changes nothing */}}
}
async function nitramMpesaHandleInbox(){
 const rows=(await nitramLedger('cb_pending',{})).rows;
 for(const row of rows){
  let done=false;
  try{done=await nitramMpesaHandleCallback(row)}catch(e){/* stays in the inbox and is tried again */}
  if(done)await nitramLedger('cb_handled',{id:row.id});
 }
}
// ---- what needs the Owner ----
function nitramMpesaStale(row){return row.status==='initiating'&&!window._nitramMpesaInflight.has(row.id)&&Date.now()-Date.parse(row.created_at)>1.5*nitramMpesaTiming().minute}
function nitramMpesaAttention(row,now){
 const d=row.data||{},age=(now||Date.now())-Date.parse(row.created_at),min=nitramMpesaTiming().minute;
 if(row.status==='orphan')return 'Safaricom reported this payment but no sale or prompt from this till matches it.';
 if(d.attention==='disagreement')return 'Safaricom\'s callback and its status check disagree. Look at the M-Pesa statement before doing anything.';
 if(d.attention==='amount_mismatch')return 'The amount Safaricom reported is not the amount asked for.';
 if(row.status==='confirmed'&&String(d.mode||'')!=='test'){if(d.cashierCancelled)return 'The customer paid after the cashier cancelled the prompt. The money is in the Till but no sale used it.';if(age>10*min)return 'Payment received but not used by any sale.'}
 if(row.status==='unknown_push'&&age>2*min)return 'It is not known whether the prompt reached the customer, and no answer has come back.';
 if(row.status==='initiating'&&age>2*min&&!window._nitramMpesaInflight.has(row.id))return 'The prompt was being sent when the app stopped. It is not known whether it was sent.';
 if(row.status==='prompt_sent'&&d.callbackSays&&Date.now()-Date.parse(d.callbackAt||row.updated_at)>5*min)return 'Safaricom\'s callback says '+d.callbackSays+' but Safaricom\'s status check has not confirmed it yet.';
 if(row.status==='prompt_sent'&&age>24*60*min)return 'Safaricom has not said how this prompt ended after 24 hours.';
 return '';
}
// ---- the recovery sweep: finishes what a restart interrupted and keeps watching prompts that are still open ----
window._nitramMpesaNext=window._nitramMpesaNext||{};
async function nitramMpesaSweep(){
 if(window._nitramMpesaSweeping||!nitramInvoke())return;
 window._nitramMpesaSweeping=true;
 try{
  if(!window._nitramKeys.loaded)await nitramMpesaLoadKeys();
  await nitramRelayPoll();
  await nitramMpesaHandleInbox();
  const T=nitramMpesaTiming(),now=Date.now(),active=window._nitramMpesaRun&&window._nitramMpesaRun.state==='waiting'?window._nitramMpesaRun.attemptId:null;
  const rows=(await nitramLedger('pay_list',{statuses:['initiating','prompt_sent','unknown_push','confirmed','orphan'],limit:300})).rows;
  const c=nitramMpesaConfig();
  for(const row of rows){
   const d=row.data||{},age=now-Date.parse(row.created_at);
   if(nitramMpesaStale(row)){
    await nitramPayUpdate(row.id,['initiating'],'unknown_push',{reason:'The app stopped while the prompt was being sent.'},{name:'recovered_unknown',detail:{}});
    logActivity('M-Pesa prompt outcome unknown after a restart',money(d.amount)+' · '+nitramMpesaMask(d.phone));save();
   }else if(row.status==='prompt_sent'&&row.checkout_id&&row.id!==active&&(age>=T.sweepAfter||d.callbackSays)){
    if((window._nitramMpesaNext[row.id]||0)<=now){
     const step=(window._nitramMpesaNext[row.id+':n']||0)+1;window._nitramMpesaNext[row.id+':n']=step;
     window._nitramMpesaNext[row.id]=now+Math.min(30*T.minute,T.backoff*Math.pow(2,Math.min(step,7)));
     const q=await nitramMpesaQuery(c,row.checkout_id);
     await nitramMpesaRecord(row.id,q,'sweep');
    }
   }else if(row.status==='confirmed'){
    const sale=(S.sales||[]).find(s=>s.paymentDetails&&s.paymentDetails.checkoutRequestId&&s.paymentDetails.checkoutRequestId===row.checkout_id);
    if(sale){
     await nitramPayUpdate(row.id,['confirmed'],'matched',{saleId:sale.id,receipt:sale.receipt,matchedAt:new Date().toISOString(),matchedBy:'recovery'},{name:'matched',detail:{receipt:sale.receipt,by:'recovery'}});
    }else if(d.mode==='test'){
     await nitramPayUpdate(row.id,['confirmed'],'settled',{resolution:{note:'KES 1 test prompt',by:'automatic',at:new Date().toISOString()}},{name:'settled',detail:{note:'KES 1 test prompt'}});
    }
   }
  }
  const after=(await nitramLedger('pay_list',{statuses:['initiating','prompt_sent','unknown_push','confirmed','orphan'],limit:300})).rows;
  window._nitramMpesaRows=after;
  window._nitramMpesaNeeds=after.filter(r=>nitramMpesaAttention(r,Date.now())).length;
  const proof=(await nitramLedger('pay_list',{statuses:['prompt_sent','confirmed','failed','matched','settled','orphan','unknown_push'],limit:500})).rows.filter(r=>r.data&&r.data.callbackAt).sort((a,b)=>String(b.data.callbackAt).localeCompare(String(a.data.callbackAt)))[0];
  window._nitramMpesaProof=proof?{at:proof.data.callbackAt,checkoutId:proof.checkout_id}:null;
  window._nitramLedgerOk=true;
 }catch(e){
  if(/ledger|no such table|payment record/i.test(String(e&&e.message||e)))window._nitramLedgerOk=false;
 }finally{window._nitramMpesaSweeping=false}
}
// Moves keys that an earlier version kept inside the saved data into the protected store.
async function nitramMpesaMigrate(){
 const m=S.mpesa;if(!m||!['key','secret','passkey'].some(f=>m[f]))return;
 const invoke=nitramInvoke();if(!invoke)return;
 let ok=true;
 for(const f of ['key','secret','passkey']){
  if(!m[f])continue;
  try{await invoke('secret_set',{name:nitramMpesaKeyNames[f],value:String(m[f])});delete m[f]}catch(e){ok=false}
 }
 delete m.callback;
 await nitramMpesaLoadKeys();
 if(ok)logActivity('M-Pesa keys moved to protected storage','The keys are no longer kept in the saved data');
 else logActivity('M-Pesa keys could not be moved','Enter them again in Settings, M-Pesa Prompt');
 save();
}
function nitramMpesaBoot(){
 if(window._nitramMpesaBooted||!nitramInvoke())return;window._nitramMpesaBooted=true;
 window._nitramMpesaBootPromise=new Promise(resolve=>{
  setTimeout(async()=>{
   try{await nitramMpesaLoadKeys();await nitramMpesaMigrate();try{await nitramLedger('pay_list',{limit:1});window._nitramLedgerOk=true}catch(e){window._nitramLedgerOk=false}}catch(e){}
   await nitramMpesaSweep();
   if(S.activeRole==='Owner'&&window._nitramMpesaNeeds)toast(window._nitramMpesaNeeds+' M-Pesa payment(s) need your attention. See Settings, M-Pesa Prompt.');
   resolve(true);
   const loop=async()=>{try{await nitramMpesaSweep()}catch(e){}setTimeout(loop,nitramMpesaTiming().sweep)};
   setTimeout(loop,nitramMpesaTiming().sweep);
  },nitramMpesaTiming().boot);
 });
}
// ---- the cashier's screens ----
function nitramMpesaWhole(){const t=Math.round(total()*100)/100;return t>=1&&Number.isInteger(t)?t:0}
// Checks the same things Complete Sale checks, before any money is asked for.
function nitramMpesaSaleProblem(){
 if(nitramMpesaConfig().env!=='live')return 'M-Pesa prompts for sales are not used while the mode is Sandbox (test only). Record the payment by hand, or ask the Owner.';
 if(S.requireShift!==false&&!S.shift?.open)return 'Open a cashier shift before taking a payment.';
 if(!S.cart.length)return 'Add an item first.';
 for(const item of S.cart){const p=prod(item.id);if(!p||!Number.isInteger(Number(item.qty))||Number(item.qty)<1||Number(item.qty)>Number(p.stock))return 'Stock changed or is insufficient for '+(p?p.name:item.id)+'. Review the cart.'}
 return '';
}
function nitramMpesaVisible(){const m=document.getElementById('modal');return !!(m&&m.style.display!=='none'&&document.getElementById('mpesaBox'))}
function nitramMpesaPaint(run){
 const modal=document.getElementById('modal');if(!modal)return;
 const who=escapeScanHtml(nitramMpesaMask(run.phone)),amt=money(run.amount);let body='',actions='';
 if(run.state==='sending')body='<p class="muted">Sending the M-Pesa prompt to <b>'+who+'</b>…</p>';
 else if(run.state==='waiting'){body='<p>Prompt sent to <b>'+who+'</b> for <b>'+amt+'</b>.</p><p>Ask the customer to enter their M-Pesa PIN on their phone.</p><p class="muted" id="mpesaCountdown">Waiting for the customer…</p>';actions='<button class="btn gray" onclick="nitramMpesaCancel()">Cancel</button><button class="btn" onclick="nitramMpesaCheckNow()">Check now</button>'}
 else if(run.state==='paid'){body='<p style="color:#0a7a3b;font-size:1.25em"><b>✓ Payment received</b></p><p>'+amt+' from <b>'+who+'</b> was confirmed by Safaricom.</p>'+(run.mode==='test'?'<p class="muted">Your M-Pesa setup works.</p>':'');if(run.mode==='test')actions='<button class="btn" onclick="nitramMpesaBack()">Close</button>'}
 else{
  body='<p style="color:#b42318"><b>'+escapeScanHtml(run.title||'Not paid')+'</b></p><p>'+escapeScanHtml(run.message||'')+'</p>';
  const again=['mismatch','uncertain'].includes(run.state)?'':'<button class="btn" onclick="nitramMpesaRetry()">Send again</button>';
  actions='<button class="btn gray" onclick="nitramMpesaBack()">'+(run.mode==='test'?'Close':'Back')+'</button>'+(run.state==='timeout'||(run.state==='uncertain'&&run.checkoutId)?'<button class="btn" onclick="nitramMpesaCheckNow()">Check again</button>':'')+again;
 }
 modal.style.display='grid';
 modal.innerHTML='<div class="modalbox" id="mpesaBox"><h2>M-Pesa payment</h2>'+body+'<div class="pay-actions">'+actions+'</div></div>';
}
// Shows a prompt that was started earlier and has not ended, or a payment already received for this sale.
async function nitramMpesaEarlier(ref,due){
 let rows=(await nitramLedger('pay_list',{sale_ref:ref,statuses:nitramPayOpen})).rows;
 for(const r of rows){
  if(nitramMpesaStale(r)){
   await nitramPayUpdate(r.id,['initiating'],'unknown_push',{reason:'The app stopped while the prompt was being sent.'},{name:'recovered_unknown',detail:{}});
  }
 }
 rows=(await nitramLedger('pay_list',{sale_ref:ref,statuses:nitramPayOpen})).rows;
 return rows.sort((a,b)=>nitramPayOpen.length-nitramPayOpen.indexOf(a.status)-(nitramPayOpen.length-nitramPayOpen.indexOf(b.status)))[0]||null;
}
async function nitramMpesaOpen(){
 const modal=document.getElementById('modal'),existing=window._nitramMpesaRun;modal.style.display='grid';
 if(existing&&existing.mode==='sale'&&existing.state==='waiting'&&Date.now()-existing.startedAt<150000){nitramMpesaPaint(existing);nitramMpesaPoll(existing,true);return}
 const c=nitramMpesaConfig(),old=S.paymentDetails&&S.paymentDetails.method==='M-Pesa'?S.paymentDetails:{},problem=nitramMpesaSaleProblem(),whole=problem?0:nitramMpesaWhole(),due=Math.round(total()*100)/100;
 if(problem){modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa payment</h2><p class="payment-note">'+escapeScanHtml(problem)+'</p><div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'sale\')">Close</button></div></div>';return}
 // A prompt or a payment already recorded for this sale comes first.
 modal.innerHTML='<div class="modalbox" id="mpesaChecking"><h2>M-Pesa payment</h2><p class="muted">Checking for an earlier prompt for this sale…</p></div>';
 let earlier=null;
 try{earlier=await nitramMpesaEarlier(S.cartReference||'',due)}catch(e){
  modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa payment</h2><p class="payment-note">The payment record could not be opened, so no M-Pesa prompt can be sent safely. Close and reopen NITRAM. If it happens again, tell the Owner.</p><div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'sale\')">Close</button></div></div>';return;
 }
 if(earlier){
  const d=earlier.data||{},run={id:Date.now(),mode:'sale',amount:Number(d.amount),phone:String(d.phone||''),account:String(d.account||'Sale'),attemptId:earlier.id,checkoutId:earlier.checkout_id||'',merchantId:d.merchantId||'',startedAt:Date.now(),resumed:true};
  window._nitramMpesaRun=run;
  if(earlier.status==='confirmed'){
   if(run.amount!==due){run.state='mismatch';run.title='The sale total changed';run.message='Safaricom received '+money(run.amount)+' for this sale but it now totals '+money(due)+'. Do not complete this sale. Tell the Owner the payment reference '+(run.checkoutId||'')+'.';nitramMpesaPaint(run);return}
   run.state='paid';nitramMpesaPaint(run);setTimeout(()=>nitramMpesaFinish(run),nitramMpesaTiming().done);return;
  }
  if(earlier.status==='prompt_sent'){run.state='waiting';run.startedAt=Date.parse(earlier.created_at)||Date.now();nitramMpesaPaint(run);nitramMpesaPoll(run,true);return}
  run.state='uncertain';run.title='Not sure the last prompt was sent';
  run.message='When the last prompt for this sale was sent, no answer came back from Safaricom, so it is not known whether the customer was asked to pay. To protect the customer from paying twice, another prompt is not sent. Ask the customer whether they got a prompt or an M-Pesa message. If they paid, ask the Owner to resolve it in Settings, M-Pesa Prompt. Otherwise take another payment method.';
  nitramMpesaPaint(run);return;
 }
 modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa payment</h2><p class="muted">Amount due: <b>'+money(total())+'</b></p>'
  +(whole?'<label>Customer\'s Safaricom number<input id="mpesaPhone" inputmode="tel" autocomplete="tel" placeholder="07XXXXXXXX" value="'+escapeScanHtml(old.phone||'')+'" onkeydown="if(event.key===\'Enter\')nitramMpesaSend()"></label><p class="muted">The customer gets a prompt on their phone and enters their M-Pesa PIN. The sale completes only when Safaricom confirms the payment.</p>'
   :'<p class="payment-note">This total ('+money(due)+') is not a whole number of shillings. M-Pesa prompts need a whole-shilling amount'+(c.requireVerified?'. Change the items so the total is whole.':', so record this payment manually.')+'</p>')
  +(c.requireVerified?'<p class="muted">The Owner allows only M-Pesa payments that Safaricom has confirmed.</p>':'')
  +'<div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'sale\')">Cancel</button>'+(whole?'<button class="btn" onclick="nitramMpesaSend()">Send M-Pesa prompt</button>':'')+(c.requireVerified?'':'<button class="btn gray" onclick="nitramMpesaManual()">Customer paid the Till, record manually</button>')+'</div></div>';
 setTimeout(()=>document.getElementById('mpesaPhone')?.focus(),0);
}
function nitramMpesaManual(){window._nitramMpesaLegacy=true;openPayment('M-Pesa')}
async function nitramMpesaSend(){
 if(window._nitramMpesaRun&&window._nitramMpesaRun.state==='sending')return;
 const phone=nitramMpesaPhone(document.getElementById('mpesaPhone')?.value);
 if(!phone){toast('Enter the customer\'s Safaricom number, like 0712345678');document.getElementById('mpesaPhone')?.focus();return}
 const problem=nitramMpesaSaleProblem();if(problem)return toast(problem);
 const amount=nitramMpesaWhole();if(!amount)return toast('M-Pesa prompts need a whole-shilling total');
 const account=String(S.cartReference||'Sale').replace(/[^A-Za-z0-9]/g,'').slice(0,12)||'Sale';
 const run={id:Date.now(),mode:'sale',amount,phone,account,state:'sending',startedAt:Date.now()};
 window._nitramMpesaRun=run;run.state='sending';
 S.paymentDetails={method:'M-Pesa',phone,status:'pending',reference:'',mode:'stk'};save();
 await nitramMpesaLaunch(run);
}
// Writes the prompt to the ledger, sends it, and records what happened. A prompt whose outcome is not known is never repeated.
async function nitramMpesaLaunch(run){
 window._nitramMpesaRun=run;run.state='sending';run.startedAt=Date.now();nitramMpesaPaint(run);
 const c=nitramMpesaConfig(),saleRef=run.mode==='test'?'TEST-'+run.id:String(S.cartReference||'');
 const fail=(title,message,state)=>{if(window._nitramMpesaRun!==run)return;run.state=state||'error';run.title=title;run.message=message;nitramMpesaPaint(run)};
 try{
  if(run.mode==='sale'&&c.env!=='live')return fail('Not sent','M-Pesa prompts for sales are not used while the mode is Sandbox (test only). Nothing was sent. Record the payment by hand.');
  if(run.mode==='sale'){
   const earlier=await nitramMpesaEarlier(saleRef,run.amount);
   if(earlier){return fail('Earlier prompt not finished','The last prompt for this sale has not been reported as paid or failed by Safaricom, so another prompt is not sent. Wait a minute and press Check again.','uncertain')}
  }
  run.attemptId=nitramUid();
  const made=await nitramLedger('pay_create',{id:run.attemptId,idem:saleRef+'|'+run.amount+'|'+run.phone+'|'+run.id,sale_ref:saleRef,data:{amount:run.amount,phone:run.phone,account:run.account,env:c.env,till:c.till,shortCode:c.shortCode,mode:run.mode,initiatedAt:new Date().toISOString(),initiatedBy:String(S.currentUser&&S.currentUser.name||S.activeRole||'')}});
  if(!made.changed)return fail('The prompt was not sent','This prompt was already recorded, so it was not sent a second time.');
 }catch(e){
  return fail('The prompt could not be sent','The payment record could not be written, so nothing was sent to the customer. '+String(e&&e.message||e).slice(0,140));
 }
 window._nitramMpesaInflight.add(run.attemptId);
 let out;
 try{out=await nitramMpesaPush(c,run.amount,run.phone,run.account)}catch(e){out={outcome:'unknown',message:String(e&&e.message||e)}}
 const note=async(to,patch,event,checkout)=>{
  for(let i=0;i<3;i++){try{return await nitramPayUpdate(run.attemptId,['initiating'],to,patch,event,checkout)}catch(e){if(i===2)throw e;await new Promise(r=>setTimeout(r,150))}}
 };
 try{
  if(out.outcome==='sent'){await note('prompt_sent',{merchantId:out.merchantId,pushedAt:new Date().toISOString()},{name:'prompt_sent',detail:{checkoutId:out.checkoutId}},out.checkoutId);run.checkoutId=out.checkoutId;run.merchantId=out.merchantId}
  else if(out.outcome==='unknown')await note('unknown_push',{reason:String(out.message).slice(0,300)},{name:'push_outcome_unknown',detail:{}});
  else await note('failed',{reason:String(out.message).slice(0,300),pushOutcome:out.outcome,failedAt:new Date().toISOString()},{name:'push_'+out.outcome,detail:{}});
 }catch(e){
  window._nitramMpesaInflight.delete(run.attemptId);
  logActivity('M-Pesa prompt could not be recorded',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(out.checkoutId||'not sent'));save();
  return fail('Prompt sent but not recorded','Safaricom accepted the prompt but this computer could not save it'+(out.checkoutId?' (reference '+out.checkoutId+')':'')+'. Do not send another. Tell the Owner.');
 }
 window._nitramMpesaInflight.delete(run.attemptId);
 if(window._nitramMpesaRun!==run)return;
 if(out.outcome==='sent'){
  run.state='waiting';run.startedAt=Date.now();
  logActivity(run.mode==='test'?'M-Pesa test prompt sent':'M-Pesa prompt sent',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+run.checkoutId);save();
  nitramMpesaPaint(run);nitramMpesaPoll(run,false);
 }else if(out.outcome==='unknown'){
  logActivity('M-Pesa prompt outcome unknown',money(run.amount)+' · '+nitramMpesaMask(run.phone));save();
  fail('Not sure the prompt was sent',out.message+' To protect the customer from paying twice, another prompt is not sent. Ask the customer whether they got a prompt or an M-Pesa message. If they paid, ask the Owner to resolve it in Settings, M-Pesa Prompt.','uncertain');
 }else{
  logActivity('M-Pesa prompt not sent',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+String(out.message).slice(0,200));save();
  fail('The prompt could not be sent',out.message);
 }
}
async function nitramMpesaPoll(run,resumed){
 if(run.polling)return;run.polling=true;
 const T=nitramMpesaTiming(),sleep=ms=>new Promise(r=>setTimeout(r,ms));
 let lastQuery=resumed?0:Date.now(),busy=false;
 try{
  while(window._nitramMpesaRun===run&&run.state==='waiting'){
   await sleep(T.tick);
   if(window._nitramMpesaRun!==run||run.state!=='waiting')break;
   if(!nitramMpesaVisible())break;
   const elapsed=Date.now()-run.startedAt,counter=document.getElementById('mpesaCountdown');
   if(counter)counter.textContent='Waiting for the customer… '+Math.max(0,Math.ceil((T.max-elapsed)/1000))+'s left';
   if(elapsed>=T.max){
    const last=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);
    if(window._nitramMpesaRun!==run||run.state!=='waiting')break;
    if(last.state==='paid'||last.state==='failed'){await nitramMpesaApply(run,last,false);break}
    if(last.state==='unknown'&&last.rawCode)await nitramMpesaRecord(run.attemptId,last,'status query').catch(()=>{});
    run.state='timeout';run.title='No answer yet';run.message='The customer has not paid. If they are still trying, press Check again. Otherwise send the prompt again.';nitramMpesaPaint(run);break;
   }
   if(elapsed>=T.first&&Date.now()-lastQuery>=T.every&&!busy){
    busy=true;const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);busy=false;lastQuery=Date.now();
    if(window._nitramMpesaRun!==run||run.state!=='waiting')break;
    if(q.state==='paid'||q.state==='failed'){await nitramMpesaApply(run,q,false);break}
    if(q.state==='unknown'&&q.rawCode)await nitramMpesaRecord(run.attemptId,q,'status query').catch(()=>{});
    // The ledger may already know more than this screen (a callback was checked by the recovery sweep).
    const row=await nitramPayGet({id:run.attemptId}).catch(()=>null);
    if(row&&(row.status==='confirmed'||row.status==='failed')){await nitramMpesaApply(run,{state:row.status==='confirmed'?'paid':'failed',code:row.data&&row.data.resultCode,desc:row.data&&row.data.resultDesc},false);break}
   }
  }
 }finally{run.polling=false}
}
// Applies Safaricom's answer through the ledger, then shows what the ledger says.
async function nitramMpesaApply(run,q,manual){
 let row=null;
 try{row=await nitramMpesaRecord(run.attemptId,q,'status query')}catch(e){if(manual)toast('Could not save the answer. Try again.');return}
 if(window._nitramMpesaRun!==run)return;
 if(row&&row.status==='confirmed'&&!(row.data&&row.data.attention))return nitramMpesaPaid(run);
 if(row&&row.status==='failed'){
  const d=row.data||{},[title,message]=nitramMpesaFailText({code:q.state==='failed'?q.code:d.resultCode,desc:q.state==='failed'?q.desc:d.resultDesc});run.state='failed';run.title=title;run.message=message;
  logActivity('M-Pesa prompt not paid',title+' · '+money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||''));save();nitramMpesaPaint(run);return;
 }
 if(row&&row.data&&row.data.attention){
  run.state='mismatch';run.title='Payment needs the Owner';run.message='Safaricom\'s answers do not agree about this payment, so it is not used for the sale. Tell the Owner the payment reference '+(run.checkoutId||'')+'.';nitramMpesaPaint(run);return;
 }
 if(manual)toast(q.state==='pending'?'Not paid yet. The customer has not entered their PIN.':'Could not check with Safaricom just now. Try again.');
}
async function nitramMpesaCheckNow(){
 const run=window._nitramMpesaRun;if(!run||!run.checkoutId)return;
 const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);
 if(window._nitramMpesaRun!==run)return;
 if((run.state==='timeout'||run.state==='uncertain')&&(q.state==='pending'||q.state==='unknown'))return toast(q.state==='pending'?'Still no payment from the customer.':'Could not check with Safaricom just now. Try again.');
 await nitramMpesaApply(run,q,true);
}
function nitramMpesaPaid(run){
 if(run.state==='paid'||run.finished)return;
 run.state='paid';
 logActivity(run.mode==='test'?'M-Pesa test payment confirmed by Safaricom':'M-Pesa payment confirmed by Safaricom',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||''));save();
 nitramMpesaPaint(run);
 if(run.mode==='sale')setTimeout(()=>nitramMpesaFinish(run),nitramMpesaTiming().done);
 else nitramPayUpdate(run.attemptId,['confirmed'],'settled',{resolution:{note:'KES 1 test prompt',by:'automatic',at:new Date().toISOString()}},{name:'settled',detail:{note:'KES 1 test prompt'}}).catch(()=>{});
}
function nitramMpesaStop(run,title,message,why){
 run.finished=true;run.state='mismatch';run.title=title;run.message=message;
 logActivity(why,money(run.amount)+' · '+(run.checkoutId||''));save();nitramMpesaPaint(run);
}
// The payment is matched to the sale it was asked for, once, and only then is the sale completed.
async function nitramMpesaFinish(run){
 if(window._nitramMpesaRun!==run||run.finished)return;
 run.finished=true;
 const due=Math.round(total()*100)/100;
 if(due!==run.amount){run.finished=false;nitramMpesaStop(run,'The sale total changed','Safaricom received '+money(run.amount)+' but the sale now totals '+money(due)+'. Do not complete this sale. Tell the Owner the payment reference '+(run.checkoutId||'')+'.','M-Pesa payment received but the sale total changed');return}
 let row=null;
 try{row=await nitramPayGet({id:run.attemptId})}catch(e){}
 if(!row||row.status!=='confirmed'||row.sale_ref!==String(S.cartReference||'')||Number(row.data.amount)!==due||(row.data&&row.data.attention)){
  nitramMpesaStop(run,'This payment cannot be used for this sale','The payment record does not match this sale ('+(row?row.status:'not found')+'). Do not complete this sale. Tell the Owner the payment reference '+(run.checkoutId||'')+'.','M-Pesa payment did not match the sale');return;
 }
 const used=(S.sales||[]).find(s=>s.paymentDetails&&s.paymentDetails.checkoutRequestId&&s.paymentDetails.checkoutRequestId===row.checkout_id);
 if(used){nitramMpesaStop(run,'This payment was already used','Receipt '+used.receipt+' already used this payment. Do not complete this sale again.','M-Pesa payment already used');return}
 S.payment='M-Pesa';
 S.paymentDetails={method:'M-Pesa',phone:run.phone,status:'confirmed',reference:'',mode:'stk',verified:true,checkoutRequestId:run.checkoutId||'',merchantRequestId:run.merchantId||'',attemptId:run.attemptId,mpesaReceipt:String(row.data.mpesaReceipt||''),verifiedAt:new Date().toISOString()};
 save();window._nitramMpesaRun=null;closeModal();await completeSale();
 const sale=S.sales&&S.sales[0];
 if(sale&&sale.paymentDetails&&sale.paymentDetails.checkoutRequestId===row.checkout_id){
  // The sale is saved first; only then is the payment marked as used.
  for(let i=0;i<30&&(typeof _nitramSaveBusy!=='undefined'&&_nitramSaveBusy||typeof _nitramPendingSave!=='undefined'&&_nitramPendingSave);i++)await new Promise(r=>setTimeout(r,100));
  try{await nitramPayUpdate(run.attemptId,['confirmed'],'matched',{saleId:sale.id,receipt:sale.receipt,matchedAt:new Date().toISOString(),matchedBy:'sale'},{name:'matched',detail:{receipt:sale.receipt}})}catch(e){/* the recovery sweep matches it from the saved sale */}
 }
}
async function nitramMpesaCancel(){
 const run=window._nitramMpesaRun;if(!run)return closeModal();
 if(run.state==='waiting'&&run.checkoutId){
  const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);
  if(window._nitramMpesaRun!==run)return;
  if(q.state==='paid'){await nitramMpesaApply(run,q,false);if(run.state==='paid')return}
  if(q.state==='pending'||q.state==='unknown'){if(!confirm('A prompt may still be open on the customer\'s phone. Cancelling here does not cancel it with Safaricom. If they pay after you cancel, the money reaches the Till but not this sale, and the payment is flagged for the Owner. Cancel anyway?'))return}
 }
 run.state='cancelled';
 if(run.attemptId&&run.checkoutId){
  try{await nitramPayUpdate(run.attemptId,['prompt_sent'],'prompt_sent',{cashierCancelled:new Date().toISOString(),cancelledBy:String(S.currentUser&&S.currentUser.name||S.activeRole||'')},{name:'cashier_cancelled',detail:{note:'Only this screen was closed. Safaricom was not asked to cancel the prompt.'}})}catch(e){}
 }
 logActivity('M-Pesa prompt cancelled by cashier',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||'')+' · Safaricom was not asked to cancel it');
 window._nitramMpesaRun=null;S.paymentDetails=null;save();closeModal();render('sale');
}
function nitramMpesaBack(){
 const run=window._nitramMpesaRun;window._nitramMpesaRun=null;
 if(run&&run.mode==='test'){closeModal();render('settings');return}
 openPayment('M-Pesa');
}
async function nitramMpesaRetry(){
 const old=window._nitramMpesaRun;if(!old)return;
 await nitramMpesaLaunch({id:Date.now(),mode:old.mode,amount:old.amount,phone:old.phone,account:old.account,state:'sending',startedAt:Date.now()});
}
// ---- Settings (Owner only) ----
function nitramMpesaStatusLine(){
 const c=nitramMpesaConfig(),missing=[];
 if(!/^\d{4,10}$/.test(c.till))missing.push('Till number');
 const k=window._nitramKeys,has=n=>k.loaded?k.names.includes(n):!!(S.mpesa&&S.mpesa.keysSaved);
 if(!has('mpesa.consumerKey'))missing.push('Consumer key');if(!has('mpesa.consumerSecret'))missing.push('Consumer secret');if(!has('mpesa.passkey'))missing.push('Passkey');
 if(!nitramMpesaRelaySaved())missing.push('Callback relay address and passwords');
 if(window._nitramLedgerOk===false)return '<div class="payment-note"><b>The payment record could not be opened.</b> M-Pesa prompts are paused so no payment can go unrecorded. Close and reopen NITRAM. If this stays, contact support.</div>';
 if(c.enabled&&!missing.length&&c.env!=='live')return '<div class="payment-note"><b>Sandbox mode: test only.</b> Checkout does not use M-Pesa prompts while the mode is Sandbox, so cashiers record M-Pesa payments by hand, as before. The KES 1 test prompt below still works. Set the mode to Live when you want prompts at checkout.</div>';
 if(c.enabled&&!missing.length)return '<div class="security-status"><span class="status-dot"></span><div><b>M-Pesa prompts are ON (Live: real money)</b><p class="muted">The cashier can send a prompt to the customer\'s phone at checkout.</p></div></div>';
 return '<div class="payment-note"><b>M-Pesa prompts are OFF.</b> '+(missing.length?'Still needed: '+missing.join(', ')+'.':'Turn the switch on and save.')+' Until then, M-Pesa sales are recorded by hand.</div>';
}
function nitramMpesaRelayLine(){
 const proof=window._nitramMpesaProof,st=window._nitramRelayState;
 let line='';
 if(!nitramMpesaRelaySaved())line='<div class="payment-note"><b>Callback relay: not set up.</b> Safaricom needs a public https address to report each payment to. Follow relay/mpesa-callback-relay/README.md, then enter its address here.</div>';
 else if(proof)line='<div class="security-status"><span class="status-dot"></span><div><b>Callback relay: a real Safaricom callback has been received and processed</b><p class="muted">Last one: '+escapeScanHtml(nitramNairobi(proof.at))+' (Nairobi time) for '+escapeScanHtml(proof.checkoutId)+'.</p></div></div>';
 else line='<div class="payment-note"><b>Callback relay: set up, but no real Safaricom callback has been received yet.</b> It is not counted as working until one has been received and processed. Make a KES 1 test payment to prove it.'+(st&&!st.ok?' <b>The last check of the relay failed:</b> '+escapeScanHtml(st.message)+'':'')+'</div>';
 return line;
}
function nitramMpesaSettingsPanel(){
 if(S.activeRole!=='Owner')return '<section class="panel"><div class="payment-note">Only the Owner can change the M-Pesa prompt settings.</div></section>';
 const m=S.mpesa||{},c=nitramMpesaConfig(),k=window._nitramKeys,saved=n=>(k.loaded?k.names.includes(n):!!m.keysSaved)?'Saved on this computer. Leave blank to keep it':'';
 setTimeout(nitramMpesaReconPaint,0);
 return '<section class="panel"><div class="section-heading"><div><h3>M-Pesa prompt (Safaricom Daraja)</h3><p class="muted">Sends a payment prompt to the customer\'s phone. The sale completes only when Safaricom confirms it.</p></div><span class="settings-icon">📲</span></div><p class="muted">Each shop uses its own Till and its own Safaricom keys. Needs internet at the till.</p>'
  +nitramMpesaStatusLine()
  +'<div class="preference-row"><div><b>Use M-Pesa prompts at checkout</b><p class="muted">When off, M-Pesa sales are recorded by hand as before.</p></div><label class="switch"><input id="mpesaSetEnabled" type="checkbox" '+(c.enabled?'checked':'')+'><span></span></label></div>'
  +'<div class="formgrid" style="margin-top:12px">'
  +'<label>Mode<select id="mpesaSetEnv"><option value="live" '+(c.env==='live'?'selected':'')+'>Live (real money)</option><option value="sandbox" '+(c.env==='sandbox'?'selected':'')+'>Sandbox (Safaricom test only)</option></select></label>'
  +'<label>Account type<select id="mpesaSetType"><option value="till" '+(c.type==='till'?'selected':'')+'>Buy Goods (Till number)</option><option value="paybill" '+(c.type==='paybill'?'selected':'')+'>Paybill</option></select></label>'
  +'<label>Till number (or Paybill number)<input id="mpesaSetTill" inputmode="numeric" value="'+escapeScanHtml(m.till||'')+'" placeholder="The number customers pay"></label>'
  +'<label>Safaricom shortcode (store / head-office number)<input id="mpesaSetShort" inputmode="numeric" value="'+escapeScanHtml(m.shortCode||'')+'" placeholder="Leave blank if Safaricom gave you only the Till number"></label>'
  +'<label>Consumer key<input id="mpesaSetKey" type="password" autocomplete="off" placeholder="'+saved('mpesa.consumerKey')+'"></label>'
  +'<label>Consumer secret<input id="mpesaSetSecret" type="password" autocomplete="off" placeholder="'+saved('mpesa.consumerSecret')+'"></label>'
  +'<label>Passkey<input id="mpesaSetPasskey" type="password" autocomplete="off" placeholder="'+saved('mpesa.passkey')+'"></label>'
  +'<label>Callback relay address<input id="mpesaSetRelay" value="'+escapeScanHtml(k.relayHost||'')+'" placeholder="for example nitram-callbacks.yourname.workers.dev"><small>Safaricom reports each payment to this public https address. Only the host name goes here, without https://.</small></label>'
  +'</div>'
  +'<div class="preference-row"><div><b>Only allow M-Pesa payments that Safaricom confirmed</b><p class="muted">Hides the manual M-Pesa option, so a cashier cannot record an M-Pesa sale that Safaricom did not confirm. If the internet is down, M-Pesa sales cannot be made.</p></div><label class="switch"><input id="mpesaSetRequire" type="checkbox" '+(c.requireVerified?'checked':'')+'><span></span></label></div>'
  +'<div class="settings-actions"><button class="btn" onclick="nitramMpesaSaveSettings()">Save M-Pesa Settings</button><button class="ghost" onclick="nitramMpesaTestKeys()">Test the keys</button><button class="ghost" onclick="nitramMpesaTestPrompt()">Send a KES 1 test prompt</button></div>'
  +'<div id="mpesaTestMsg" class="payment-note" style="display:none;margin-top:12px"></div>'
  +'<h4 style="margin-top:18px">Callback relay</h4>'+nitramMpesaRelayLine()
  +'<div class="settings-actions"><button class="ghost" onclick="nitramMpesaMakeRelayPasswords()">Create the relay passwords</button><button class="ghost" onclick="nitramMpesaTestRelay()">Test the relay connection</button></div>'
  +'<div id="mpesaRelayMsg" class="payment-note" style="display:none;margin-top:12px"></div>'
  +'<h4 style="margin-top:18px">Payments needing attention</h4><div id="mpesaRecon" class="muted">Loading…</div>'
  +'<div class="settings-actions"><button class="ghost" onclick="nitramMpesaExport()">Export all M-Pesa payment records (CSV)</button></div>'
  +'<p class="muted" style="margin-top:12px">The keys are kept by the NITRAM desktop app in Windows protected storage, are never shown again, and are left out of backup files. Never share them. A restored backup keeps the keys already saved here. Payment records are kept separately from backups, so restoring an old backup cannot undo a payment.</p></section>';
}
const nitramMpesaStates={initiating:'Being sent',prompt_sent:'Prompt sent, waiting',unknown_push:'Sent, outcome not known',confirmed:'Paid, not used by a sale',failed:'Not paid',matched:'Paid and used by a sale',settled:'Resolved by the Owner',orphan:'Paid, no matching prompt'};
async function nitramMpesaReconPaint(){
 const box=document.getElementById('mpesaRecon');if(!box||S.activeRole!=='Owner')return;
 let rows;try{rows=(await nitramLedger('pay_list',{statuses:['initiating','prompt_sent','unknown_push','confirmed','orphan'],limit:300})).rows}catch(e){box.textContent='The payment record could not be read.';return}
 const need=rows.map(r=>({r,why:nitramMpesaAttention(r,Date.now())})).filter(x=>x.why);
 if(!need.length){box.innerHTML='<p>Nothing needs attention. '+(rows.length?rows.length+' prompt(s) are still being tracked.':'')+'</p>';return}
 box.innerHTML='<table class="table"><thead><tr><th>Time (Nairobi)</th><th>Sale</th><th>Amount</th><th>Customer</th><th>State</th><th>What happened</th><th></th></tr></thead><tbody>'+need.map(({r,why})=>{
  const d=r.data||{};
  return '<tr><td>'+escapeScanHtml(nitramNairobi(r.created_at))+'</td><td>'+escapeScanHtml(r.sale_ref)+'</td><td>'+(d.amount===null||d.amount===undefined?'unknown':money(d.amount))+'</td><td>'+escapeScanHtml(d.phone?nitramMpesaMask(d.phone):'')+'</td><td>'+escapeScanHtml(nitramMpesaStates[r.status]||r.status)+'</td><td>'+escapeScanHtml(why)+(r.checkout_id?'<br><small>'+escapeScanHtml(r.checkout_id)+(d.mpesaReceipt?' · M-Pesa code '+escapeScanHtml(d.mpesaReceipt):'')+'</small>':'')+'</td><td>'+(r.checkout_id?'<button class="ghost" onclick="nitramMpesaOwnerCheck(\''+escapeScanHtml(r.id)+'\')">Check with Safaricom</button> ':'')+'<button class="ghost" onclick="nitramMpesaResolve(\''+escapeScanHtml(r.id)+'\')">Resolve…</button></td></tr>';
 }).join('')+'</tbody></table>';
}
async function nitramMpesaOwnerCheck(id){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 const row=await nitramPayGet({id});if(!row||!row.checkout_id)return;
 const q=await nitramMpesaQuery(nitramMpesaConfig(),row.checkout_id);
 if(row.status==='prompt_sent'||row.status==='unknown_push')await nitramMpesaRecord(id,q,'owner check');
 toast(q.state==='paid'?'Safaricom says it was paid.':q.state==='failed'?'Safaricom says it was not paid: '+nitramMpesaFailText(q)[0]:q.state==='pending'?'Safaricom has not finished with it yet.':'Could not check with Safaricom just now.');
 nitramMpesaReconPaint();
}
// The Owner closes a payment record after dealing with it outside NITRAM (for example by refunding the customer).
async function nitramMpesaResolve(id){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 const row=await nitramPayGet({id});if(!row)return;
 const note=prompt('Write what was done about this payment (at least 5 letters). For example: "Customer refunded KES 150 on 9 Dec, M-Pesa code ABC123". This closes the record and cannot be undone.');
 if(note===null)return;
 if(String(note).trim().length<5)return toast('Write a few words about what was done, so the record can be understood later');
 const by=String(S.currentUser&&S.currentUser.name||'Owner');
 const r=await nitramPayUpdate(id,['initiating','prompt_sent','unknown_push','confirmed','orphan'],'settled',{resolution:{note:String(note).trim().slice(0,300),by,at:new Date().toISOString(),was:row.status}},{name:'settled',detail:{by,was:row.status}});
 if(r.changed){logActivity('M-Pesa payment record resolved by the Owner',(row.data&&row.data.amount!==null&&row.data.amount!==undefined?money(row.data.amount):'amount unknown')+' · '+(row.checkout_id||row.sale_ref));save();toast('Closed. The note is kept with the payment record.')}
 else toast('This payment record changed in the meantime. Look at it again.');
 nitramMpesaReconPaint();
}
async function nitramMpesaExport(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 let rows;try{rows=(await nitramLedger('pay_list',{limit:5000})).rows}catch(e){return toast('The payment record could not be read')}
 const q=v=>'"'+String(v==null?'':v).replace(/"/g,'""')+'"';
 const head=['Time (Nairobi)','Sale reference','State','Amount KES','Customer (hidden)','CheckoutRequestID','MerchantRequestID','M-Pesa code','Used by receipt','Cashier cancelled','Needs attention','Owner note','Mode','Result code','Result text','Callback said','Callback code','Callback received (Nairobi)','Unclear status answer'];
 const lines=[head.map(q).join(',')].concat(rows.map(r=>{const d=r.data||{};return [nitramNairobi(r.created_at),r.sale_ref,nitramMpesaStates[r.status]||r.status,d.amount,d.phone?nitramMpesaMask(d.phone):'',r.checkout_id||'',d.merchantId||'',d.mpesaReceipt||'',d.receipt||'',d.cashierCancelled?'yes':'',nitramMpesaAttention(r,Date.now())||'',d.resolution?d.resolution.note:'',d.env==='sandbox'?'Sandbox':d.env==='live'?'Live':'',d.resultCode===undefined||d.resultCode===null?'':d.resultCode,d.resultDesc||'',d.callbackSays||'',d.callbackCode===undefined||d.callbackCode===null?'':d.callbackCode,d.callbackAt?nitramNairobi(d.callbackAt):'',d.oddQueryCode?(d.oddQueryCode+' '+(d.oddQueryDesc||'')).trim():''].map(q).join(',')}));
 const blob=new Blob(['﻿'+lines.join('\r\n')],{type:'text/csv'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='nitram-mpesa-payments.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
 logActivity('M-Pesa payment records exported',rows.length+' records');save();
}
function nitramRandomToken(n){const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',out=[],b=new Uint8Array(1);while(out.length<n){crypto.getRandomValues(b);if(b[0]<248)out.push(chars[b[0]%62])}return out.join('')}
function nitramMpesaShowIn(id,text,good){const box=document.getElementById(id);if(!box)return;box.style.display='block';box.style.color=good?'#0a7a3b':'#b42318';box.textContent=text}
function nitramMpesaShow(text,good){nitramMpesaShowIn('mpesaTestMsg',text,good)}
// Makes the two relay passwords, keeps them in protected storage and shows them once, so they can be pasted into Cloudflare.
async function nitramMpesaMakeRelayPasswords(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can change M-Pesa settings');
 if(!window._nitramKeys.relayHost)return nitramMpesaShowIn('mpesaRelayMsg','Enter and save the callback relay address first.',false);
 if(nitramMpesaRelaySaved()&&!confirm('Passwords already exist. Making new ones means you must paste the new ones into Cloudflare too, or the till stops receiving callbacks. Continue?'))return;
 const path=nitramRandomToken(40),poll=nitramRandomToken(40),invoke=nitramInvoke();
 try{await invoke('secret_set',{name:'relay.pathToken',value:path});await invoke('secret_set',{name:'relay.token',value:poll})}catch(e){return nitramMpesaShowIn('mpesaRelayMsg','Could not save the passwords: '+String(e&&e.message||e),false)}
 await nitramMpesaLoadKeys();
 logActivity('M-Pesa callback relay passwords created','Shown once to the Owner');save();
 const box=document.getElementById('mpesaRelayMsg');
 if(box){box.style.display='block';box.style.color='';box.innerHTML='<b>Copy these two passwords now into Cloudflare (Worker, Settings, Variables and Secrets). They are not shown again.</b><br>PATH_TOKEN: <code id="mpesaPwPath"></code><br>POLL_TOKEN: <code id="mpesaPwPoll"></code><br><button class="ghost" onclick="nitramMpesaHidePasswords()">I have copied them</button>';document.getElementById('mpesaPwPath').textContent=path;document.getElementById('mpesaPwPoll').textContent=poll}
}
function nitramMpesaHidePasswords(){const box=document.getElementById('mpesaRelayMsg');if(box){box.innerHTML='';box.style.display='none'}render('settings')}
async function nitramMpesaTestRelay(){
 if(!nitramMpesaRelaySaved())return nitramMpesaShowIn('mpesaRelayMsg','Save the relay address and create the passwords first.',false);
 nitramMpesaShowIn('mpesaRelayMsg','Contacting the relay…',true);
 try{
  const r=await nitramRelayHttp('GET','/status'),j=nitramMpesaParse(r.text);
  if(r.status===200&&j&&j.ok)nitramMpesaShowIn('mpesaRelayMsg','The relay answered and accepted the till password ✓. This does not prove that Safaricom can reach it. That is proved only by a real callback (make a KES 1 test payment).',true);
  else nitramMpesaShowIn('mpesaRelayMsg','The relay did not accept the till password (answer '+r.status+'). Check that POLL_TOKEN in Cloudflare matches.',false);
 }catch(e){nitramMpesaShowIn('mpesaRelayMsg',nitramMpesaConnectionText(e).replace('Safaricom','the relay'),false)}
}
async function nitramMpesaSaveSettings(quiet){
 if(S.activeRole!=='Owner'){toast('Only the Owner can change M-Pesa settings');return false}
 const val=id=>String(document.getElementById(id)?.value??'').trim(),old=S.mpesa||{};
 const m=Object.assign({},old,{enabled:!!document.getElementById('mpesaSetEnabled')?.checked,env:val('mpesaSetEnv')==='sandbox'?'sandbox':'live',type:val('mpesaSetType')==='paybill'?'paybill':'till',till:val('mpesaSetTill').replace(/\s/g,''),shortCode:val('mpesaSetShort').replace(/\s/g,''),requireVerified:!!document.getElementById('mpesaSetRequire')?.checked});
 delete m.key;delete m.secret;delete m.passkey;delete m.callback;
 const typed={};for(const [id,key] of [['mpesaSetKey','key'],['mpesaSetSecret','secret'],['mpesaSetPasskey','passkey']]){const v=val(id);if(v)typed[key]=v}
 let relay=val('mpesaSetRelay').toLowerCase().replace(/^https?:\/\//,'').replace(/\/+$/,'');
 const k=window._nitramKeys,has=n=>k.names.includes(n);
 const problems=[];
 if(m.till&&!/^\d{4,10}$/.test(m.till))problems.push('The Till number must be digits only.');
 if(m.shortCode&&!/^\d{4,10}$/.test(m.shortCode))problems.push('The Safaricom shortcode must be digits only.');
 if(relay&&!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(relay))problems.push('The callback relay address must be a plain host name such as nitram-callbacks.yourname.workers.dev, with no https:// and no slash.');
 if(m.enabled){
  if(!m.till)problems.push('Enter the Till number.');
  if(!typed.key&&!has('mpesa.consumerKey'))problems.push('Enter the Consumer key.');if(!typed.secret&&!has('mpesa.consumerSecret'))problems.push('Enter the Consumer secret.');
  if(!typed.passkey&&!has('mpesa.passkey'))problems.push('Enter the Passkey.');else if(typed.passkey&&typed.passkey.length<16)problems.push('The Passkey looks too short.');
  if(!relay&&!k.relayHost)problems.push('Enter the callback relay address.');
 }
 if(problems.length){toast(problems[0]);const box=document.getElementById('mpesaTestMsg');if(box){box.style.display='block';box.style.color='#b42318';box.textContent=problems.join(' ')}return false}
 const invoke=nitramInvoke();
 if(!invoke&&(Object.keys(typed).length||relay)){toast('The keys can only be saved in the NITRAM desktop app');return false}
 try{
  for(const f of Object.keys(typed))await invoke('secret_set',{name:nitramMpesaKeyNames[f],value:typed[f]});
  if(relay&&relay!==k.relayHost)await invoke('secret_set',{name:'relay.host',value:relay});
 }catch(e){const box=document.getElementById('mpesaTestMsg');if(box){box.style.display='block';box.style.color='#b42318';box.textContent='The keys were not saved: '+String(e&&e.message||e)}toast('The keys were not saved');return false}
 if(!m.shortCode)m.shortCode=m.till;
 S.mpesa=m;window._nitramMpesaToken=null;
 await nitramMpesaLoadKeys();
 logActivity('M-Pesa prompt settings saved',(m.enabled?'on':'off')+' · '+m.env+' · '+(m.type==='paybill'?'Paybill ':'Till ')+m.till+(Object.keys(typed).length?' · keys updated':''));save();
 if(!quiet){render('settings');toast('M-Pesa settings saved')}
 return true;
}
async function nitramMpesaTestKeys(){
 if(!(await nitramMpesaSaveSettings(true)))return;
 const c=nitramMpesaConfig();if(!nitramMpesaKeysSaved())return nitramMpesaShow('Enter the Consumer key and Consumer secret first.',false);
 nitramMpesaShow('Contacting Safaricom…',true);
 try{await nitramMpesaToken(c,true);nitramMpesaShow('Safaricom accepted the Consumer key and secret ✓ (the Till and passkey are checked by the KES 1 test prompt).',true)}catch(e){nitramMpesaShow(String(e.message||e),false)}
}
async function nitramMpesaTestPrompt(){
 if(!(await nitramMpesaSaveSettings(true)))return;
 if(!nitramMpesaConfigured())return nitramMpesaShow('Fill in the Till number, Consumer key, Consumer secret, Passkey and callback relay address first.',false);
 const modal=document.getElementById('modal');modal.style.display='grid';
 const sandbox=nitramMpesaConfig().env!=='live';
 modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa test prompt'+(sandbox?' (Sandbox)':' (Live)')+'</h2>'+(sandbox?'<p class="muted">Sandbox is Safaricom\'s test area and is not meant to move real money. If a prompt still appears on a real phone, cancel it and do not enter an M-Pesa PIN.</p>':'<p class="muted">Sends a prompt for <b>KES 1</b> to the phone number below. The KES 1 goes to this shop\'s Till.</p>')+'<label>Your Safaricom number<input id="mpesaPhone" inputmode="tel" placeholder="07XXXXXXXX" onkeydown="if(event.key===\'Enter\')nitramMpesaSendTest()"></label><div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'settings\')">Cancel</button><button class="btn" onclick="nitramMpesaSendTest()">Send KES 1 prompt</button></div></div>';
 setTimeout(()=>document.getElementById('mpesaPhone')?.focus(),0);
}
async function nitramMpesaSendTest(){
 const phone=nitramMpesaPhone(document.getElementById('mpesaPhone')?.value);
 if(!phone)return toast('Enter your Safaricom number, like 0712345678');
 await nitramMpesaLaunch({id:Date.now(),mode:'test',amount:1,phone,account:'Test',state:'sending',startedAt:Date.now()});
}
// Backup files never carry the Safaricom keys, and a restore keeps the keys saved on this computer.
function nitramBackupState(){const copy=JSON.parse(JSON.stringify(S));if(copy.mpesa){delete copy.mpesa.key;delete copy.mpesa.secret;delete copy.mpesa.passkey;delete copy.mpesa.callback;delete copy.mpesa.keysSaved}return copy}
function nitramKeepMpesaKeys(data){
 if(!data||typeof data!=='object'||!data.mpesa||typeof data.mpesa!=='object')return;
 delete data.mpesa.key;delete data.mpesa.secret;delete data.mpesa.passkey;delete data.mpesa.callback;
 data.mpesa.keysSaved=nitramMpesaKeysSaved();
}
nitramMpesaBoot();
