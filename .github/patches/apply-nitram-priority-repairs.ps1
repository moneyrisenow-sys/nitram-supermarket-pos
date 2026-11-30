$ErrorActionPreference='Stop'
$project=Join-Path $env:GITHUB_WORKSPACE 'NITRAM_TAURI_SQLITE_PROJECT'
$appPath=Join-Path $project 'dist/app.js'
$app=Get-Content -LiteralPath $appPath -Raw

# Held Sales: retain every card in the DOM and filter it in place as the cashier types.
$old='oninput="window.heldCustomerQuery=this.value;const v=this.value;render(''held'');const el=document.getElementById(''heldCustomerSearch'');if(el){el.focus();el.setSelectionRange(v.length,v.length)}"'
$app=$app.Replace($old,'oninput="window.heldCustomerQuery=this.value;filterHeldSalesDom(this.value)"')
$groupStart=$app.IndexOf('displayGroups=displayGroups.filter(');$groupEnd=$app.IndexOf('const cards=', $groupStart);if($groupStart -ge 0 -and $groupEnd -gt $groupStart){$app=$app.Substring(0,$groupStart)+$app.Substring($groupEnd)}
$fn="function filterHeldSalesDom(value){const q=String(value||'').trim().toLowerCase();const cards=[...document.querySelectorAll('#page section.panel')].filter(x=>x.querySelector('button[onclick*=confirmResumeHeldSale],button[onclick*=confirmPayLaterResume],button[onclick*=confirmResumePayLaterGroup]'));cards.forEach(x=>x.hidden=!!q&&!x.innerText.toLowerCase().includes(q));}"
if(-not $app.Contains('function filterHeldSalesDom(value)')){$app=$app.Replace('function held(){',$fn+[Environment]::NewLine+'function held(){')}
# Search field remains focused because this handler does not rerender the page.

# Sales History defaults to today; only rows from the selected date are rendered.
$ss=$app.IndexOf('function sales(){');$se=$app.IndexOf('function salesRow(', $ss)
if($ss -lt 0 -or $se -lt 0){throw 'Sales History renderer markers missing'}
$sales=@'
function nitramSaleDateKey(s){let d=null;const n=Number(s.timestamp||s.id||0);if(n>0)d=new Date(n);if(!d||isNaN(d.getTime())){const m=String(s.date||'').match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);if(m)d=new Date(+m[3],+m[2]-1,+m[1]);else{const z=new Date(s.date||'');if(!isNaN(z.getTime()))d=z}}if(!d||isNaN(d.getTime()))return '';return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function nitramTodayKey(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function sales(){const date=window.nitramSalesDate||nitramTodayKey();window.nitramSalesDate=date;const rows=(S.sales||[]).filter(s=>nitramSaleDateKey(s)===date).sort((a,b)=>Number(b.timestamp||b.id)-Number(a.timestamp||a.id));return '<div class=title><div><h1>Sales History</h1><p id=salesDayCount>'+rows.length+' transaction(s) for '+date+'</p></div><button class=ghost onclick="printLast()">Print latest receipt</button></div><div class=panel style="margin-bottom:14px"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><label for=salesDate>View date</label><input id=salesDate type=date value="'+date+'" onchange="setSalesHistoryDate(this.value)"><button class=ghost onclick="setSalesHistoryDate(nitramTodayKey())">Today</button><input id=salesSearch placeholder="Search this date..." oninput="filterSales()" style="flex:1;min-width:220px;padding:10px"><select id=salesStatus onchange="filterSales()"><option value="">All statuses</option><option>Completed</option><option>Partially returned</option><option>Returned</option></select><button class=ghost onclick="viewReturnHistory()">Return history</button></div></div><div class=panel><div style="overflow-x:auto"><table class=table><thead><tr><th>Receipt</th><th>Date</th><th>Sold by</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th><th></th></tr></thead><tbody id=salesRows>'+(rows.length?rows.map(s=>salesRow(s)).join(''):'<tr><td colspan=8 style="text-align:center;padding:55px">No sales for this date.</td></tr>')+'</tbody></table></div></div>'}
function setSalesHistoryDate(value){window.nitramSalesDate=value||nitramTodayKey();render('sales')}
'@
$app=$app.Substring(0,$ss)+$sales+[Environment]::NewLine+$app.Substring($se)
$fs=$app.IndexOf('function filterSales(){');$fe=$app.IndexOf('function saleStatus(', $fs)
if($fs -lt 0 -or $fe -lt 0){throw 'Sales History filter markers missing'}
$filter=@'
function filterSales(){const date=document.getElementById('salesDate')?.value||nitramTodayKey();window.nitramSalesDate=date;const q=(document.getElementById('salesSearch')?.value||'').trim().toLowerCase(),status=document.getElementById('salesStatus')?.value||'',rows=(S.sales||[]).filter(s=>nitramSaleDateKey(s)===date).sort((a,b)=>Number(b.timestamp||b.id)-Number(a.timestamp||a.id)).filter(s=>[s.receipt,s.date,s.soldBy,s.payment,...(s.items||[]).map(x=>x.name||(prod(x.id)||{}).name||x.id)].join(' ').toLowerCase().includes(q)&&(!status||saleStatus(s)===status));const body=document.getElementById('salesRows');if(body)body.innerHTML=rows.length?rows.map(s=>salesRow(s)).join(''):'<tr><td colspan=8 style="text-align:center;padding:35px">No sales match this date and search.</td></tr>';const count=document.getElementById('salesDayCount');if(count)count.textContent=rows.length+' matching transaction(s) for '+date}
'@
$app=$app.Substring(0,$fs)+$filter+[Environment]::NewLine+$app.Substring($fe)

# One formula in live preview and saved shift close record.
$preview=@'
function updateShiftExpenseBalance(){const counted=Number(document.getElementById('shiftCounted')?.value||0),expense=Number(document.getElementById('shiftExpenseDisplay')?.value||0),mpesa=Number(document.getElementById('shiftMpesaCounted')?.value||0),sh=S.shift||{},sales=(S.sales||[]).filter(x=>sh.id?x.shiftId===sh.id:(!x.shiftId&&new Date(Number(x.timestamp)||new Date(x.date).getTime())>=new Date(sh.openedAt||0))),net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0)),total=sales.reduce((n,x)=>n+net(x),0),variance=mpesa+counted+expense-total,el=document.getElementById('shiftVarianceDisplay');if(el)el.value=money(variance);const mpesaSales=sales.filter(x=>x.payment==='M-Pesa').reduce((n,x)=>n+net(x),0),me=document.getElementById('shiftMpesaVarianceDisplay');if(me)me.value=money(mpesa-mpesaSales)}
'@
$close=@'
function closeCashierShift(){const sh=S.shift;if(!sh?.open)return toast('No open shift');const cr=document.getElementById('shiftCounted')?.value,mr=document.getElementById('shiftMpesaCounted')?.value;if(cr==null||String(cr).trim()===''||mr==null||String(mr).trim()==='')return toast('Enter physical cash and confirmed M-Pesa amounts (enter 0 if none)');const counted=Number(cr),mpesa=Number(mr);if(!Number.isFinite(counted)||counted<0||!Number.isFinite(mpesa)||mpesa<0)return toast('Cash and M-Pesa amounts must be zero or more');const sales=(S.sales||[]).filter(x=>sh.id?x.shiftId===sh.id:(!x.shiftId&&new Date(Number(x.timestamp)||new Date(x.date).getTime())>=new Date(sh.openedAt||0))),net=s=>Math.max(0,Number(s.total||0)-Number(s.returnedValue||0)),total=sales.reduce((n,x)=>n+net(x),0),cashSales=sales.filter(x=>x.payment==='Cash').reduce((n,x)=>n+net(x),0),mpesaSales=sales.filter(x=>x.payment==='M-Pesa').reduce((n,x)=>n+net(x),0),expenses=(S.expenses||[]).filter(e=>e.payment==='Cash'&&String(e.shiftId||'')===String(sh.id||'')&&!e.cashOutflowId).reduce((n,e)=>n+Number(e.amount||0),0),variance=mpesa+counted+expenses-total,record={...sh,open:false,closed:new Date().toLocaleString(),closedAt:Date.now(),closedBy:S.currentUser?.name||'Unknown',transactionCount:sales.length,netSales:total,cashSales,mpesaSales,mpesaCounted:mpesa,mpesaVariance:mpesa-mpesaSales,cashExpenses:expenses,expectedCash:counted,countedCash:counted,adjustedCountedCash:counted+expenses,variance,varianceFormula:'mpesaReceived+expectedCash+expenses-todaysSales',notes:(document.getElementById('shiftNotes')?.value||'').trim()};if(S.activeRole==='Owner'&&Math.abs(variance)>.005&&!record.notes&&!confirm('Reconciliation variance is '+money(variance)+'. Close without a note?'))return;S.shiftHistory.unshift(record);S.shiftHistory=S.shiftHistory.slice(0,100);S.shift={open:false,cashier:'',opened:null,openingFloat:0,lastClosed:record};logActivity('Shift closed',record.cashier+' · M-Pesa '+mpesa+' + expected cash '+counted+' + expenses '+expenses+' − sales '+total+' = variance '+variance);save();updateShiftBadge();render('shifts');toast('Shift closed and reconciliation saved')}
'@
$ps=$app.IndexOf('function updateShiftExpenseBalance(){');$pe=$app.IndexOf('function updateShiftBadge(){',$ps)
if($ps -lt 0 -or $pe -lt 0){throw 'Shift reconciliation function markers missing'}
$app=$app.Substring(0,$ps)+$preview+[Environment]::NewLine+$close+[Environment]::NewLine+$app.Substring($pe)
$app=$app.Replace('Cash variance (counted cash + expense − expected cash)','Variance (M-Pesa received + expected cash + expenses − today''s sales)')
$app=$app.Replace('Actual cash counted (KES)','Expected cash (KES)')
$app=$app.Replace('Enter drawer count','Enter expected cash amount')
$app=$app.Replace('value="${money(shiftExpenses-expected)}" readonly','value="${money(shiftExpenses-total)}" readonly')
$app=$app.Replace("'Stock Controller':['products','stock']","'Stock Controller':['products','stock','dispatch']")
Set-Content -LiteralPath $appPath -Value $app -NoNewline -Encoding utf8
node --check $appPath
if($LASTEXITCODE -ne 0){throw 'Priority repair JavaScript syntax validation failed'}
Write-Host 'Priority repairs applied and JavaScript syntax passed.'
