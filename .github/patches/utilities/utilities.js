// Utilities (Expenses tab). Money taken out of a shift's sales to pay for electricity, water, internet and the like.
// They are taken off that shift's sales when the shift is closed, so the book balances (see variance.js), but they are NOT an
// expense: they are kept in their own list, S.utilities, which no profit, dashboard or expense total ever reads.
function nitramUtilityTypes(){
 return [...new Set(['Electricity','Water','Internet & Airtime','Garbage / waste collection','Gas','Security & alarm','Other',...(S.utilities||[]).map(u=>u.type).filter(Boolean)])];
}
function nitramUtilityShiftLabel(u){
 if(!u.shiftId)return 'No shift';
 return S.shift&&S.shift.open&&String(S.shift.id)===String(u.shiftId)?'This shift':'Closed shift';
}
function nitramUtilitiesPanel(){
 const rows=(S.utilities||[]).slice().sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)),esc=escapeScanHtml,today=nitramTodayKey();
 const sum=list=>Math.round(list.reduce((n,u)=>n+Number(u.amount||0),0)*100)/100;
 const open=S.shift&&S.shift.open?S.shift:null;
 const body=rows.map(u=>`<tr data-utility-row="${esc(u.id)}"><td>${esc(u.date)}</td><td>${esc(u.type)}</td><td>${esc(u.description)}</td><td>${esc(u.reference||'—')}</td><td>${esc(nitramUtilityShiftLabel(u))}</td><td><b>${money(u.amount)}</b></td><td><button class="ghost" onclick="openUtilityForm('${esc(u.id)}')">Edit</button> <button class="ghost danger" onclick="deleteUtility('${esc(u.id)}')">Delete</button></td></tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:28px" class="muted">No utilities recorded yet. Select Record Utilities to add one.</td></tr>';
 return `<section class="panel" id="utilitiesPanel" style="margin-top:14px"><div class="section-heading"><div><h3>Utilities</h3><p class="muted">Utilities paid out of the day's sales. When you close the shift they are taken off that shift's sales so the book balances. They are not an expense: they do <b>not</b> reduce profit.</p></div><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="btn" onclick="openUtilityForm()">＋ Record Utilities</button><button class="ghost" onclick="exportUtilitiesCSV()">Export CSV</button></div></div><div class="cards" style="margin:12px 0"><div class="card"><div class="muted">All recorded utilities</div><div class="metric" id="utilitiesTotal">${money(sum(rows))}</div></div><div class="card"><div class="muted">Today's utilities</div><div class="metric">${money(sum(rows.filter(u=>u.date===today)))}</div></div><div class="card"><div class="muted">This shift's utilities</div><div class="metric">${open?money(nitramShiftUtilities(open.id)):'No open shift'}</div></div></div><div style="overflow-x:auto"><table class="table" id="utilitiesTable" style="min-width:760px"><thead><tr><th>Date</th><th>Type</th><th>Description</th><th>Reference</th><th>Shift</th><th>Amount</th><th>Action</th></tr></thead><tbody>${body}</tbody></table></div></section>`;
}
function openUtilityForm(id){
 const u=id?(S.utilities||[]).find(x=>x.id===id):null,esc=escapeScanHtml,open=S.shift&&S.shift.open?S.shift:null;
 const note=u?(u.shiftId?'This utility stays in the shift it was recorded in.':'This utility was recorded when no shift was open, so it counts in no shift.'):(open?'It will be counted in the open shift (opened '+esc(open.opened||'')+') and taken off that shift\'s sales when you close it.':'<b>No shift is open.</b> It will be saved, but it will not count in any shift\'s reconciliation. Open a shift first if it should.');
 document.getElementById('modal').style.display='grid';
 document.getElementById('modal').innerHTML=`<div class="modalbox"><h2>${u?'Edit':'Record'} Utilities</h2><p class="muted" data-utility-note>${note} It does not reduce profit.</p><div class="formgrid"><label>Date<input id="utlDate" type="date" value="${esc(u?.date||nitramTodayKey())}"></label><label>Type<select id="utlType">${[...new Set([...nitramUtilityTypes(),u?.type].filter(Boolean))].map(c=>`<option ${u?.type===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label><label style="grid-column:1/-1">Description<input id="utlDescription" maxlength="120" value="${esc(u?.description||'')}" placeholder="What was paid? e.g. KPLC tokens"></label><label>Amount (KES)<input id="utlAmount" type="number" min="0.01" step="0.01" value="${u?.amount??''}" placeholder="0.00"></label><label>Receipt / reference<input id="utlReference" maxlength="80" value="${esc(u?.reference||'')}" placeholder="Optional reference"></label><label style="grid-column:1/-1">Notes<textarea id="utlNotes" maxlength="500" rows="2" style="width:100%;margin-top:5px;border:1px solid var(--line);border-radius:8px;padding:9px">${esc(u?.notes||'')}</textarea></label></div><div class="pay-actions"><button class="ghost" onclick="closeModal()">Cancel</button><button class="btn" onclick="saveUtility('${esc(u?.id||'')}')">Save Utilities</button></div></div>`;
 setTimeout(()=>document.getElementById('utlDescription')?.focus(),30);
}
function saveUtility(id){
 const date=document.getElementById('utlDate')?.value,type=document.getElementById('utlType')?.value,description=(document.getElementById('utlDescription')?.value||'').trim(),amount=Number(document.getElementById('utlAmount')?.value);
 if(!date||!type||!description)return toast('Enter date, type and description');
 if(!Number.isFinite(amount)||amount<=0)return toast('Amount must be greater than zero');
 S.utilities=Array.isArray(S.utilities)?S.utilities:[];
 const existing=id?S.utilities.find(x=>x.id===id):null;if(id&&!existing)return toast('That utility no longer exists');
 const entry={id:existing?existing.id:'UTL-'+Date.now(),date,type,description,amount:Math.round(amount*100)/100,reference:(document.getElementById('utlReference')?.value||'').trim(),notes:(document.getElementById('utlNotes')?.value||'').trim(),createdAt:existing?.createdAt||Date.now(),updatedAt:Date.now(),recordedBy:existing?.recordedBy||S.currentUser?.name||'Unknown',updatedBy:S.currentUser?.name||'Unknown',
  // A new utility joins the shift that is open now. Editing never moves it to another shift.
  shiftId:existing?existing.shiftId||'':(S.shift&&S.shift.open?S.shift.id:'')};
 if(existing)Object.assign(existing,entry);else S.utilities.unshift(entry);
 logActivity(existing?'Utilities updated':'Utilities recorded',entry.type+' · '+entry.description+' · '+money(entry.amount)+(entry.shiftId?' · shift '+entry.shiftId:' · no shift open'));
 save();closeModal();render('expenses');toast((existing?'Utilities updated':'Utilities recorded')+(entry.shiftId?'':'. No shift was open, so it counts in no shift.'));
}
function deleteUtility(id){
 const u=(S.utilities||[]).find(x=>x.id===id);if(!u)return;
 if(!confirm('Delete utilities “'+u.description+'” ('+money(u.amount)+')?'))return;
 S.utilities=S.utilities.filter(x=>x.id!==id);logActivity('Utilities deleted',u.type+' · '+u.description+' · '+money(u.amount));save();render('expenses');toast('Utilities deleted');
}
function exportUtilitiesCSV(){
 const rows=[['Date','Type','Description','Reference','Shift','Amount KES','Notes','Recorded by'],...(S.utilities||[]).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date))).map(u=>[u.date,u.type,u.description,u.reference,nitramUtilityShiftLabel(u),u.amount,u.notes,u.recordedBy])];
 downloadCSV(rows,'Nitram_Utilities_'+nitramTodayKey()+'.csv');toast('Utilities CSV exported');
}
