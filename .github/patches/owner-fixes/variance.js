function nitramDateKey(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function nitramShiftRecon(sh){
 // The POS fills in two parts of: M-Pesa received + expected cash + expenses - today's sales = variance.
 // "Today" is the day the shift was opened. For a shift closed on the same day, that is today.
 // If a shift is closed after midnight, its opening day is kept and what it recorded after midnight is added.
 const today=nitramTodayKey(),openedAt=Number(sh&&sh.openedAt||0),day=openedAt?nitramDateKey(new Date(openedAt)):today,id=String(sh&&sh.id||'');
 const inShift=x=>!!id&&String(x&&x.shiftId||'')===id;
 const cents=n=>Math.round(n*100)/100;
 const sales=(S.sales||[]).filter(s=>nitramSaleDateKey(s)===day||inShift(s)).reduce((n,s)=>n+Math.max(0,Number(s.total||0)-Number(s.returnedValue||0)),0);
 const outflows=new Map((S.cashOutflows||[]).map(o=>[String(o.id),o]));
 const expenses=(S.expenses||[]).filter(e=>{
  if(e.payment!=='Cash')return false;
  const paidOut=e.cashOutflowId?outflows.get(String(e.cashOutflowId)):null;
  if(paidOut&&paidOut.cashSource==='closed-shift')return false;
  return e.date===day||inShift(e)||inShift(paidOut);
 }).reduce((n,e)=>n+Number(e.amount||0),0);
 return {day,closedSameDay:day===today,sales:cents(sales),expenses:cents(expenses)};
}
function nitramVariance(mpesaReceived,expectedCash,expenses,todaysSales){
 const value=Math.round((mpesaReceived+expectedCash+expenses-todaysSales)*100)/100;
 return value===0?0:value;
}
function shifts(){
 const sh=S.shift||{open:false,cashier:'',opened:null,openingFloat:0},owner=S.activeRole==='Owner';
 const shiftSales=(S.sales||[]).filter(x=>sh.id?x.shiftId===sh.id:(!x.shiftId&&sh.opened&&new Date(Number(x.timestamp)||new Date(x.date).getTime())>=new Date(sh.opened)));
 const net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0));
 const total=shiftSales.reduce((n,x)=>n+net(x),0), cashSales=shiftSales.filter(x=>x.payment==='Cash').reduce((n,x)=>n+net(x),0),mpesaSales=shiftSales.filter(x=>x.payment==='M-Pesa').reduce((n,x)=>n+net(x),0),cashOut=(S.cashOutflows||[]).filter(x=>x.payment==='Cash'&&sh.open&&x.shiftId===sh.id).reduce((n,x)=>n+Number(x.amount||0),0), expected=Number(sh.openingFloat||0)+cashSales-cashOut;
 const recon=nitramShiftRecon(sh);
 const history=(S.shiftHistory||[]).slice(0,10);
 const dayNote=recon.closedSameDay?'':`<p class="payment-note">This shift was opened on ${recon.day}. The sum uses the sales and cash expenses of that day, plus what this shift recorded after midnight.</p>`;
 const historyRow=h=>`<tr><td>${escapeScanHtml(h.cashier)}</td><td>${escapeScanHtml(h.opened)}</td><td>${escapeScanHtml(h.closed)}</td>${owner?`<td>${h.mpesaCounted==null?'—':money(h.mpesaCounted)}</td><td>${money(h.expectedCash??h.countedCash)}</td><td>${money(h.reconExpenses??h.cashExpenses??0)}</td><td>${money(h.reconSales??h.netSales)}${h.reconSales==null?'<small class="muted" style="display:block">Shift sales only: closed before this update</small>':''}</td><td style="color:${Math.abs(Number(h.variance)||0)<.005?'#067647':'#b42318'};font-weight:800">${money(h.variance)}</td>`:`<td><span class="role-chip">Closed</span></td>`}</tr>`;
 return `<div class="title"><div><h1>Shifts & Reconciliation</h1><p>Open and close cashier shifts, track sales, and reconcile the cash drawer.</p></div><span class="pill ${sh.open?'':'shift-closed'}">${sh.open?'● Shift Open':'● Shift Closed'}</span></div>
 <div class="cards"><div class="card"><div class="muted">Current cashier</div><div class="metric" style="font-size:20px">${escapeScanHtml(sh.cashier||'Not assigned')}</div></div><div class="card"><div class="muted">Transactions</div><div class="metric">${shiftSales.length}</div></div>${owner?`<div class="card"><div class="muted">Opening float</div><div class="metric">${money(sh.openingFloat||0)}</div></div><div class="card"><div class="muted">This shift's net sales</div><div class="metric">${money(total)}</div></div>`:''}</div>
 ${!sh.open?`<section class="panel shift-hero" style="margin-top:14px"><div><h3>Ready to start a shift?</h3><p class="muted">Record who is taking responsibility and the cash float in the drawer before trading begins.</p></div><div class="formgrid"><label>Current cashier (signed-in user)<input id="shiftCashier" value="${escapeScanHtml(S.currentUser?.name||'')}" readonly></label><label>Opening cash float (KES)<input id="shiftFloat" type="number" min="0" step="0.01" value="0"></label></div><button class="btn" style="margin-top:14px" onclick="openCashierShift()">▶ Open New Shift</button></section>`:`<section class="panel" style="margin-top:14px"><div class="shift-head"><div><h3>Active shift</h3><p class="muted">Opened ${escapeScanHtml(sh.opened||'—')} · Shift ID ${escapeScanHtml(String(sh.id||'—'))}</p></div><span class="pill">In progress</span></div>${owner?`<div class="recon-grid"><div><span class="muted">Cash sales (net)</span><strong>${money(cashSales)}</strong></div><div><span class="muted">M-Pesa sales in POS</span><strong>${money(mpesaSales)}</strong><small>This shift. Not used in the variance.</small></div><div><span class="muted">Drawer cash by POS</span><strong>${money(expected)}</strong><small>Opening float + cash sales − cash paid out (${money(cashOut)}). Not used in the variance.</small></div><div><span class="muted">All payment methods</span><strong>${money(total)}</strong><small>This shift, less returns</small></div></div>`:''}<h3 style="margin-top:18px">Close shift & reconcile</h3><p class="muted">${owner?'Variance = M-Pesa received + Expected cash + Expenses − Today\'s sales. Nothing else is added or taken off.':'Enter the M-Pesa received and the expected cash, then close the shift.'}</p>${dayNote}<div class="formgrid"><label>M-Pesa received (KES)<input id="shiftMpesaCounted" type="number" min="0" step="0.01" placeholder="Enter M-Pesa received" oninput="updateShiftExpenseBalance()"><small>Enter the M-Pesa received today.</small></label><label>Expected cash (KES)<input id="shiftCounted" type="number" min="0" step="0.01" placeholder="Enter expected cash amount" oninput="updateShiftExpenseBalance()"><small>The sum does not take off the opening float.</small></label><label>Expenses (KES)<input id="shiftExpenseDisplay" type="number" value="${recon.expenses.toFixed(2)}" readonly><small>Today's cash expenses, added automatically.</small></label>${owner?`<label>Today's sales (KES)<input id="shiftTodaySales" type="number" value="${recon.sales.toFixed(2)}" readonly><small>All payment methods, less returns.</small></label><label>Variance<input id="shiftVarianceDisplay" type="text" value="Enter M-Pesa received and expected cash" readonly style="font-weight:800"><small>M-Pesa received + Expected cash + Expenses − Today's sales</small></label>`:''}<label>Closing notes (optional)<input id="shiftNotes" placeholder="Short explanation for any variance"></label></div><div class="shift-actions"><button class="btn red" onclick="closeCashierShift()">Close Shift & Save Reconciliation</button></div></section>`}
 ${owner?`<section class="panel" style="margin-top:14px"><h3>Transactions in ${sh.open?'this shift':'latest shift'}</h3><div style="overflow-x:auto"><table class="table"><thead><tr><th>Receipt</th><th>Date</th><th>Cashier</th><th>Payment</th><th>Net total</th></tr></thead><tbody>${shiftSales.map(x=>`<tr><td>${escapeScanHtml(x.receipt||'—')}</td><td>${escapeScanHtml(x.date||'—')}</td><td>${escapeScanHtml(x.soldBy||'—')}</td><td>${escapeScanHtml(x.payment||'—')}</td><td>${money(net(x))}</td></tr>`).join('')||'<tr><td colspan="5" style="text-align:center;padding:24px">No transactions recorded for this shift.</td></tr>'}</tbody></table></div></section>`:''}
 <section class="panel" style="margin-top:14px"><h3>Recent closed shifts</h3>${owner?'<p class="muted">Each row: M-Pesa received + Expected cash + Expenses − Today\'s sales = Variance.</p>':''}<div style="overflow-x:auto"><table class="table" id="shiftHistoryTable"><thead><tr><th>Cashier</th><th>Opened</th><th>Closed</th>${owner?`<th>M-Pesa received</th><th>Expected cash</th><th>Expenses</th><th>Today's sales</th><th>Variance</th>`:`<th>Status</th>`}</tr></thead><tbody>${history.map(historyRow).join('')||`<tr><td colspan="${owner?8:4}" class="muted">Closed shifts and reconciliations will appear here.</td></tr>`}</tbody></table></div>${owner?`<button class="ghost" style="margin-top:10px" onclick="exportShiftReport()">Export Shift Report CSV</button>`:''}</section>`;
}
function updateShiftExpenseBalance(){
 const recon=nitramShiftRecon(S.shift||{});
 const expenseBox=document.getElementById('shiftExpenseDisplay');if(expenseBox)expenseBox.value=recon.expenses.toFixed(2);
 const salesBox=document.getElementById('shiftTodaySales');if(salesBox)salesBox.value=recon.sales.toFixed(2);
 const out=document.getElementById('shiftVarianceDisplay');if(!out)return;
 const mpesa=String(document.getElementById('shiftMpesaCounted')?.value??'').trim(),cash=String(document.getElementById('shiftCounted')?.value??'').trim();
 out.value=mpesa===''||cash===''?'Enter M-Pesa received and expected cash':money(nitramVariance(Number(mpesa),Number(cash),recon.expenses,recon.sales));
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
 const recon=nitramShiftRecon(sh),variance=nitramVariance(mpesa,counted,recon.expenses,recon.sales);
 const record={...sh,open:false,closed:new Date().toLocaleString(),closedAt:Date.now(),closedBy:S.currentUser?.name||'Unknown',transactionCount:sales.length,netSales:total,cashSales,mpesaSales,mpesaCounted:mpesa,mpesaVariance:mpesa-mpesaSales,cashExpenses:expenses,expectedCash:counted,countedCash:counted,adjustedCountedCash:counted+expenses,reconDay:recon.day,reconExpenses:recon.expenses,reconSales:recon.sales,variance,varianceFormula:'mpesaReceived+expectedCash+expenses-todaysSales',notes:(document.getElementById('shiftNotes')?.value||'').trim()};
 if(S.activeRole==='Owner'&&Math.abs(variance)>.005&&!record.notes&&!confirm('Reconciliation variance is '+money(variance)+'. Close without a note?'))return;
 S.shiftHistory.unshift(record);S.shiftHistory=S.shiftHistory.slice(0,100);S.shift={open:false,cashier:'',opened:null,openingFloat:0,lastClosed:record};
 logActivity('Shift closed',record.cashier+' · M-Pesa '+mpesa+' + expected cash '+counted+' + expenses '+recon.expenses+' − today\'s sales '+recon.sales+' = variance '+variance);
 save();updateShiftBadge();render('shifts');toast('Shift closed and reconciliation saved');
}
function exportShiftReport(){
 const rows=[['Cashier','Opened','Closed','M-Pesa received','Expected cash','Expenses',"Today's sales",'Variance','Sales day used','Transactions in shift','Shift sales','M-Pesa sales in POS','Notes'],...(S.shiftHistory||[]).map(h=>[h.cashier,h.opened,h.closed,h.mpesaCounted??'',h.expectedCash??h.countedCash??'',h.reconExpenses??h.cashExpenses??0,h.reconSales??h.netSales,h.variance,h.reconDay||'Shift sales only (closed before this update)',h.transactionCount,h.netSales,h.mpesaSales||0,h.notes||''])];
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
