// ---- Recovery backup of the payment and KRA records ----
// The business backup (Settings, Data) holds products, sales, shifts. It does NOT hold the payment and
// KRA records, on purpose: restoring an old business backup must never roll those back.
// This is the separate, Owner-only backup for THOSE records, so they survive the loss of this computer.
//
//  * The file is encrypted with the Owner's passphrase (AES-256-GCM, key made by PBKDF2-SHA256, 600 000 rounds).
//    The passphrase is not stored anywhere. Without it the file cannot be read, by anyone, including NITRAM.
//  * No password, key or secret of Safaricom or KRA is in it. Those live only in Windows protected storage.
//  * Reading the file back is a MERGE (see ledger.sql, rec_import_*): it adds what is missing and moves records
//    forward. It never deletes, never lowers an invoice counter, never replaces an accepted invoice, and hands
//    anything it cannot merge back to the Owner instead of dropping it.
//  * The whole file is read, decrypted and checked BEFORE anything is changed.
const NITRAM_REC_MAGIC='NITRAM-RECOVERY-1';
const NITRAM_REC_ITER=600000;
const nitramRecTables=[
 {t:'docs',exp:'rec_export_docs',imp:'rec_import_docs',size:100,key:r=>r.id},
 {t:'fevents',exp:'rec_export_fevents',imp:'rec_import_fevents',size:200,key:r=>r.seq},
 {t:'pay',exp:'rec_export_pay',imp:'rec_import_pay',size:100,key:r=>r.id},
 {t:'pevents',exp:'rec_export_pevents',imp:'rec_import_pevents',size:200,key:r=>r.seq},
 {t:'cb',exp:'rec_export_cb',imp:'rec_import_cb',size:100,key:r=>r.id},
 {t:'kv',exp:'rec_export_kv',imp:'rec_import_kv',size:100,key:r=>r.key}
];
const nitramRecNames={docs:'KRA invoices and credit notes',fevents:'KRA history entries',pay:'M-Pesa payments',pevents:'M-Pesa history entries',cb:'Safaricom callbacks',kv:'item codes and KRA settings',counters:'invoice counters'};
const nitramRecText=new TextEncoder(),nitramRecDecoder=new TextDecoder();
function nitramRecE(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function nitramRecB64(u8){let s='';for(let i=0;i<u8.length;i+=0x8000)s+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));return btoa(s)}
function nitramRecUnB64(t){const s=atob(t),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u}
async function nitramRecHex(text){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',nitramRecText.encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('')}
function nitramRecCrypto(){if(!window.crypto||!crypto.subtle)throw new Error('This computer\'s browser part cannot encrypt files, so no recovery file can be made or read here.');return crypto.subtle}
async function nitramRecDerive(pass,salt,iter){
 const sub=nitramRecCrypto(),base=await sub.importKey('raw',nitramRecText.encode(String(pass).normalize('NFKC')),'PBKDF2',false,['deriveKey']);
 return sub.deriveKey({name:'PBKDF2',salt,iterations:iter,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function nitramRecSeal(key,aad,obj){
 const iv=crypto.getRandomValues(new Uint8Array(12)),ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:nitramRecText.encode(aad)},key,nitramRecText.encode(JSON.stringify(obj))));
 const out=new Uint8Array(12+ct.length);out.set(iv);out.set(ct,12);return nitramRecB64(out);
}
async function nitramRecUnseal(key,aad,line){
 const raw=nitramRecUnB64(line);
 return JSON.parse(nitramRecDecoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.subarray(0,12),additionalData:nitramRecText.encode(aad)},key,raw.subarray(12))));
}
function nitramRecCheckPassphrase(p){
 p=String(p||'');
 if(p.length<10)return 'The passphrase must be at least 10 characters. A few words together are easiest to remember.';
 if(/^(.)\1+$/.test(p))return 'That passphrase is too easy to guess.';
 return '';
}

// Writes the whole ledger into one encrypted text. Returns {text,counts}.
async function nitramRecBuild(pass,say){
 const salt=crypto.getRandomValues(new Uint8Array(16)),header={v:1,app:'nitram',kdf:'PBKDF2-SHA256',iter:NITRAM_REC_ITER,salt:nitramRecB64(salt),created:new Date().toISOString()};
 const headerLine=JSON.stringify(header),hh=await nitramRecHex(headerLine);
 say&&say('Preparing the key (a few seconds)…');
 const key=await nitramRecDerive(pass,salt,header.iter),lines=[NITRAM_REC_MAGIC,headerLine],counts={};let n=0;
 for(const t of nitramRecTables){
  let after=null,total=0;
  for(;;){
   const args={limit:t.size};if(after!==null)args.after=after;
   const page=(await nitramLedger(t.exp,args)).rows;
   if(page.length){lines.push(await nitramRecSeal(key,'rec|'+n+'|'+hh,{t:t.t,rows:page}));n++;total+=page.length}
   if(page.length<t.size)break;
   after=t.key(page[page.length-1]);
  }
  counts[t.t]=total;say&&say('Copied '+nitramRecNames[t.t]+': '+total);
 }
 // The counters go last, so that no invoice number in the file is at or above its counter.
 const counters=(await nitramLedger('rec_export_counters',{})).rows;
 lines.push(await nitramRecSeal(key,'rec|'+n+'|'+hh,{t:'counters',rows:counters}));n++;counts.counters=counters.length;
 lines.push(await nitramRecSeal(key,'rec|'+n+'|'+hh,{end:true,chunks:n,counts}));
 return {text:lines.join('\n')+'\n',counts,header};
}

// Opens and checks a recovery file completely. Nothing is changed. Throws an Error with words the Owner can use.
async function nitramRecRead(text,pass){
 const lines=String(text||'').replace(/\r/g,'').split('\n').filter(x=>x.length);
 if(lines[0]!==NITRAM_REC_MAGIC)throw new Error('This is not a NITRAM recovery file.');
 let header;try{header=JSON.parse(lines[1])}catch(e){throw new Error('The file is damaged: its first lines cannot be read.')}
 if(!header||header.v!==1||header.kdf!=='PBKDF2-SHA256'||!(header.iter>=100000&&header.iter<=5000000)||typeof header.salt!=='string')throw new Error('This recovery file was made by a different version of NITRAM and cannot be read here.');
 const hh=await nitramRecHex(lines[1]),key=await nitramRecDerive(pass,nitramRecUnB64(header.salt),header.iter),body=lines.slice(2);
 if(!body.length)throw new Error('The file is incomplete: it has no records in it.');
 const data=[];let footer=null;
 for(let i=0;i<body.length;i++){
  let obj;
  try{obj=await nitramRecUnseal(key,'rec|'+i+'|'+hh,body[i])}
  catch(e){throw new Error(i===0?'The passphrase is wrong, or the file is damaged.':'The file is damaged or has been changed: piece '+(i+1)+' does not check out. Do not use it.')}
  if(obj&&obj.end===true){if(i!==body.length-1)throw new Error('The file is damaged: there is more after its end.');footer=obj}
  else data.push(obj);
 }
 if(!footer)throw new Error('The file is incomplete: its end is missing. It may not have finished copying. Do not use it.');
 if(footer.chunks!==data.length)throw new Error('The file is incomplete: pieces are missing. Do not use it.');
 const seen={};for(const c of data){if(!c||typeof c.t!=='string'||!Array.isArray(c.rows))throw new Error('The file is damaged: a piece has the wrong shape.');seen[c.t]=(seen[c.t]||0)+c.rows.length}
 for(const k of Object.keys(footer.counts||{}))if((seen[k]||0)!==footer.counts[k])throw new Error('The file is incomplete: the number of '+(nitramRecNames[k]||k)+' does not match. Do not use it.');
 return {header,data,counts:footer.counts};
}

// Sends rows to one merge operation in pieces small enough for the database call.
async function nitramRecSend(op,rows,collect){
 let batch=[],size=0;
 const flush=async()=>{if(!batch.length)return;const r=await nitramLedger(op,{rows:batch});collect&&collect(r);batch=[];size=0};
 for(const row of rows){
  const len=JSON.stringify(row).length+1;
  if(len>150000)throw new Error('One record in the file is too large to be restored.');
  if(batch.length&&(size+len>150000||batch.length>=100))await flush();
  batch.push(row);size+=len;
 }
 await flush();
}
function nitramRecRecords(s){return (s.docs||0)+(s.fiscal_events||0)+(s.payments||0)+(s.payment_events||0)}

// Merges a checked file into this computer's records. Returns a plain summary.
async function nitramRecApply(parsed,say){
 const before=await nitramLedger('rec_summary',{}),parked={docs:[],pay:[],skipped:[]};let unattached=0;
 const rowsOf=t=>parsed.data.filter(c=>c.t===t).flatMap(c=>c.rows);
 for(const t of nitramRecTables.concat([{t:'counters',imp:'rec_import_counters'}])){
  say&&say('Merging '+nitramRecNames[t.t]+'…');
  await nitramRecSend(t.imp,rowsOf(t.t),r=>{
   if(t.t==='docs')parked.docs.push(...(r.conflicts||[]));
   if(t.t==='pay')parked.pay.push(...(r.conflicts||[]));
   if(t.t==='kv')parked.skipped.push(...(r.skipped||[]));
   if(t.t==='fevents'||t.t==='pevents')unattached+=Number(r.unattached)||0;
  });
 }
 const fin=await nitramLedger('rec_import_finish',{}),after=await nitramLedger('rec_summary',{});
 const aside=parked.docs.length+parked.pay.length+parked.skipped.length;
 if(aside){
  // Whatever could not be merged is kept, in pieces the database accepts, and travels with every later recovery backup.
  const stamp=new Date().toISOString();let part=[],len=0,idx=0;
  const items=[...parked.docs.map(v=>({kind:'invoice',v})),...parked.pay.map(v=>({kind:'payment',v})),...parked.skipped.map(v=>({kind:'setting',v}))];
  const put=async()=>{if(!part.length)return;await nitramLedger('kv_set',{key:'parked:'+stamp+':'+(++idx),value:{at:stamp,from:parsed.header.created,items:part}});part=[];len=0};
  for(const it of items){const l=JSON.stringify(it).length+1;if(part.length&&len+l>100000)await put();part.push(it);len+=l}
  await put();
 }
 await nitramLedger('kv_set',{key:'recovery:restored:'+new Date().toISOString(),value:{from:parsed.header.created,addedInvoices:after.docs-before.docs,addedPayments:after.payments-before.payments,parked:aside}});
 return {before,after,counters:fin.counters,parked:aside,unattached,
  added:{docs:after.docs-before.docs,payments:after.payments-before.payments,events:(after.fiscal_events-before.fiscal_events)+(after.payment_events-before.payment_events)}};
}

// ---- screens ----
function nitramRecDialog(title,html){
 let d=document.getElementById('recDlg');
 if(!d){d=document.createElement('div');d.id='recDlg';d.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,.55);display:grid;place-items:center;z-index:99998;padding:16px';document.body.appendChild(d)}
 d.innerHTML='<div style="background:#fff;color:#111;border-radius:12px;padding:22px;max-width:620px;width:100%;max-height:90vh;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,.35)"><h2 style="margin:0 0 10px">'+nitramRecE(title)+'</h2><div id="recDlgBody">'+html+'</div></div>';
}
function nitramRecDialogOff(){const d=document.getElementById('recDlg');if(d)d.remove()}
function nitramRecBody(html){const b=document.getElementById('recDlgBody');if(b)b.innerHTML=html}
function nitramRecSay(text){const b=document.getElementById('recSay');if(b)b.textContent=text}
const nitramRecInput='style="width:100%;padding:9px;margin:4px 0 10px;box-sizing:border-box"';

function nitramRecOpen(mode){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 if(mode==='create'){
  nitramRecDialog('Create a recovery backup','<p style="line-height:1.5">This file holds your <b>KRA invoices, credit notes, M-Pesa payments and invoice counters</b>. It is separate from the business backup. It is locked with a passphrase you choose. It holds no Safaricom or KRA password or key.</p>'
   +'<label>Passphrase (at least 10 characters)<input id="recPass1" type="password" autocomplete="off" '+nitramRecInput+'></label><label>Type it again<input id="recPass2" type="password" autocomplete="off" '+nitramRecInput+'></label>'
   +'<label style="display:block;margin:6px 0 12px"><input id="recOk" type="checkbox"> I have written the passphrase down somewhere safe. NITRAM cannot recover it, and without it the file is useless.</label>'
   +'<div id="recSay" class="muted" style="min-height:20px;white-space:pre-wrap"></div><div style="text-align:right;margin-top:12px"><button class="ghost" onclick="nitramRecDialogOff()">Cancel</button> <button class="btn" id="recGo" onclick="nitramRecDoCreate()">Create the file</button></div>');
 }else{
  const restore=mode==='restore';
  nitramRecDialog(restore?'Restore from a recovery backup':'Check a recovery file','<p style="line-height:1.5">'+(restore?'The file is first read and checked completely; nothing here changes until you confirm. Restoring <b>only adds and moves records forward</b>: it never deletes a record, never lowers an invoice counter and never changes an accepted invoice.':'This only reads the file and tells you what is in it. Nothing is changed.')+'</p>'
   +'<label>The recovery file<input id="recFile" type="file" accept=".nitramrec,.txt,text/plain" '+nitramRecInput+'></label><label>Passphrase<input id="recPass1" type="password" autocomplete="off" '+nitramRecInput+'></label>'
   +'<div id="recSay" class="muted" style="min-height:20px;white-space:pre-wrap"></div><div style="text-align:right;margin-top:12px"><button class="ghost" onclick="nitramRecDialogOff()">Close</button> <button class="btn" id="recGo" onclick="nitramRecDoRead(\''+mode+'\')">Read and check the file</button></div>');
 }
}
async function nitramRecDoCreate(){
 const p1=document.getElementById('recPass1').value,p2=document.getElementById('recPass2').value,bad=nitramRecCheckPassphrase(p1);
 if(bad)return nitramRecSay(bad);
 if(p1!==p2)return nitramRecSay('The two passphrases are not the same.');
 if(!document.getElementById('recOk').checked)return nitramRecSay('Please tick the box to confirm you wrote the passphrase down.');
 const go=document.getElementById('recGo');go.disabled=true;
 try{
  const built=await nitramRecBuild(p1,nitramRecSay);
  nitramRecSay('Checking the file by reading it back…');
  const back=await nitramRecRead(built.text,p1);
  for(const k of Object.keys(built.counts))if(back.counts[k]!==built.counts[k])throw new Error('The file did not read back correctly, so it was not saved.');
  const stamp=new Date(),name='Nitram_Recovery_'+stamp.toISOString().slice(0,10)+'_'+stamp.toISOString().slice(11,16).replace(':','')+'.nitramrec',sum=await nitramLedger('rec_summary',{});
  const blob=new Blob([built.text],{type:'text/plain'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  await nitramLedger('kv_set',{key:'recovery:last',value:{at:stamp.toISOString(),file:name,records:nitramRecRecords(sum),counts:built.counts,bytes:built.text.length}});
  logActivity('Recovery backup created',name+' · '+built.counts.docs+' invoices · '+built.counts.pay+' payments');save();
  nitramRecBody('<p style="line-height:1.5"><b>Done.</b> The file <b>'+nitramRecE(name)+'</b> was saved to your Downloads folder and checked by reading it back.</p><ul style="line-height:1.6"><li>'+built.counts.docs+' KRA invoices and credit notes</li><li>'+built.counts.pay+' M-Pesa payments</li><li>'+(built.counts.fevents+built.counts.pevents)+' history entries</li></ul><p><b>Now copy it away from this computer</b> (a USB drive, another computer, a cloud folder you trust). A backup that sits only on this computer is lost with it. Keep the passphrase separately.</p><div style="text-align:right"><button class="btn" onclick="nitramRecDialogOff();nitramRecPaint()">OK</button></div>');
 }catch(e){nitramRecSay('Not saved: '+(e&&e.message||e));go.disabled=false}
}
async function nitramRecDoRead(mode){
 const file=document.getElementById('recFile').files[0],pass=document.getElementById('recPass1').value;
 if(!file)return nitramRecSay('Choose the recovery file first.');
 if(!pass)return nitramRecSay('Type the passphrase.');
 const go=document.getElementById('recGo');go.disabled=true;nitramRecSay('Reading and checking the whole file…');
 try{
  const parsed=await nitramRecRead(await file.text(),pass),c=parsed.counts,when=nitramNairobi(parsed.header.created);
  window._nitramRecParsed=parsed;
  const list='<ul style="line-height:1.6"><li>Made on: <b>'+nitramRecE(when)+'</b> (Nairobi time)</li><li>'+c.docs+' KRA invoices and credit notes</li><li>'+c.pay+' M-Pesa payments</li><li>'+(c.fevents+c.pevents+c.cb)+' history entries and callbacks</li></ul>';
  if(mode==='check'){nitramRecBody('<p><b>The file is complete and the passphrase is right.</b></p>'+list+'<div style="text-align:right"><button class="btn" onclick="nitramRecDialogOff()">OK</button></div>');window._nitramRecParsed=null;return}
  nitramRecBody('<p><b>The file is complete and the passphrase is right.</b></p>'+list+'<p style="line-height:1.5">Merging adds what this computer does not have yet and moves older records forward. Nothing here will be deleted, no invoice counter will go down, and no accepted invoice will change.</p><div id="recSay" class="muted" style="min-height:20px;white-space:pre-wrap"></div><div style="text-align:right;margin-top:12px"><button class="ghost" onclick="window._nitramRecParsed=null;nitramRecDialogOff()">Cancel</button> <button class="btn" id="recGo" onclick="nitramRecDoApply()">Merge into this computer</button></div>');
 }catch(e){nitramRecSay(e&&e.message||String(e));go.disabled=false}
}
async function nitramRecDoApply(){
 const parsed=window._nitramRecParsed;if(!parsed)return;
 const go=document.getElementById('recGo');go.disabled=true;
 try{
  const r=await nitramRecApply(parsed,nitramRecSay);window._nitramRecParsed=null;
  const cfg=typeof nitramEtimsConfig==='function'?nitramEtimsConfig():{env:'sandbox',bhfId:'00'},mine=(r.counters||[]).find(x=>x.env===cfg.env&&x.bhf===cfg.bhfId);
  logActivity('Recovery backup merged','file of '+parsed.header.created+' · +'+r.added.docs+' invoices · +'+r.added.payments+' payments · '+r.parked+' kept aside');save();
  nitramRecBody('<p><b>Done. Nothing was deleted.</b></p><ul style="line-height:1.6"><li>'+r.added.docs+' KRA invoices added</li><li>'+r.added.payments+' M-Pesa payments added</li><li>'+r.added.events+' history entries added</li>'+(r.parked?'<li style="color:#b42318"><b>'+r.parked+' records conflicted with records already here and were kept aside, not overwritten.</b> They are listed in Settings, Data.</li>':'')+'</ul>'
   +(mine?'<p style="line-height:1.5"><b>Next KRA invoice number on this computer: '+mine.next+'.</b> If invoices were made after this backup was created, KRA already has numbers at or above this. Look up KRA\'s latest invoice number and use <i>Raise the next invoice number</i> in Settings, Data, before selling.</p>':'')
   +'<p style="line-height:1.5">KRA\'s device key and the Safaricom keys are not in recovery files. Enter the Safaricom keys again, and for KRA set the device up again (if KRA says it is already installed, ask KRA to reset the device).</p><div style="text-align:right"><button class="btn" onclick="nitramRecDialogOff();nitramRecPaint()">OK</button></div>');
 }catch(e){nitramRecSay('Stopped: '+(e&&e.message||e)+' Nothing was deleted. Records merged before this step stay, and you can run the restore again safely.');go.disabled=false}
}

// The raise-only control for the next invoice number.
async function nitramRecRaise(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 const cfg=typeof nitramEtimsConfig==='function'?nitramEtimsConfig():{env:'sandbox',bhfId:'00'},cur=(await nitramLedger('rec_summary',{})).counters.find(x=>x.env===cfg.env&&x.bhf===cfg.bhfId);
 const now=cur?cur.next:Math.max(1,Number(S.etims&&S.etims.startNo)||1);
 const raw=prompt('The next KRA invoice number is '+now+'.\n\nType a HIGHER number, for example one more than the last invoice number KRA shows for this branch.\nThis can only go up and can never be lowered again.');
 if(raw===null)return;
 const to=Number(String(raw).trim());
 if(!Number.isInteger(to)||to<=now)return toast('Type a whole number higher than '+now);
 if(to>now+1000000)return toast('That is more than a million higher. Check the number.');
 const r=await nitramLedger('kra_counter_raise',{env:cfg.env,bhf:cfg.bhfId,to});
 logActivity('KRA invoice number raised',cfg.env+' · branch '+cfg.bhfId+' · '+now+' → '+r.next);save();
 toast('The next invoice number is now '+r.next);nitramRecPaint();
}

async function nitramRecParkedDownload(){
 if(S.activeRole!=='Owner')return;
 const rows=(await nitramLedger('kv_list',{prefix:'parked:'})).rows;
 const blob=new Blob([JSON.stringify(rows,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='Nitram_records_kept_aside_'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}

// The Owner's panel in Settings, Data. Filled in after the page is drawn.
function nitramRecoveryPanel(){
 if(S.activeRole!=='Owner')return '';
 setTimeout(nitramRecPaint,0);
 return '<div id="recPanel" class="card" style="margin-top:18px;padding:16px"><h3 style="margin:0 0 6px">Payment and tax records: recovery backup</h3>'
  +'<p class="muted" style="line-height:1.5">KRA invoices, credit notes, M-Pesa payments and invoice counters are kept apart from the business backup above, so restoring an old business backup can never roll them back. If this computer is lost, only a recovery backup can bring them back. Make one regularly and keep it somewhere else.</p>'
  +'<div id="recStatus" class="muted">Reading…</div>'
  +'<div class="data-actions" style="margin-top:10px"><button class="btn" onclick="nitramRecOpen(\'create\')">Create recovery backup…</button><button class="ghost" onclick="nitramRecOpen(\'restore\')">Restore from a recovery backup…</button><button class="ghost" onclick="nitramRecOpen(\'check\')">Check a recovery file…</button></div>'
  +'<div id="recCounter" style="margin-top:12px"></div><div id="recParked" style="margin-top:8px"></div></div>';
}
async function nitramRecPaint(){
 const box=document.getElementById('recStatus');if(!box||S.activeRole!=='Owner')return;
 try{
  const sum=await nitramLedger('rec_summary',{}),last=(await nitramLedger('kv_get',{key:'recovery:last'})).value,now=nitramRecRecords(sum);
  let text,warn=false;
  if(!last){text=now?'No recovery backup has been made on this computer, and it holds '+sum.docs+' KRA invoices and '+sum.payments+' payments. Make one now.':'Nothing to protect yet: no KRA invoices or payments have been recorded.';warn=!!now}
  else{
   const since=Math.max(0,now-(Number(last.records)||0)),days=(Date.now()-Date.parse(last.at))/86400000;
   text='Last recovery backup: '+nitramRecE(nitramNairobi(last.at))+' ('+nitramRecE(last.file||'')+'). '+since+' records have been added since.';
   if(days>7||since>=100){text+=' It is getting old: make a new one.';warn=true}
  }
  box.style.color=warn?'#b42318':'';box.innerHTML=text;
  const cfg=typeof nitramEtimsConfig==='function'?nitramEtimsConfig():{env:'sandbox',bhfId:'00'},cur=sum.counters.find(x=>x.env===cfg.env&&x.bhf===cfg.bhfId),c=document.getElementById('recCounter');
  if(c)c.innerHTML='Next KRA invoice number ('+nitramRecE(cfg.env)+', branch '+nitramRecE(cfg.bhfId)+'): <b>'+(cur?cur.next:'none used yet')+'</b> <button class="ghost" onclick="nitramRecRaise()">Raise the next invoice number…</button> <span class="muted">(it can only go up)</span>';
  const parked=(await nitramLedger('kv_list',{prefix:'parked:'})).rows,p=document.getElementById('recParked');
  if(p)p.innerHTML=parked.length?'<span style="color:#b42318"><b>Records kept aside by a restore: '+parked.reduce((n,r)=>n+((r.value&&r.value.items)||[]).length,0)+'.</b> They conflicted with records already here and were not overwritten.</span> <button class="ghost" onclick="nitramRecParkedDownload()">Download them</button>':'';
 }catch(e){box.textContent='The recovery status could not be read.'}
}

// ---- business backup and reset can never remove a sale that KRA or Safaricom already know about ----
function nitramRecProtectedSales(){
 return (S.sales||[]).filter(s=>s&&typeof s==='object'&&((s.etims&&typeof s.etims==='object'&&s.etims.status==='accepted')||(Array.isArray(s.creditNotes)&&s.creditNotes.length>0)||(s.paymentDetails&&s.paymentDetails.verified&&s.paymentDetails.checkoutRequestId)));
}
// Called by Restore Backup. Changes `data` (what will be saved) so that nothing fiscal is lost, then asks the Owner.
async function nitramRestoreConfirm(data){
 const keep=nitramRecProtectedSales(),inFile=new Map();
 (data.sales||[]).forEach((x,i)=>{if(x&&x.id!=null)inFile.set(String(x.id),i)});
 let kept=0,newer=0;
 for(const c of keep){
  const at=inFile.get(String(c.id));
  if(at===undefined){
   const t=Number(c.timestamp)||0;let i=data.sales.findIndex(x=>(Number(x&&x.timestamp)||0)<t);if(i<0)i=data.sales.length;
   data.sales.splice(i,0,c);kept++;
   for(const [k,v] of inFile)if(v>=i)inFile.set(k,v+1);
   inFile.set(String(c.id),i);
  }else{
   const b=data.sales[at];
   if((c.creditNotes||[]).length>((b&&b.creditNotes)||[]).length||(c.etims&&!(b&&b.etims))){data.sales[at]=c;newer++}
  }
 }
 // Local receipt numbers never go back, so no number is used twice.
 data.nextReceipt=Math.max(Number(data.nextReceipt)||1,Number(S.nextReceipt)||1);
 const msg='Replace the business data with this backup?\n\nProducts, stock, shifts and other business records will be replaced.'
  +'\n\nKRA invoices and M-Pesa payment records are kept separately and are NOT changed by this restore.'
  +(kept||newer?'\n\n'+(kept+newer)+' sale(s) already sent to KRA or paid by M-Pesa are NOT in this file. They are kept, so a fiscalised sale is never lost.'+(kept?' Stock numbers come from the file, so count the stock afterwards.':''):'')
  +'\n\nExport your current data first if you are not sure.';
 return confirm(msg);
}
// Called by Reset Demo Data.
async function nitramResetDemo(){
 if(S.activeRole!=='Owner')return toast('Only the Owner can do this');
 let sum=null;try{sum=await nitramLedger('rec_summary',{})}catch(e){}
 if(sum&&(sum.docs>0||sum.payments>0)){
  alert('Reset is not allowed on this computer.\n\nIt holds '+sum.docs+' KRA invoice record(s) and '+sum.payments+' M-Pesa payment record(s). Those can never be deleted, and a reset would remove the sales they belong to.\n\nTo replace the business data, use Restore Backup. Fiscalised sales are always kept.');
  return;
 }
 if(!confirm('Reset demo data? Export a backup first. This cannot be undone.'))return;
 window.NITRAM_STORAGE.reset();location.reload();
}
