// ---- M-Pesa prompt (Safaricom Daraja "M-Pesa Express" STK push) ----
// The cashier sends a payment prompt to the customer's phone. The sale only completes after
// Safaricom itself reports the payment as successful. Nothing here marks a payment as paid on
// the cashier's say-so.
// The desktop app reaches Safaricom through the Rust command "mpesa_http", because the browser
// part of the app is not allowed to contact outside websites.
const NITRAM_MPESA_HOSTS={live:'https://api.safaricom.co.ke',sandbox:'https://sandbox.safaricom.co.ke'};
const NITRAM_MPESA_DEFAULT_CALLBACK='https://callback.invalid/pay';
function nitramMpesaConfig(){
 const m=S.mpesa||{},clean=x=>String(x==null?'':x).trim();
 const till=clean(m.till).replace(/\s/g,'');
 return {enabled:!!m.enabled,env:m.env==='sandbox'?'sandbox':'live',type:m.type==='paybill'?'paybill':'till',till,shortCode:clean(m.shortCode).replace(/\s/g,'')||till,key:clean(m.key),secret:clean(m.secret),passkey:clean(m.passkey),callback:clean(m.callback)||NITRAM_MPESA_DEFAULT_CALLBACK,requireVerified:!!m.requireVerified};
}
function nitramMpesaReady(){const c=nitramMpesaConfig();return c.enabled&&/^\d{4,10}$/.test(c.till)&&/^\d{4,10}$/.test(c.shortCode)&&!!c.key&&!!c.secret&&c.passkey.length>=16}
function nitramMpesaBlocks(){const d=S.paymentDetails;return S.payment==='M-Pesa'&&nitramMpesaReady()&&nitramMpesaConfig().requireVerified&&!(d&&d.mode==='stk'&&d.verified)}
function nitramMpesaBase(c){return window.__nitramMpesaBase||NITRAM_MPESA_HOSTS[c.env]}
function nitramMpesaTiming(){return Object.assign({first:10000,every:5000,max:100000,tick:1000,done:800},window.__nitramMpesaTiming||{})}
function nitramMpesaPhone(raw){const d=String(raw||'').replace(/[\s+()-]/g,'');if(/^254[17]\d{8}$/.test(d))return d;if(/^0[17]\d{8}$/.test(d))return '254'+d.slice(1);if(/^[17]\d{8}$/.test(d))return '254'+d;return ''}
function nitramMpesaMask(phone){const local='0'+String(phone||'').slice(3);return local.slice(0,4)+'***'+local.slice(-3)}
function nitramMpesaStamp(date){const e=new Date((date||new Date()).getTime()+3*3600*1000),p=n=>String(n).padStart(2,'0');return String(e.getUTCFullYear())+p(e.getUTCMonth()+1)+p(e.getUTCDate())+p(e.getUTCHours())+p(e.getUTCMinutes())+p(e.getUTCSeconds())}
async function nitramMpesaHttp(method,url,headers,body){
 const invoke=window.__TAURI__?.core?.invoke;
 if(invoke){const r=await invoke('mpesa_http',{method,url,headers:Object.entries(headers||{}),body:body==null?null:body});return {status:Number(r.status),text:String(r.body==null?'':r.body)}}
 const r=await fetch(url,{method,headers,body:body==null?undefined:body});return {status:r.status,text:await r.text()};
}
function nitramMpesaParse(text){try{return JSON.parse(text)}catch{return null}}
function nitramMpesaProblem(r){
 const j=r.json||{},msg=String(j.errorMessage||j.ResponseDescription||j.ResultDesc||'').trim(),code=String(j.errorCode||'');
 if(r.status===401||r.status===403||/access token|credentials/i.test(msg)||/^(404\.001\.03|400\.008\.0[12])$/.test(code))return 'Safaricom did not accept the Consumer key and secret. Check them in Settings, M-Pesa Prompt, and check that Mode (Live or Sandbox) matches where they were created.';
 if(code==='500.001.1001'||/lock subscriber|being processed/i.test(msg))return 'That phone already has an M-Pesa prompt open. Ask the customer to finish it, or wait about a minute, then send again.';
 if(/callback/i.test(msg))return 'Safaricom did not accept the callback address. Check it in Settings, M-Pesa Prompt. Safaricom said: '+msg;
 if(/shortcode|party ?b|passkey|password|timestamp/i.test(msg))return 'Safaricom did not accept the Till or passkey details. Check them in Settings, M-Pesa Prompt. Safaricom said: '+msg;
 return 'Safaricom said: '+(msg||String(r.text||'').slice(0,160)||'no details')+' (code '+(code||r.status)+')';
}
function nitramMpesaConnectionText(e){return 'Could not reach Safaricom. Check that this computer is online, then try again. ('+String(e&&e.message||e).slice(0,160)+')'}
async function nitramMpesaToken(c,force){
 const hold=window._nitramMpesaToken;
 if(!force&&hold&&hold.env===c.env&&hold.expires>Date.now()+30000)return hold.value;
 let auth;try{auth=btoa(c.key+':'+c.secret)}catch{throw new Error('The Consumer key or secret has a character that is not allowed. Re-type them in Settings.')}
 let r;try{r=await nitramMpesaHttp('GET',nitramMpesaBase(c)+'/oauth/v1/generate?grant_type=client_credentials',{Authorization:'Basic '+auth})}catch(e){throw new Error(nitramMpesaConnectionText(e))}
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
function nitramMpesaSecurity(c){const stamp=nitramMpesaStamp();return {BusinessShortCode:c.shortCode,Password:btoa(c.shortCode+c.passkey+stamp),Timestamp:stamp}}
async function nitramMpesaPush(c,amount,phone,account){
 const body=Object.assign(nitramMpesaSecurity(c),{TransactionType:c.type==='paybill'?'CustomerPayBillOnline':'CustomerBuyGoodsOnline',Amount:amount,PartyA:phone,PartyB:c.till,PhoneNumber:phone,CallBackURL:c.callback,AccountReference:account,TransactionDesc:'Payment'});
 const r=await nitramMpesaApi(c,'/mpesa/stkpush/v1/processrequest',body),j=r.json||{};
 if(r.status===200&&String(j.ResponseCode)==='0'&&j.CheckoutRequestID)return {checkoutId:String(j.CheckoutRequestID),merchantId:String(j.MerchantRequestID||'')};
 throw new Error(nitramMpesaProblem(r));
}
// Asks Safaricom how one prompt ended. state: paid | failed | pending | unknown
async function nitramMpesaQuery(c,checkoutId){
 let r;try{r=await nitramMpesaApi(c,'/mpesa/stkpushquery/v1/query',Object.assign(nitramMpesaSecurity(c),{CheckoutRequestID:checkoutId}))}catch(e){return {state:'unknown',detail:String(e.message||e)}}
 const j=r.json||{};
 if(j.ResultCode!==undefined&&j.ResultCode!==null&&String(j.ResultCode)!==''){const code=Number(j.ResultCode);return code===0?{state:'paid'}:{state:'failed',code,desc:String(j.ResultDesc||'')}}
 if(String(j.errorCode||'')==='500.001.1001'||/being processed/i.test(String(j.errorMessage||j.ResultDesc||'')))return {state:'pending'};
 return {state:'unknown',detail:nitramMpesaProblem(r)};
}
function nitramMpesaFailText(q){
 const code=Number(q.code);
 if(code===1032)return ['Customer cancelled','The customer cancelled the prompt on their phone.'];
 if(code===1037)return ['No answer','The prompt timed out. The customer did not enter their PIN in time.'];
 if(code===1)return ['Not enough M-Pesa balance','The customer does not have enough M-Pesa balance.'];
 if(code===2001)return ['Wrong PIN','The customer entered the wrong M-Pesa PIN.'];
 return ['Payment failed',(q.desc||'Safaricom did not complete the payment.')+' (code '+q.code+')'];
}
function nitramMpesaWhole(){const t=Math.round(total()*100)/100;return t>=1&&Number.isInteger(t)?t:0}
// Checks the same things Complete Sale checks, before any money is asked for.
function nitramMpesaSaleProblem(){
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
  actions='<button class="btn gray" onclick="nitramMpesaBack()">'+(run.mode==='test'?'Close':'Back')+'</button>'+(run.state==='timeout'?'<button class="btn" onclick="nitramMpesaCheckNow()">Check again</button>':'')+(run.state==='mismatch'?'':'<button class="btn" onclick="nitramMpesaRetry()">Send again</button>');
 }
 modal.style.display='grid';
 modal.innerHTML='<div class="modalbox" id="mpesaBox"><h2>M-Pesa payment</h2>'+body+'<div class="pay-actions">'+actions+'</div></div>';
}
function nitramMpesaOpen(){
 const modal=document.getElementById('modal'),run=window._nitramMpesaRun;modal.style.display='grid';
 if(run&&run.mode==='sale'&&run.state==='waiting'&&Date.now()-run.startedAt<150000){nitramMpesaPaint(run);nitramMpesaPoll(run,true);return}
 const c=nitramMpesaConfig(),old=S.paymentDetails&&S.paymentDetails.method==='M-Pesa'?S.paymentDetails:{},problem=nitramMpesaSaleProblem(),whole=problem?0:nitramMpesaWhole(),due=Math.round(total()*100)/100;
 if(problem){modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa payment</h2><p class="payment-note">'+escapeScanHtml(problem)+'</p><div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'sale\')">Close</button></div></div>';return}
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
 S.paymentDetails={method:'M-Pesa',phone,status:'pending',reference:'',mode:'stk'};save();
 await nitramMpesaLaunch(run);
}
async function nitramMpesaLaunch(run){
 window._nitramMpesaRun=run;run.state='sending';run.startedAt=Date.now();nitramMpesaPaint(run);
 try{
  const r=await nitramMpesaPush(nitramMpesaConfig(),run.amount,run.phone,run.account);
  if(window._nitramMpesaRun!==run)return;
  run.checkoutId=r.checkoutId;run.merchantId=r.merchantId;run.state='waiting';run.startedAt=Date.now();
  logActivity(run.mode==='test'?'M-Pesa test prompt sent':'M-Pesa prompt sent',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+run.checkoutId);save();
  nitramMpesaPaint(run);nitramMpesaPoll(run,false);
 }catch(e){
  if(window._nitramMpesaRun!==run)return;
  run.state='error';run.title='The prompt could not be sent';run.message=String(e&&e.message||e);
  logActivity('M-Pesa prompt not sent',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+run.message.slice(0,200));save();nitramMpesaPaint(run);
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
    if(last.state==='paid'||last.state==='failed'){nitramMpesaApply(run,last,false);break}
    run.state='timeout';run.title='No answer yet';run.message='The customer has not paid. If they are still trying, press Check again. Otherwise send the prompt again.';nitramMpesaPaint(run);break;
   }
   if(elapsed>=T.first&&Date.now()-lastQuery>=T.every&&!busy){
    busy=true;const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);busy=false;lastQuery=Date.now();
    if(window._nitramMpesaRun!==run||run.state!=='waiting')break;
    if(q.state==='paid'||q.state==='failed'){nitramMpesaApply(run,q,false);break}
   }
  }
 }finally{run.polling=false}
}
function nitramMpesaApply(run,q,manual){
 if(q.state==='paid')return nitramMpesaPaid(run);
 if(q.state==='failed'){
  const [title,message]=nitramMpesaFailText(q);run.state='failed';run.title=title;run.message=message;
  logActivity('M-Pesa prompt not paid',title+' · '+money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||''));save();nitramMpesaPaint(run);return;
 }
 if(manual)toast(q.state==='pending'?'Not paid yet. The customer has not entered their PIN.':'Could not check with Safaricom just now. Try again.');
}
async function nitramMpesaCheckNow(){
 const run=window._nitramMpesaRun;if(!run||!run.checkoutId)return;
 const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);
 if(window._nitramMpesaRun!==run)return;
 if(run.state==='timeout'&&(q.state==='pending'||q.state==='unknown'))return toast(q.state==='pending'?'Still no payment from the customer.':'Could not check with Safaricom just now. Try again.');
 nitramMpesaApply(run,q,true);
}
function nitramMpesaPaid(run){
 if(run.state==='paid'||run.finished)return;
 run.state='paid';
 logActivity(run.mode==='test'?'M-Pesa test payment confirmed by Safaricom':'M-Pesa payment confirmed by Safaricom',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||''));save();
 nitramMpesaPaint(run);
 if(run.mode==='sale')setTimeout(()=>nitramMpesaFinish(run),nitramMpesaTiming().done);
}
function nitramMpesaFinish(run){
 if(window._nitramMpesaRun!==run||run.finished)return;
 const due=Math.round(total()*100)/100;
 if(due!==run.amount){
  run.finished=true;run.state='mismatch';run.title='The sale total changed';
  run.message='Safaricom received '+money(run.amount)+' but the sale now totals '+money(due)+'. Do not complete this sale. Tell the Owner the payment reference '+(run.checkoutId||'')+'.';
  logActivity('M-Pesa payment received but the sale total changed',money(run.amount)+' vs '+money(due)+' · '+(run.checkoutId||''));save();nitramMpesaPaint(run);return;
 }
 run.finished=true;
 S.payment='M-Pesa';
 S.paymentDetails={method:'M-Pesa',phone:run.phone,status:'confirmed',reference:'',mode:'stk',verified:true,checkoutRequestId:run.checkoutId||'',merchantRequestId:run.merchantId||'',verifiedAt:new Date().toISOString()};
 save();window._nitramMpesaRun=null;closeModal();completeSale();
}
async function nitramMpesaCancel(){
 const run=window._nitramMpesaRun;if(!run)return closeModal();
 if(run.state==='waiting'&&run.checkoutId){
  const q=await nitramMpesaQuery(nitramMpesaConfig(),run.checkoutId);
  if(window._nitramMpesaRun!==run)return;
  if(q.state==='paid')return nitramMpesaPaid(run);
  if(q.state==='pending'||q.state==='unknown'){if(!confirm('A prompt may still be open on the customer\'s phone. If they pay after you cancel, the money reaches the Till but not this sale. Cancel anyway?'))return}
 }
 run.state='cancelled';
 logActivity('M-Pesa prompt cancelled by cashier',money(run.amount)+' · '+nitramMpesaMask(run.phone)+' · '+(run.checkoutId||''));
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
 if(!/^\d{4,10}$/.test(c.till))missing.push('Till number');if(!c.key)missing.push('Consumer key');if(!c.secret)missing.push('Consumer secret');if(c.passkey.length<16)missing.push('Passkey');
 if(c.enabled&&!missing.length)return '<div class="security-status"><span class="status-dot"></span><div><b>M-Pesa prompts are ON ('+(c.env==='live'?'Live: real money':'Sandbox: test only')+')</b><p class="muted">The cashier can send a prompt to the customer\'s phone at checkout.</p></div></div>';
 return '<div class="payment-note"><b>M-Pesa prompts are OFF.</b> '+(missing.length?'Still needed: '+missing.join(', ')+'.':'Turn the switch on and save.')+' Until then, M-Pesa sales are recorded by hand.</div>';
}
function nitramMpesaSettingsPanel(){
 if(S.activeRole!=='Owner')return '<section class="panel"><div class="payment-note">Only the Owner can change the M-Pesa prompt settings.</div></section>';
 const m=S.mpesa||{},c=nitramMpesaConfig(),saved=x=>x?'Saved. Leave blank to keep it':'';
 return '<section class="panel"><div class="section-heading"><div><h3>M-Pesa prompt (Safaricom Daraja)</h3><p class="muted">Sends a payment prompt to the customer\'s phone. The sale completes only when Safaricom confirms it.</p></div><span class="settings-icon">📲</span></div><p class="muted">Each shop uses its own Till and its own Safaricom keys. Needs internet at the till.</p>'
  +nitramMpesaStatusLine()
  +'<div class="preference-row"><div><b>Use M-Pesa prompts at checkout</b><p class="muted">When off, M-Pesa sales are recorded by hand as before.</p></div><label class="switch"><input id="mpesaSetEnabled" type="checkbox" '+(c.enabled?'checked':'')+'><span></span></label></div>'
  +'<div class="formgrid" style="margin-top:12px">'
  +'<label>Mode<select id="mpesaSetEnv"><option value="live" '+(c.env==='live'?'selected':'')+'>Live (real money)</option><option value="sandbox" '+(c.env==='sandbox'?'selected':'')+'>Sandbox (Safaricom test only)</option></select></label>'
  +'<label>Account type<select id="mpesaSetType"><option value="till" '+(c.type==='till'?'selected':'')+'>Buy Goods (Till number)</option><option value="paybill" '+(c.type==='paybill'?'selected':'')+'>Paybill</option></select></label>'
  +'<label>Till number (or Paybill number)<input id="mpesaSetTill" inputmode="numeric" value="'+escapeScanHtml(m.till||'')+'" placeholder="The number customers pay"></label>'
  +'<label>Safaricom shortcode (store / head-office number)<input id="mpesaSetShort" inputmode="numeric" value="'+escapeScanHtml(m.shortCode||'')+'" placeholder="Leave blank if Safaricom gave you only the Till number"></label>'
  +'<label>Consumer key<input id="mpesaSetKey" type="password" autocomplete="off" placeholder="'+saved(m.key)+'"></label>'
  +'<label>Consumer secret<input id="mpesaSetSecret" type="password" autocomplete="off" placeholder="'+saved(m.secret)+'"></label>'
  +'<label>Passkey<input id="mpesaSetPasskey" type="password" autocomplete="off" placeholder="'+saved(m.passkey)+'"></label>'
  +'<label>Callback address (https)<input id="mpesaSetCallback" value="'+escapeScanHtml(m.callback||'')+'" placeholder="'+escapeScanHtml(NITRAM_MPESA_DEFAULT_CALLBACK)+'"><small>Safaricom needs an address to report to. This app checks payment status itself, so you can leave it as it is.</small></label>'
  +'</div>'
  +'<div class="preference-row"><div><b>Only allow M-Pesa payments that Safaricom confirmed</b><p class="muted">Hides the manual M-Pesa option, so a cashier cannot record an M-Pesa sale that Safaricom did not confirm. If the internet is down, M-Pesa sales cannot be made.</p></div><label class="switch"><input id="mpesaSetRequire" type="checkbox" '+(c.requireVerified?'checked':'')+'><span></span></label></div>'
  +'<div class="settings-actions"><button class="btn" onclick="nitramMpesaSaveSettings()">Save M-Pesa Settings</button><button class="ghost" onclick="nitramMpesaTestKeys()">Test the keys</button><button class="ghost" onclick="nitramMpesaTestPrompt()">Send a KES 1 test prompt</button></div>'
  +'<div id="mpesaTestMsg" class="payment-note" style="display:none;margin-top:12px"></div>'
  +'<p class="muted" style="margin-top:12px">The keys are stored only on this computer and are left out of backup files. Never share them. A restored backup keeps the keys already saved here.</p></section>';
}
function nitramMpesaSaveSettings(quiet){
 if(S.activeRole!=='Owner'){toast('Only the Owner can change M-Pesa settings');return false}
 const val=id=>String(document.getElementById(id)?.value??'').trim(),old=S.mpesa||{};
 const m=Object.assign({},old,{enabled:!!document.getElementById('mpesaSetEnabled')?.checked,env:val('mpesaSetEnv')==='sandbox'?'sandbox':'live',type:val('mpesaSetType')==='paybill'?'paybill':'till',till:val('mpesaSetTill').replace(/\s/g,''),shortCode:val('mpesaSetShort').replace(/\s/g,''),callback:val('mpesaSetCallback'),requireVerified:!!document.getElementById('mpesaSetRequire')?.checked});
 for(const [id,key] of [['mpesaSetKey','key'],['mpesaSetSecret','secret'],['mpesaSetPasskey','passkey']]){const v=val(id);if(v)m[key]=v}
 const problems=[];
 if(m.till&&!/^\d{4,10}$/.test(m.till))problems.push('The Till number must be digits only.');
 if(m.shortCode&&!/^\d{4,10}$/.test(m.shortCode))problems.push('The Safaricom shortcode must be digits only.');
 if(m.callback&&!/^https:\/\/[^\s]+$/i.test(m.callback))problems.push('The callback address must start with https://');
 if(m.enabled){
  if(!m.till)problems.push('Enter the Till number.');if(!m.key)problems.push('Enter the Consumer key.');if(!m.secret)problems.push('Enter the Consumer secret.');if(!m.passkey||m.passkey.length<16)problems.push('Enter the Passkey.');
 }
 if(problems.length){toast(problems[0]);const box=document.getElementById('mpesaTestMsg');if(box){box.style.display='block';box.textContent=problems.join(' ')}return false}
 if(!m.shortCode)m.shortCode=m.till;
 S.mpesa=m;window._nitramMpesaToken=null;
 logActivity('M-Pesa prompt settings saved',(m.enabled?'on':'off')+' · '+m.env+' · '+(m.type==='paybill'?'Paybill ':'Till ')+m.till);save();
 if(!quiet){render('settings');toast('M-Pesa settings saved')}
 return true;
}
function nitramMpesaShow(text,good){const box=document.getElementById('mpesaTestMsg');if(!box)return;box.style.display='block';box.style.color=good?'#0a7a3b':'#b42318';box.textContent=text}
async function nitramMpesaTestKeys(){
 if(!nitramMpesaSaveSettings(true))return;
 const c=nitramMpesaConfig();if(!c.key||!c.secret)return nitramMpesaShow('Enter the Consumer key and Consumer secret first.',false);
 nitramMpesaShow('Contacting Safaricom…',true);
 try{await nitramMpesaToken(c,true);nitramMpesaShow('Safaricom accepted the Consumer key and secret ✓ (the Till and passkey are checked by the KES 1 test prompt).',true)}catch(e){nitramMpesaShow(String(e.message||e),false)}
}
function nitramMpesaTestPrompt(){
 if(!nitramMpesaSaveSettings(true))return;
 if(!nitramMpesaReady())return nitramMpesaShow('Turn the switch on and fill in the Till number, Consumer key, Consumer secret and Passkey first.',false);
 const modal=document.getElementById('modal');modal.style.display='grid';
 modal.innerHTML='<div class="modalbox" id="mpesaStart"><h2>M-Pesa test prompt</h2><p class="muted">Sends a prompt for <b>KES 1</b> to the phone number below. The KES 1 goes to this shop\'s Till.</p><label>Your Safaricom number<input id="mpesaPhone" inputmode="tel" placeholder="07XXXXXXXX" onkeydown="if(event.key===\'Enter\')nitramMpesaSendTest()"></label><div class="pay-actions"><button class="btn gray" onclick="closeModal();render(\'settings\')">Cancel</button><button class="btn" onclick="nitramMpesaSendTest()">Send KES 1 prompt</button></div></div>';
 setTimeout(()=>document.getElementById('mpesaPhone')?.focus(),0);
}
async function nitramMpesaSendTest(){
 const phone=nitramMpesaPhone(document.getElementById('mpesaPhone')?.value);
 if(!phone)return toast('Enter your Safaricom number, like 0712345678');
 await nitramMpesaLaunch({id:Date.now(),mode:'test',amount:1,phone,account:'Test',state:'sending',startedAt:Date.now()});
}
// Backup files never carry the Safaricom keys; a restore keeps the keys already saved on this computer.
function nitramBackupState(){const copy=JSON.parse(JSON.stringify(S));if(copy.mpesa){delete copy.mpesa.key;delete copy.mpesa.secret;delete copy.mpesa.passkey}return copy}
function nitramKeepMpesaKeys(data){if(S.mpesa&&data&&typeof data==='object'&&data.mpesa&&typeof data.mpesa==='object'){for(const k of ['key','secret','passkey'])if(!data.mpesa[k]&&S.mpesa[k])data.mpesa[k]=S.mpesa[k]}}
