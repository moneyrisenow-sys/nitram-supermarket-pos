$ErrorActionPreference = 'Stop'
$project = Join-Path $env:GITHUB_WORKSPACE 'NITRAM_TAURI_SQLITE_PROJECT'
$appPath = Join-Path $project 'dist/app.js'
$app = Get-Content -LiteralPath $appPath -Raw

# 1. Same computer: the sender's own record must not block the Cashier from receiving it.
$old = @'
if(S.stockDispatches.some(x=>x.dispatchId===data.dispatchId))throw new Error('This dispatch has already been imported.');
'@
$new = @'
const known=S.stockDispatches.find(x=>x.dispatchId===data.dispatchId);if(known){if(known.role!=='sender'||known.acknowledgement||known.status==='received')throw new Error('This dispatch has already been received.');receiveLocalDispatch(known.dispatchId);return}
'@
if (-not $app.Contains($old)) { throw 'Duplicate dispatch check not found.' }
$app = $app.Replace($old,$new)

# 2. Move the quantity verification window into a function that both entry points use.
$start = $app.IndexOf('const prepared=data.items.map(x=>{const p=prod(String(x.productId))')
$end = $app.IndexOf('}catch(err){toast(err.message', $start)
if ($start -lt 0 -or $end -lt 0) { throw 'Receipt verification window not found.' }
$body = $app.Substring($start,$end-$start)
$app = $app.Substring(0,$start) + '_nitramShowReceiptCheck(data);' + [Environment]::NewLine + ' ' + $app.Substring($end)
$head = @'
function receiveLocalDispatch(id){
 if(S.activeRole!=='Cashier')return toast('Only the Cashier account can receive stock dispatches.');
 const record=(S.stockDispatches||[]).find(x=>x.dispatchId===id&&x.role==='sender');
 if(!record||record.acknowledgement||record.status==='received')return toast('This dispatch has already been received.');
 try{_nitramShowReceiptCheck(record)}catch(err){toast(err.message||'Could not open dispatch. No stock was changed.')}
}
function _nitramShowReceiptCheck(data){
'@
$marker = 'function confirmStockDispatchReceipt(){'
if (-not $app.Contains($marker)) { throw 'Receipt confirmation function not found.' }
$app = $app.Replace($marker,$head + [Environment]::NewLine + ' ' + $body + [Environment]::NewLine + '}' + [Environment]::NewLine + $marker)

# 3. Confirmation: never add stock twice, and update the existing record on the same computer.
$old = @'
const data=window.pendingStockDispatch;if(!data)return toast('No pending dispatch to receive');
'@
$new = @'
const data=window.pendingStockDispatch;if(!data)return toast('No pending dispatch to receive');
 if(S.activeRole!=='Cashier')return toast('Only the Cashier account can receive stock dispatches.');
 const known=(S.stockDispatches||[]).find(x=>x.dispatchId===data.dispatchId);if(known&&(known.role!=='sender'||known.acknowledgement||known.status==='received'))return toast('This dispatch has already been received.');
'@
if (-not $app.Contains($old)) { throw 'Receipt confirmation guard point not found.' }
$app = $app.Replace($old,$new)

$old = @'
S.stockDispatches=S.stockDispatches||[];S.stockDispatches.unshift({dispatchId:data.dispatchId,sender:data.sender||'Owner',receiver:data.receiver||'',
'@
$new = @'
S.stockDispatches=S.stockDispatches||[];if(known)Object.assign(known,{acknowledgedAt:ack.acknowledgedAt,status:discrepancies.length?'received-with-discrepancy':'received',acknowledgement:ack});else S.stockDispatches.unshift({dispatchId:data.dispatchId,sender:data.sender||'Owner',receiver:data.receiver||'',
'@
if (-not $app.Contains($old)) { throw 'Receipt record update point not found.' }
$app = $app.Replace($old,$new)

# An acknowledgement file is only needed when the Owner uses a different computer.
$old = @'
const blob=new Blob([JSON.stringify(ack,null,2)]
'@
$new = @'
if(known){window.pendingStockDispatch=null;closeModal();render('dispatch');return toast('Receipt confirmed. Stock updated.')}
 const blob=new Blob([JSON.stringify(ack,null,2)]
'@
if (-not $app.Contains($old)) { throw 'Acknowledgement download point not found.' }
$app = $app.Replace($old,$new)
$old = @'
window.pendingStockDispatch=null;closeModal();render('stock');toast(discrepancies.length
'@
$new = @'
window.pendingStockDispatch=null;closeModal();render('dispatch');toast(discrepancies.length
'@
if (-not $app.Contains($old)) { throw 'Post-receipt screen update not found.' }
$app = $app.Replace($old,$new)

# 4. Put a Confirm receipt button on every dispatch still waiting on this computer.
$old = @'
((x.acknowledgement||x.status==='received')?'Received':'Awaiting acknowledgement')
'@
$new = @'
((x.acknowledgement||x.status==='received')?'Received':'Awaiting acknowledgement'+(x.role!=='sender'?'':cashier?' <button class=btn data-dispatch-id="'+escapeScanHtml(x.dispatchId)+'" onclick="receiveLocalDispatch(this.dataset.dispatchId)">Confirm receipt</button>':'<small class=muted style="display:block">Switch to a Cashier user to confirm</small>'))
'@
if (-not $app.Contains($old)) { throw 'Dispatch history status column not found.' }
$app = $app.Replace($old,$new)

# 5. CSV dispatch files failed to open: wait for the text before editing it.
$old = @'
_nitramParseDelimited(await file.text().replace(/^\ufeff/,''),',')
'@
$new = @'
_nitramParseDelimited((await file.text()).replace(/^\ufeff/,''),',')
'@
if (-not $app.Contains($old)) { throw 'CSV dispatch parser not found.' }
$app = $app.Replace($old,$new)

Set-Content -LiteralPath $appPath -Value $app -NoNewline -Encoding utf8
node --check $appPath
if ($LASTEXITCODE -ne 0) { throw 'JavaScript syntax validation failed after same-computer receipt patch.' }
Write-Host 'Added Confirm receipt button and fixed same-computer dispatch receipt.'
