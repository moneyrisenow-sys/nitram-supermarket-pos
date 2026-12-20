function nitramDateKey(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function nitramShiftDay(sh){
 // The local date a shift was opened. A shift is counted wholly on that day, even if it is closed after midnight.
 const at=Number(sh&&sh.openedAt||0)||Number(sh&&sh.closedAt||0);
 return at>0?nitramDateKey(new Date(at)):'';
}
function nitramDayBreakdown(day){
 // Every shift opened on `day`, each with its own total. Today's sales is those totals added together.
 const net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0)),cents=n=>Math.round(n*100)/100;
 const known=[...(S.shiftHistory||[])];if(S.shift&&S.shift.open)known.push(S.shift);
 const knownIds=new Set(known.map(h=>String(h.id||'')).filter(Boolean));
 const split=list=>({count:list.length,cash:cents(list.filter(s=>s.payment==='Cash').reduce((n,s)=>n+net(s),0)),mpesa:cents(list.filter(s=>s.payment==='M-Pesa').reduce((n,s)=>n+net(s),0)),total:cents(list.reduce((n,s)=>n+net(s),0))});
 const rows=known.filter(h=>nitramShiftDay(h)===day).map(h=>{
  const at=Number(h.openedAt||h.closedAt||0);
  if(h.open){const t=split(h.id?(S.sales||[]).filter(s=>String(s.shiftId||'')===String(h.id)):[]);return {id:h.id,at,open:true,cashier:h.cashier,opened:h.opened,closed:'',...t}}
  return {id:h.id,at,open:false,cashier:h.cashier,opened:h.opened,closed:h.closed,count:Number(h.transactionCount||0),cash:Number(h.cashSales||0),mpesa:Number(h.mpesaSales||0),total:Number(h.netSales||0)};
 }).sort((a,b)=>a.at-b.at);
 rows.forEach(r=>{r.other=cents(r.total-r.cash-r.mpesa)});
 // Sales that belong to no known shift (for example when "require a shift" is off) still count for the day they were made.
 const stray=split((S.sales||[]).filter(s=>!knownIds.has(String(s.shiftId||''))&&nitramSaleDateKey(s)===day));stray.other=cents(stray.total-stray.cash-stray.mpesa);
 const sum=k=>cents(rows.reduce((n,r)=>n+r[k],0)+stray[k]);
 return {day,rows,stray,shiftIds:new Set(rows.map(r=>String(r.id||'')).filter(Boolean)),knownIds,count:sum('count'),cash:sum('cash'),mpesa:sum('mpesa'),other:sum('other'),total:sum('total')};
}
function nitramShiftSales(sh){
 const since=sh.openedAt||sh.opened;
 return (S.sales||[]).filter(x=>sh.id?String(x.shiftId||'')===String(sh.id):(!x.shiftId&&!!since&&new Date(Number(x.timestamp)||new Date(x.date).getTime())>=new Date(since)));
}
function nitramShiftExpenses(shiftId){
 // Cash expenses recorded in this shift. Money paid out of an already closed shift is not this drawer's expense.
 const id=String(shiftId||'');if(!id)return 0;
 const outflows=new Map((S.cashOutflows||[]).map(o=>[String(o.id),o]));
 const total=(S.expenses||[]).filter(e=>{
  if(e.payment!=='Cash')return false;
  const paidOut=e.cashOutflowId?outflows.get(String(e.cashOutflowId)):null;
  if(paidOut&&paidOut.cashSource==='closed-shift')return false;
  return String(e.shiftId||(paidOut&&paidOut.shiftId)||'')===id;
 }).reduce((n,e)=>n+Number(e.amount||0),0);
 return Math.round(total*100)/100;
}
function nitramShiftUtilities(shiftId){
 // Utilities recorded in this shift (Expenses tab). They are taken off the sales to balance the shift, but are never an expense: profit does not see them.
 const id=String(shiftId||'');if(!id)return 0;
 const total=(S.utilities||[]).filter(u=>String(u.shiftId||'')===id).reduce((n,u)=>n+Number(u.amount||0),0);
 return Math.round(total*100)/100;
}
function nitramShiftRecon(sh){
 const total=nitramShiftSales(sh).reduce((n,s)=>n+Math.max(0,Number(s.total||0)-Number(s.returnedValue||0)),0);
 return {sales:Math.round(total*100)/100,expenses:nitramShiftExpenses(sh.id),utilities:nitramShiftUtilities(sh.id)};
}
function nitramVariance(mpesaReceived,expectedCash,expenses,shiftSales,utilities=0){
 const value=Math.round((mpesaReceived+expectedCash+expenses+utilities-shiftSales)*100)/100;
 return value===0?0:value;
}
function nitramVarianceColor(value){
 const n=Number(value)||0;
 return n>=.005?'#067647':n<=-.005?'#b42318':'inherit';
}
function nitramHistoryFigures(h){
 // Shifts closed while the variance used the whole day's sales are worked out again from their own sales.
 // The saved record itself is not changed. Both the formula without utilities (older closed shifts) and the one with them are current.
 const recalculated=h.reconSales!=null&&h.varianceFormula!=='mpesaReceived+expectedCash+shiftExpenses-shiftSales'&&h.varianceFormula!=='mpesaReceived+expectedCash+shiftExpenses+shiftUtilities-shiftSales';
 const sales=Number(h.netSales||0);
 if(!recalculated)return {sales,expenses:Number(h.reconExpenses??h.cashExpenses??0),utilities:Number(h.reconUtilities||0),variance:Number(h.variance||0),recalculated};
 const expenses=h.id?nitramShiftExpenses(h.id):Number(h.cashExpenses||0),utilities=h.id?nitramShiftUtilities(h.id):0;
 return {sales,expenses,utilities,variance:nitramVariance(Number(h.mpesaCounted||0),Number(h.expectedCash??h.countedCash??0),expenses,sales,utilities),recalculated};
}
function shifts(){
 const sh=S.shift||{open:false,cashier:'',opened:null,openingFloat:0},owner=S.activeRole==='Owner';
 const shiftSales=nitramShiftSales(sh);
 const net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0));
 const total=shiftSales.reduce((n,x)=>n+net(x),0), cashSales=shiftSales.filter(x=>x.payment==='Cash').reduce((n,x)=>n+net(x),0),mpesaSales=shiftSales.filter(x=>x.payment==='M-Pesa').reduce((n,x)=>n+net(x),0),cashOut=(S.cashOutflows||[]).filter(x=>x.payment==='Cash'&&sh.open&&x.shiftId===sh.id).reduce((n,x)=>n+Number(x.amount||0),0), expected=Number(sh.openingFloat||0)+cashSales-cashOut;
 const recon=nitramShiftRecon(sh),today=nitramShiftDay(sh)||nitramTodayKey(),day=nitramDayBreakdown(today),esc=escapeScanHtml;
 const history=(S.shiftHistory||[]).slice(0,10);
 const dayPanel=owner?`<section class="panel" style="margin-top:14px"><h3>Sales by shift · ${esc(today)}</h3><p class="muted">Each shift with its own total. A shift's variance uses only that shift's total.</p><div style="overflow-x:auto"><table class="table" id="shiftDayTable"><thead><tr><th>Shift</th><th>Cashier</th><th>Opened</th><th>Closed</th><th>Transactions</th><th>Cash</th><th>M-Pesa</th><th>Other</th><th>Shift total</th></tr></thead><tbody>${day.rows.map((r,i)=>`<tr><td><b>Shift ${i+1}</b></td><td>${esc(r.cashier)}</td><td>${esc(r.opened)}</td><td>${r.open?'<span class="pill">In progress</span>':esc(r.closed)}</td><td>${r.count}</td><td>${money(r.cash)}</td><td>${money(r.mpesa)}</td><td>${money(r.other)}</td><td><b>${money(r.total)}</b></td></tr>`).join('')||'<tr><td colspan="9" class="muted">No shift has been opened on this day.</td></tr>'}${day.stray.count?`<tr><td colspan="4">Sales not linked to any shift</td><td>${day.stray.count}</td><td>${money(day.stray.cash)}</td><td>${money(day.stray.mpesa)}</td><td>${money(day.stray.other)}</td><td><b>${money(day.stray.total)}</b></td></tr>`:''}</tbody></table></div></section>`:'';
 const historyRow=h=>{const f=nitramHistoryFigures(h);return `<tr><td>${escapeScanHtml(h.cashier)}</td><td>${escapeScanHtml(h.opened)}</td><td>${escapeScanHtml(h.closed)}</td>${owner?`<td>${h.mpesaCounted==null?'—':money(h.mpesaCounted)}</td><td>${money(h.expectedCash??h.countedCash)}</td><td>${money(f.expenses)}</td><td>${money(f.utilities)}</td><td>${money(f.sales)}</td><td style="color:${nitramVarianceColor(f.variance)};font-weight:800">${money(f.variance)}${f.recalculated?'<small class="muted" style="display:block;font-weight:400">Recalculated from shift sales</small>':''}</td>`:`<td><span class="role-chip">Closed</span></td>`}</tr>`};
 return `<div class="title"><div><h1>Shifts & Reconciliation</h1><p>Open and close cashier shifts, track sales, and reconcile the cash drawer.</p></div><span class="pill ${sh.open?'':'shift-closed'}">${sh.open?'● Shift Open':'● Shift Closed'}</span></div>
 <div class="cards"><div class="card"><div class="muted">Current cashier</div><div class="metric" style="font-size:20px">${escapeScanHtml(sh.cashier||'Not assigned')}</div></div><div class="card"><div class="muted">Transactions</div><div class="metric">${shiftSales.length}</div></div>${owner?`<div class="card"><div class="muted">Opening float</div><div class="metric">${money(sh.openingFloat||0)}</div></div><div class="card"><div class="muted">This shift's net sales</div><div class="metric">${money(total)}</div></div>`:''}</div>
 ${!sh.open?`<section class="panel shift-hero" style="margin-top:14px"><div><h3>Ready to start a shift?</h3><p class="muted">Record who is taking responsibility and the cash float in the drawer before trading begins.</p></div><div class="formgrid"><label>Current cashier (signed-in user)<input id="shiftCashier" value="${escapeScanHtml(S.currentUser?.name||'')}" readonly></label><label>Opening cash float (KES)<input id="shiftFloat" type="number" min="0" step="0.01" value="0"></label></div><button class="btn" style="margin-top:14px" onclick="openCashierShift()">▶ Open New Shift</button></section>`:`<section class="panel" style="margin-top:14px"><div class="shift-head"><div><h3>Active shift</h3><p class="muted">Opened ${escapeScanHtml(sh.opened||'—')} · Shift ID ${escapeScanHtml(String(sh.id||'—'))}</p></div><span class="pill">In progress</span></div>${owner?`<div class="recon-grid"><div><span class="muted">Cash sales (net)</span><strong>${money(cashSales)}</strong></div><div><span class="muted">M-Pesa sales in POS</span><strong>${money(mpesaSales)}</strong><small>This shift. Not used in the variance.</small></div><div><span class="muted">Drawer cash by POS</span><strong>${money(expected)}</strong><small>Opening float + cash sales − cash paid out (${money(cashOut)}). Not used in the variance.</small></div><div><span class="muted">All payment methods</span><strong>${money(total)}</strong><small>This shift, less returns</small></div></div>`:''}<h3 style="margin-top:18px">Close shift & reconcile</h3><p class="muted">${owner?'Variance = M-Pesa received + Expected cash + Expenses + Utilities − This shift\'s sales. Nothing else is added or taken off.':'Enter this shift\'s M-Pesa received and expected cash, then close the shift.'}</p><div class="formgrid"><label>M-Pesa received (KES)<input id="shiftMpesaCounted" type="number" min="0" step="0.01" placeholder="Enter M-Pesa received" oninput="updateShiftExpenseBalance()"><small>M-Pesa received in this shift only.</small></label><label>Expected cash (KES)<input id="shiftCounted" type="number" min="0" step="0.01" placeholder="Enter expected cash amount" oninput="updateShiftExpenseBalance()"><small>Expected cash for this shift only. The opening float is not taken off.</small></label><label>Expenses (KES)<input id="shiftExpenseDisplay" type="number" value="${recon.expenses.toFixed(2)}" readonly><small>This shift's cash expenses, added automatically.</small></label><label>Utilities (KES)<input id="shiftUtilitiesDisplay" type="number" value="${recon.utilities.toFixed(2)}" readonly><small>This shift's utilities from the Expenses tab, taken off the sales to balance. Not counted in profit.</small></label>${owner?`<label>This shift's sales (KES)<input id="shiftSalesBox" type="number" value="${recon.sales.toFixed(2)}" readonly><small>This shift only, all payment methods, less returns.</small></label><label>Variance<input id="shiftVarianceDisplay" type="text" value="Enter M-Pesa received and expected cash" readonly style="font-weight:800"><small>M-Pesa received + Expected cash + Expenses + Utilities − This shift's sales</small></label>`:''}<label>Closing notes (optional)<input id="shiftNotes" placeholder="Short explanation for any variance"></label></div><div class="shift-actions"><button class="btn red" onclick="closeCashierShift()">Close Shift & Save Reconciliation</button></div></section>`}
 ${dayPanel}
 ${owner?`<section class="panel" style="margin-top:14px"><h3>Transactions in ${sh.open?'this shift':'latest shift'}</h3><div style="overflow-x:auto"><table class="table"><thead><tr><th>Receipt</th><th>Date</th><th>Cashier</th><th>Payment</th><th>Net total</th></tr></thead><tbody>${shiftSales.map(x=>`<tr><td>${escapeScanHtml(x.receipt||'—')}</td><td>${escapeScanHtml(x.date||'—')}</td><td>${escapeScanHtml(x.soldBy||'—')}</td><td>${escapeScanHtml(x.payment||'—')}</td><td>${money(net(x))}</td></tr>`).join('')||'<tr><td colspan="5" style="text-align:center;padding:24px">No transactions recorded for this shift.</td></tr>'}</tbody></table></div></section>`:''}
 <section class="panel" style="margin-top:14px"><h3>Recent closed shifts</h3>${owner?'<p class="muted">Each row: M-Pesa received + Expected cash + Expenses + Utilities − Shift sales = Variance. Green is over, red is short.</p>':''}<div style="overflow-x:auto"><table class="table" id="shiftHistoryTable"><thead><tr><th>Cashier</th><th>Opened</th><th>Closed</th>${owner?`<th>M-Pesa received</th><th>Expected cash</th><th>Expenses</th><th>Utilities</th><th>Shift sales</th><th>Variance</th>`:`<th>Status</th>`}</tr></thead><tbody>${history.map(historyRow).join('')||`<tr><td colspan="${owner?9:4}" class="muted">Closed shifts and reconciliations will appear here.</td></tr>`}</tbody></table></div>${owner?`<button class="ghost" style="margin-top:10px" onclick="exportShiftReport()">Export Shift Report CSV</button>`:''}</section>`;
}
function updateShiftExpenseBalance(){
 const recon=nitramShiftRecon(S.shift||{});
 const expenseBox=document.getElementById('shiftExpenseDisplay');if(expenseBox)expenseBox.value=recon.expenses.toFixed(2);
 const utilitiesBox=document.getElementById('shiftUtilitiesDisplay');if(utilitiesBox)utilitiesBox.value=recon.utilities.toFixed(2);
 const salesBox=document.getElementById('shiftSalesBox');if(salesBox)salesBox.value=recon.sales.toFixed(2);
 const out=document.getElementById('shiftVarianceDisplay');if(!out)return;
 const mpesa=String(document.getElementById('shiftMpesaCounted')?.value??'').trim(),cash=String(document.getElementById('shiftCounted')?.value??'').trim();
 const waiting=mpesa===''||cash==='',value=waiting?0:nitramVariance(Number(mpesa),Number(cash),recon.expenses,recon.sales,recon.utilities);
 out.value=waiting?'Enter M-Pesa received and expected cash':money(value);
 out.style.color=nitramVarianceColor(value);
}
function closeCashierShift(){
 const sh=S.shift;if(!sh?.open)return toast('No open shift');
 const cashRaw=document.getElementById('shiftCounted')?.value,mpesaRaw=document.getElementById('shiftMpesaCounted')?.value;
 if(cashRaw==null||String(cashRaw).trim()===''||mpesaRaw==null||String(mpesaRaw).trim()==='')return toast('Enter M-Pesa received and expected cash (enter 0 if none)');
 const counted=Number(cashRaw),mpesa=Number(mpesaRaw);
 if(!Number.isFinite(counted)||counted<0||!Number.isFinite(mpesa)||mpesa<0)return toast('Cash and M-Pesa amounts must be zero or more');
 const sales=(S.sales||[]).filter(x=>sh.id?x.shiftId===sh.id:(!x.shiftId&&new Date(Number(x.timestamp)||new Date(x.date).getTime())>=new Date(sh.openedAt||0)));
 const net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0));
 const total=sales.reduce((n,x)=>n+net(x),0),cashSales=sales.filter(x=>x.payment==='Cash').reduce((n,x)=>n+net(x),0),mpesaSales=sales.filter(x=>x.payment==='M-Pesa').reduce((n,x)=>n+net(x),0);
 // Kept as before: this shift's own cash expenses, used for the closed-shift cash available to pay out.
 const expenses=(S.expenses||[]).filter(e=>e.payment==='Cash'&&String(e.shiftId||'')===String(sh.id||'')&&!e.cashOutflowId).reduce((n,e)=>n+Number(e.amount||0),0);
 const recon=nitramShiftRecon(sh),variance=nitramVariance(mpesa,counted,recon.expenses,recon.sales,recon.utilities);
 const record={...sh,open:false,closed:new Date().toLocaleString(),closedAt:Date.now(),closedBy:S.currentUser?.name||'Unknown',transactionCount:sales.length,netSales:total,cashSales,mpesaSales,mpesaCounted:mpesa,mpesaVariance:mpesa-mpesaSales,cashExpenses:expenses,expectedCash:counted,countedCash:counted,adjustedCountedCash:counted+expenses,reconExpenses:recon.expenses,reconUtilities:recon.utilities,reconSales:recon.sales,variance,varianceFormula:'mpesaReceived+expectedCash+shiftExpenses+shiftUtilities-shiftSales',notes:(document.getElementById('shiftNotes')?.value||'').trim()};
 if(S.activeRole==='Owner'&&Math.abs(variance)>.005&&!record.notes&&!confirm('Reconciliation variance is '+money(variance)+'. Close without a note?'))return;
 S.shiftHistory.unshift(record);S.shiftHistory=S.shiftHistory.slice(0,100);S.shift={open:false,cashier:'',opened:null,openingFloat:0,lastClosed:record};
 logActivity('Shift closed',record.cashier+' · M-Pesa '+mpesa+' + expected cash '+counted+' + expenses '+recon.expenses+' + utilities '+recon.utilities+' − shift sales '+recon.sales+' = variance '+variance);
 save();updateShiftBadge();render('shifts');toast('Shift closed and reconciliation saved');
}
function exportShiftReport(){
 const rows=[['Cashier','Opened','Closed','M-Pesa received','Expected cash','Expenses','Utilities','Shift sales','Variance','Transactions in shift','M-Pesa sales in POS','Recalculated from shift sales','Notes'],...(S.shiftHistory||[]).map(h=>{const f=nitramHistoryFigures(h);return [h.cashier,h.opened,h.closed,h.mpesaCounted??'',h.expectedCash??h.countedCash??'',f.expenses,f.utilities,f.sales,f.variance,h.transactionCount,h.mpesaSales||0,f.recalculated?'Yes':'',h.notes||'']})];
 downloadCSV(rows,'Nitram_Shift_Report_'+nitramTodayKey()+'.csv');
}
function nitramExpenseShiftId(existing,payment){
 if(payment!=='Cash')return '';
 const open=S.shift?.open?S.shift:null;
 if(!existing)return open?open.id:'';
 // Editing an expense must not move it into a different shift.
 if(existing.shiftId)return existing.shiftId;
 return open&&existing.payment!=='Cash'&&Number(existing.createdAt||0)>=Number(open.openedAt||Infinity)?open.id:'';
}
