// Behaviour tests for the Owner's recovery backup, and for the guards on Restore Backup and Reset Demo Data.
//
// LABEL: SIMULATED. No KRA, no Safaricom. What is REAL here: the browser, the app's own screens, the encryption
// (the browser's own AES-GCM / PBKDF2), the files that are downloaded and uploaded, and the ledger, which is the real
// ledger.sql running on real SQLite (through ledger_helper.py). What is SYNTHETIC: the invoice and payment records
// put into the ledger to be backed up. "Two computers" are two separate browser pages with two separate ledgers.
//
//   node .github/tests/recovery.behaviour.cjs path/to/dist [part of a test name]
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('playwright-core'); }

const dist = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT/dist');
const only = process.argv[3] || '';
const TOKEN = 'test-token';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const PASS = 'correct horse battery staple';
const SECRETS = { 'kra.cmcKey': 'CMCKEY-SECRET-0123456789abcdef', 'mpesa.consumerSecret': 'DARAJA-SECRET-ZZZ-9876543210', 'mpesa.passkey': 'PASSKEY-SECRET-QQQ-1122334455' };
const MARKERS = ['254711000009', 'SIGNATURE000A001', 'P051234567Z', 'NLJ7RT61SV'];   // personal or fiscal text that must never appear readable in the file

function serve() {
  const db = { state: null, deletes: 0 };
  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (req.url === '/health') return send(200, '{"ok":true}');
    if (req.url === '/state') {
      if (req.method === 'GET') return send(200, db.state ?? 'null');
      if (req.method === 'DELETE') { db.deletes++; db.state = null; return send(200, '{"ok":true}'); }
      let body = ''; req.setEncoding('utf8'); req.on('data', c => (body += c));
      return req.on('end', () => { db.state = body; send(200, '{"ok":true,"revision":1}'); });
    }
    const file = path.join(dist, path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '') || 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return send(404, 'not found', 'text/plain');
    send(200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, db })));
}
function startLedger(file) {
  const py = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-I', path.join(__dirname, 'ledger_helper.py'), file], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = []; let buffer = '';
  py.stdout.setEncoding('utf8');
  py.stdout.on('data', chunk => {
    buffer += chunk; let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      const w = waiting.shift();
      if (w) { const r = JSON.parse(line); r.error !== undefined ? w.reject(new Error(r.error)) : w.resolve(r.ok); }
    }
  });
  return { call: (op, args) => new Promise((resolve, reject) => { waiting.push({ resolve, reject }); py.stdin.write(JSON.stringify({ op, args: typeof args === 'string' ? args : JSON.stringify(args || {}) }) + '\n'); }), stop: () => { try { py.stdin.end(); py.kill(); } catch {} } };
}
async function native(till, command, a) {
  try {
    if (command === 'secret_set') { till.secrets.set(a.name, a.value); return { ok: null }; }
    if (command === 'secret_delete') { till.secrets.delete(a.name); return { ok: null }; }
    if (command === 'secret_status') return { ok: { names: [...till.secrets.keys()], relay_host: null } };
    if (command === 'ledger_call') {
      try { return { ok: await till.ledgerProc.call(a.op, a.args) }; } catch (e) { return { __err: String(e.message || e) }; }
    }
    return { ok: 'ok' };
  } catch (e) { return { __err: { kind: 'io', message: String(e && e.message || e) } }; }
}

let browser;
async function openTill(opts = {}) {
  const { server, db } = await serve();
  if (opts.state) db.state = opts.state;
  const secrets = new Map(Object.entries(SECRETS));
  const ledgerFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nitram-rec-')), 'nitram-pos.sqlite3');
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  await context.addInitScript(([p, t]) => {
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'storage_info') return { port: p, token: t };
      const r = await window.__native(command, args || {});
      if (r && r.__err !== undefined) throw r.__err;
      return r ? r.ok : null;
    } } };
  }, [port, TOKEN]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [], dialogs = [];
  const till = {
    page, db, errors, secrets, dialogs, promptText: '', accept: true, ledgerFile, ledgerProc: startLedger(ledgerFile),
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    L: async (op, args) => JSON.parse(await till.ledgerProc.call(op, args || {})),
    ready: async () => { await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 }); await page.waitForTimeout(300); },
    toasts: () => page.evaluate(() => window.__toasts.splice(0)),
    close: async () => { await context.close(); server.close(); till.ledgerProc.stop(); },
  };
  await page.exposeFunction('__native', (command, args) => native(till, command, args));
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('dialog', d => { dialogs.push({ type: d.type(), message: d.message() }); till.accept ? d.accept(till.promptText) : d.dismiss(); });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await till.ready();
  await page.evaluate(() => { window.__toasts = []; const original = toast; toast = m => { window.__toasts.push(String(m)); original(m); }; S.requireShift = false; save(); });
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}

// ---------- synthetic records in the real ledger ----------
async function seed(till, { upTo = 3, extra = false } = {}) {
  const L = till.L;
  const pa = (i, data) => ({ id: 'pa' + i, idem: 'idem-' + i, sale_ref: '00020' + i, data: Object.assign({ amount: 120, phone: '254711000009' }, data) });
  await L('pay_create', pa(1)); await L('pay_create', pa(2)); await L('pay_create', pa(3));
  await L('pay_update', { id: 'pa1', from: ['initiating'], to: 'matched', checkout_id: 'ws_CO_1', patch: { mpesaReceipt: 'NLJ7RT61SV' }, event: { name: 'matched', detail: { sale: '000201' } } });
  await L('pay_update', { id: 'pa2', from: ['initiating'], to: 'awaiting_confirmation', checkout_id: 'ws_CO_2', patch: {} });
  await L('cb_put', { checkout_id: 'ws_CO_1', body: '{"ResultCode":0}' }); await L('cb_put', { checkout_id: 'ws_CO_1', body: '{"ResultCode":0}' });
  const inv = (ref, kind = 'sale', req = {}) => ({ id: 'fd-' + ref, local_ref: ref, doc_type: kind, env: 'sandbox', bhf: '00', data: { request: Object.assign({ tin: 'P051234567Z', totAmt: 120 }, req) } });
  for (const r of ['000201', '000202', '000203']) await L('fiscal_create', inv(r));
  await L('fiscal_update', { id: 'fd-000201', from: ['awaiting'], to: 'submitted', patch: {} });
  await L('fiscal_update', { id: 'fd-000201', from: ['submitted'], to: 'accepted', patch: { response: { rcptSign: 'SIGNATURE000A001', curRcptNo: 1, totRcptNo: 1 } }, event: { name: 'accepted', detail: { receipt: 1 } } });
  await L('fiscal_update', { id: 'fd-000202', from: ['awaiting'], to: 'submitted', patch: {} });
  await L('fiscal_update', { id: 'fd-000202', from: ['submitted'], to: 'unknown', patch: { note: 'timeout' } });
  await L('fiscal_update', { id: 'fd-000203', from: ['awaiting'], to: 'rejected', patch: { rejection: { code: '921' } } });
  await L('fiscal_create', inv('000201-CN~1', 'credit_note', { orgInvcNo: 1, totAmt: 60 }));
  await L('kv_set', { key: 'item:T1', value: { cd: 'KE2NTU0000001', seq: 1 } });
  await L('kv_set', { key: 'sync:codes', value: { lastReqDt: '20261210080000' } });
  if (extra) { await L('fiscal_create', inv('000210')); await L('fiscal_create', inv('000211')); }
}
const sale = (id, receipt, over) => Object.assign({ id, receipt, date: new Date().toLocaleString(), timestamp: Date.now(), items: [], total: 120, payment: 'Cash', cashier: 'Test' }, over || {});
async function summary(till) { return till.L('rec_summary'); }
async function dataTab(till) {
  await till.js(() => { S.activeRole = 'Owner'; S.settingsTab = 'data'; render('settings'); });
  await till.page.waitForFunction(() => { const b = document.getElementById('recStatus'); return b && b.innerText !== 'Reading…'; });
}
// Runs the Create dialog through the real screen and returns the downloaded file's text.
async function createFile(till, pass = PASS, file = path.join(os.tmpdir(), 'nitram-rec-' + Math.random().toString(36).slice(2) + '.nitramrec')) {
  await till.js(() => nitramRecOpen('create'));
  await till.page.fill('#recPass1', pass); await till.page.fill('#recPass2', pass); await till.page.check('#recOk');
  const [dl] = await Promise.all([till.page.waitForEvent('download', { timeout: 60000 }), till.page.click('#recGo')]);
  await dl.saveAs(file);
  await till.page.waitForFunction(() => /Done\./.test(document.getElementById('recDlgBody').innerText), null, { timeout: 60000 });
  return { file, text: fs.readFileSync(file, 'utf8'), name: dl.suggestedFilename() };
}
async function readDialog(till, mode, file, pass) {
  await till.js(m => nitramRecOpen(m), mode);
  await till.page.setInputFiles('#recFile', file); await till.page.fill('#recPass1', pass);
  await till.page.click('#recGo');
  await till.page.waitForFunction(() => {
    const b = document.getElementById('recDlgBody'); if (!b) return false;
    if (/The file is complete and the passphrase is right/.test(b.innerText)) return true;
    const s = document.getElementById('recSay'); return !!s && !!s.innerText && !/Reading and checking/.test(s.innerText);
  }, null, { timeout: 60000 });
  await till.wait(100);
  return till.page.innerText('#recDlgBody');
}
// everything a restore must not change: the counts, the counters, every invoice and every payment (the settings store also holds notes about restores, so it is left out)
const everythingOf = async till => { const s = await till.L('rec_summary'); delete s.kv; return JSON.stringify(s) + JSON.stringify(await till.L('fiscal_list', { limit: 1000 })) + JSON.stringify(await till.L('pay_list', { limit: 1000 })); };

const tests = {
  async 'Only the Owner can reach the recovery backup'(till) {
    await seed(till);
    await till.js(() => { S.activeRole = 'Cashier'; S.settingsTab = 'data'; });
    await till.js(() => nitramRecOpen('create'));
    check('a cashier is told it is for the Owner, and no dialog opens', (await till.toasts()).some(t => /Only the Owner/.test(t)) && !(await till.page.$('#recDlg')));
    check('the panel is not drawn for a cashier', (await till.js(() => nitramRecoveryPanel())) === '');
    await dataTab(till);
    check('the Owner sees the panel in Settings, Data', (await till.page.innerText('#recPanel')).includes('Payment and tax records: recovery backup'));
    check('it warns, because records exist and no recovery backup has been made', (await till.page.innerText('#recStatus')).includes('No recovery backup has been made') && (await till.page.innerText('#recStatus')).includes('Make one now'));
    check('and shows the next invoice number', /Next KRA invoice number \(sandbox, branch 00\): 5\b/.test(await till.page.innerText('#recCounter')));
  },

  async 'Creating a backup: the passphrase rules, the file is encrypted, and it holds no secret'(till) {
    await seed(till);
    await dataTab(till);
    await till.js(() => nitramRecOpen('create'));
    const tryOnce = async (a, b, ticked) => { await till.page.fill('#recPass1', a); await till.page.fill('#recPass2', b); if (ticked) await till.page.check('#recOk'); else await till.page.uncheck('#recOk'); await till.page.click('#recGo'); await till.wait(150); return till.page.innerText('#recSay'); };
    check('a short passphrase is refused', (await tryOnce('short', 'short', true)).includes('at least 10'));
    check('a repeated character is refused', (await tryOnce('aaaaaaaaaaaa', 'aaaaaaaaaaaa', true)).includes('too easy'));
    check('two different entries are refused', (await tryOnce(PASS, PASS + 'x', true)).includes('not the same'));
    check('without the "written down" box ticked it is refused', (await tryOnce(PASS, PASS, false)).includes('tick the box'));
    await till.js(() => nitramRecDialogOff());
    const made = await createFile(till);
    check('the file has a clear name with the date', /^Nitram_Recovery_\d{4}-\d{2}-\d{2}_\d{4}\.nitramrec$/.test(made.name), made.name);
    check('it starts with the NITRAM recovery marker', made.text.startsWith('NITRAM-RECOVERY-1\n'));
    check('nothing readable is in it: no phone number, signature, PIN, receipt or reference', MARKERS.every(m => !made.text.includes(m)) && !made.text.includes('000201') && !made.text.includes('sandbox'));
    check('the passphrase is not in it', !made.text.includes(PASS));
    const readable = await till.js(async ([text, pass]) => JSON.stringify(await nitramRecRead(text, pass)), [made.text, PASS]);
    check('no Safaricom or KRA secret is inside, even after it is decrypted', Object.values(SECRETS).every(s => !readable.includes(s)));
    check('but the records are: invoices, signature, payments, counters', readable.includes('SIGNATURE000A001') && readable.includes('NLJ7RT61SV') && readable.includes('"next":5'));
    await dataTab(till);
    const status = await till.page.innerText('#recStatus');
    check('the panel now shows when the last recovery backup was made, with nothing new since', status.includes('Last recovery backup') && status.includes(made.name) && status.includes('0 records have been added since'));
    check('and the warning colour is gone', await till.js(() => document.getElementById('recStatus').style.color) === '');
    await till.L('fiscal_create', { id: 'fd-000300', local_ref: '000300', doc_type: 'sale', env: 'sandbox', bhf: '00', data: { request: {} } });
    await dataTab(till);
    check('later records are counted as "added since"', /[1-9]\d* records have been added since/.test(await till.page.innerText('#recStatus')));
    check('the file name and time are kept in the ledger, with no passphrase', JSON.stringify((await till.L('kv_get', { key: 'recovery:last' })).value).includes(made.name) && !JSON.stringify((await till.L('kv_get', { key: 'recovery:last' })).value).includes(PASS));
  },

  async 'A damaged, cut, altered or wrongly locked file is refused before anything changes'(till) {
    await seed(till);
    await dataTab(till);
    const made = await createFile(till);
    await till.js(() => nitramRecDialogOff());
    const before = await everythingOf(till);
    const variants = {
      'the wrong passphrase': [made.text, PASS + '!', /wrong, or the file is damaged/],
      'a file with its last line cut off': [made.text.trimEnd().split('\n').slice(0, -1).join('\n') + '\n', PASS, /incomplete|damaged/],
      'a file with a piece missing in the middle': [(() => { const l = made.text.trimEnd().split('\n'); l.splice(3, 1); return l.join('\n') + '\n'; })(), PASS, /damaged|incomplete/],
      'a file with two pieces swapped': [(() => { const l = made.text.trimEnd().split('\n'); [l[2], l[3]] = [l[3], l[2]]; return l.join('\n') + '\n'; })(), PASS, /damaged|wrong/],
      'a file with one character changed': [(() => { const l = made.text.trimEnd().split('\n'); const x = l[3]; l[3] = x.slice(0, 40) + (x[40] === 'A' ? 'B' : 'A') + x.slice(41); return l.join('\n') + '\n'; })(), PASS, /damaged|changed/],
      'a text file that is not a recovery file': ['hello\nworld\n', PASS, /not a NITRAM recovery file/],
    };
    for (const [name, [text, pass, expect]] of Object.entries(variants)) {
      const f = path.join(os.tmpdir(), 'nitram-bad-' + Math.random().toString(36).slice(2) + '.nitramrec');
      fs.writeFileSync(f, text);
      const said = await readDialog(till, 'restore', f, pass);
      check(name + ' is refused with a reason', expect.test(said) && !said.includes('Merge into this computer'), said.slice(0, 160));
      await till.js(() => nitramRecDialogOff());
    }
    check('and nothing at all changed in the records', (await everythingOf(till)) === before);
  },

  async 'A new computer gets everything back, exactly, and carries on numbering'(a) {
    await seed(a);
    await a.js(([sales]) => { S.sales.unshift(...sales); save(); }, [[sale('s201', '000201', { etims: { status: 'accepted', docId: 'fd-000201', invcNo: 1, rcptSign: 'SIGNATURE000A001' } })]]);
    await dataTab(a);
    const made = await createFile(a);
    const aDocs = (await a.L('fiscal_list', { limit: 100 })).rows, aPay = (await a.L('pay_list', { limit: 100 })).rows;
    const aEvents = {}; for (const d of aDocs) aEvents[d.id] = (await a.L('fiscal_events', { id: d.id })).rows.map(e => e.name);
    const b = await openTill();
    try {
      check('the new computer starts empty', (await summary(b)).docs === 0 && (await summary(b)).payments === 0);
      const said = await readDialog(b, 'restore', made.file, PASS);
      check('the file is read and described before anything changes', said.includes('The file is complete and the passphrase is right') && said.includes('4 KRA invoices and credit notes') && said.includes('3 M-Pesa payments'), said.slice(0, 300));
      check('and the new computer is still empty at this point', (await summary(b)).docs === 0);
      await b.page.click('button:has-text("Cancel")');
      check('cancelling changes nothing', (await summary(b)).docs === 0 && !(await b.page.$('#recDlg')));
      await readDialog(b, 'restore', made.file, PASS);
      await b.page.click('#recGo');
      await b.page.waitForFunction(() => /Done\. Nothing was deleted/.test(document.getElementById('recDlgBody').innerText), null, { timeout: 60000 });
      const done = await b.page.innerText('#recDlgBody');
      check('it says what was added and that nothing was deleted', done.includes('4 KRA invoices added') && done.includes('3 M-Pesa payments added'), done.slice(0, 400));
      check('it tells the Owner the next invoice number and what to check with KRA', done.includes('Next KRA invoice number on this computer: 5') && done.includes('Raise the next invoice number'));
      check('and that the keys are not in the file', done.includes('not in recovery files'));
      const bDocs = (await b.L('fiscal_list', { limit: 100 })).rows, bPay = (await b.L('pay_list', { limit: 100 })).rows;
      check('every invoice is back with the same number, state and KRA signature', JSON.stringify(bDocs.map(d => [d.id, d.invc_no, d.status, d.data])) === JSON.stringify(aDocs.map(d => [d.id, d.invc_no, d.status, d.data])));
      check('every payment is back with its state and Safaricom receipt', JSON.stringify(bPay.map(p => [p.id, p.status, p.checkout_id, p.data])) === JSON.stringify(aPay.map(p => [p.id, p.status, p.checkout_id, p.data])));
      const bEvents = {}; for (const d of bDocs) bEvents[d.id] = (await b.L('fiscal_events', { id: d.id })).rows.map(e => e.name);
      check('the whole history of each invoice is back, in order', JSON.stringify(bEvents) === JSON.stringify(aEvents));
      check('the item codes and the last code-list date are back', (await b.L('kv_get', { key: 'item:T1' })).value.cd === 'KE2NTU0000001' && (await b.L('kv_get', { key: 'sync:codes' })).value.lastReqDt === '20261210080000');
      const cbs = (await b.L('rec_export_cb', { limit: 10 })).rows;   // (the app may already have handled it, so the handled flag is not compared)
      check('a callback that was received twice is still one record, and remembers it came twice', cbs.length === 1 && cbs[0].dup_count === 1, cbs);
      const next = (await b.L('fiscal_create', { id: 'fd-new', local_ref: '000400', doc_type: 'sale', env: 'sandbox', bhf: '00', data: { request: {} } })).row.invc_no;
      check('the next invoice continues at 5: no number is used twice', next === 5, next);
      const sumBefore = await everythingOf(b);
      await readDialog(b, 'restore', made.file, PASS); await b.page.click('#recGo');
      await b.page.waitForFunction(() => /Done\. Nothing was deleted/.test(document.getElementById('recDlgBody').innerText), null, { timeout: 60000 });
      check('restoring the same file again changes nothing and lowers nothing', (await everythingOf(b)) === sumBefore);
      check('the restore is itself recorded', (await b.L('kv_list', { prefix: 'recovery:restored:' })).rows.length === 2);
      check('and in the activity log', (await b.js(() => (S.activityLog || []).some(x => /Recovery backup merged/.test(x.action)))));
    } finally { await b.close(); }
  },

  async 'A restore can never roll back this computer: newer records, higher counters and accepted invoices stay'(a) {
    await seed(a);
    await dataTab(a);
    const old = await createFile(a);
    // this computer carries on after the backup was made
    for (const r of ['000210', '000211', '000212']) await a.L('fiscal_create', { id: 'fd-' + r, local_ref: r, doc_type: 'sale', env: 'sandbox', bhf: '00', data: { request: { totAmt: 5 } } });
    await a.L('fiscal_update', { id: 'fd-000202', from: ['unknown'], to: 'accepted', patch: { response: { rcptSign: 'SIGNATURE000B002', curRcptNo: 2 } }, event: { name: 'accepted' } });
    await a.L('fiscal_update', { id: 'fd-000210', from: ['awaiting'], to: 'submitted', patch: {} });
    await a.L('pay_update', { id: 'pa2', from: ['awaiting_confirmation'], to: 'matched', patch: { mpesaReceipt: 'QWE456' }, event: { name: 'matched' } });
    const before = await everythingOf(a), evBefore = (await a.L('rec_summary'));
    await readDialog(a, 'restore', old.file, PASS); await a.page.click('#recGo');
    await a.page.waitForFunction(() => /Done\. Nothing was deleted/.test(document.getElementById('recDlgBody').innerText), null, { timeout: 60000 });
    const after = await everythingOf(a);
    check('restoring the older file changed no invoice and no payment', after === before);
    check('the invoice counter did not go down', JSON.stringify((await summary(a)).counters) === JSON.stringify(evBefore.counters) && (await summary(a)).counters[0].next === 8);
    check('the invoice that was accepted after the backup is still accepted, with its newer signature', (await a.L('fiscal_get', { id: 'fd-000202' })).row.data.response.rcptSign === 'SIGNATURE000B002');
    check('the payment matched after the backup is still matched', (await a.L('pay_get', { id: 'pa2' })).row.status === 'matched');
    check('no history was lost or doubled', (await summary(a)).fiscal_events === evBefore.fiscal_events && (await summary(a)).payment_events === evBefore.payment_events);
  },

  async 'Two different invoices claiming one invoice number: neither is overwritten, the file\'s one is kept aside for the Owner'(a) {
    await seed(a);
    await dataTab(a);
    const made = await createFile(a);
    const b = await openTill();
    try {
      await b.L('fiscal_create', { id: 'fd-other', local_ref: '000999', doc_type: 'sale', env: 'sandbox', bhf: '00', data: { request: { totAmt: 77 } } });   // took invoice number 1 on this computer
      await readDialog(b, 'restore', made.file, PASS); await b.page.click('#recGo');
      await b.page.waitForFunction(() => /Done\. Nothing was deleted/.test(document.getElementById('recDlgBody').innerText), null, { timeout: 60000 });
      const done = await b.page.innerText('#recDlgBody');
      check('the Owner is told that records conflicted and were kept aside, not overwritten', /conflicted with records already here and were kept aside/.test(done), done.slice(0, 500));
      const mine = (await b.L('fiscal_get', { id: 'fd-other' })).row;
      check('the invoice that was already here is untouched', mine.invc_no === 1 && mine.local_ref === '000999' && mine.status === 'awaiting');
      const aside = (await b.L('kv_list', { prefix: 'parked:' })).rows;
      check('the file\'s invoice is stored in full, including its KRA signature, and nothing was dropped', aside.length >= 1 && JSON.stringify(aside).includes('SIGNATURE000A001'));
      check('the counter is above every number that exists', (await summary(b)).counters[0].next >= 5);
      await b.page.click('#recDlg button:has-text("OK")'); await b.wait(300);
      await dataTab(b);
      check('the Data tab lists the records kept aside, with a way to download them', (await b.page.innerText('#recParked')).includes('Records kept aside by a restore') && (await b.page.$('#recParked button')) !== null);
      const [dl] = await Promise.all([b.page.waitForEvent('download'), b.page.click('#recParked button')]);
      check('the download holds them', fs.readFileSync(await dl.path(), 'utf8').includes('SIGNATURE000A001'));
      const second = await createFile(b, PASS + ' two');
      const readable = await b.js(async ([t, p]) => JSON.stringify(await nitramRecRead(t, p)), [second.text, PASS + ' two']);
      check('records kept aside travel with the next recovery backup, so they cannot be lost', readable.includes('parked:') && readable.includes('SIGNATURE000A001'));
    } finally { await b.close(); }
  },

  async 'The Owner can raise the next invoice number, never lower it'(till) {
    await seed(till);
    await dataTab(till);
    till.promptText = '40';
    await till.js(() => nitramRecRaise());
    await till.wait(300);
    check('raising to 40 works and is shown', (await summary(till)).counters[0].next === 40 && (await till.page.innerText('#recCounter')).includes('40'));
    till.promptText = '12';
    await till.js(() => nitramRecRaise()); await till.wait(200);
    check('a lower number is refused', (await summary(till)).counters[0].next === 40 && (await till.toasts()).some(t => /higher than 40/.test(t)));
    till.promptText = '99999999';
    await till.js(() => nitramRecRaise()); await till.wait(200);
    check('a number more than a million higher (a typing mistake) is refused', (await summary(till)).counters[0].next === 40);
    till.promptText = 'abc';
    await till.js(() => nitramRecRaise()); await till.wait(200);
    check('text is refused', (await summary(till)).counters[0].next === 40);
    check('the next invoice uses the raised number', (await till.L('fiscal_create', { id: 'fd-r', local_ref: '000500', doc_type: 'sale', env: 'sandbox', bhf: '00', data: { request: {} } })).row.invc_no === 40);
    check('the change is in the activity log', await till.js(() => (S.activityLog || []).some(x => /KRA invoice number raised/.test(x.action))));
  },

  async 'Restore Backup (business data) keeps every sale KRA or Safaricom know about, and the receipt number never goes back'(till) {
    await seed(till);
    // an old business backup: one ordinary sale
    await till.js(([s]) => { S.sales = [s]; S.nextReceipt = 2; save(); }, [sale('s1', '000001')]);
    const backup = await till.js(() => JSON.stringify(nitramBackupState()));
    const file = path.join(os.tmpdir(), 'nitram-business-' + Math.random().toString(36).slice(2) + '.json');
    fs.writeFileSync(file, backup);
    // the shop carries on: a fiscalised sale, a sale with a credit note, a verified M-Pesa sale, a plain sale
    await till.js(([list]) => { S.sales.unshift(...list); S.nextReceipt = 9; save(); }, [[
      sale('s201', '000201', { timestamp: Date.now() + 1000, etims: { status: 'accepted', docId: 'fd-000201', invcNo: 1, rcptSign: 'SIGNATURE000A001' } }),
      sale('s202', '000202', { timestamp: Date.now() + 2000, payment: 'M-Pesa', paymentDetails: { verified: true, checkoutRequestId: 'ws_CO_1', attemptId: 'pa1' } }),
      sale('s203', '000203', { timestamp: Date.now() + 3000, creditNotes: [{ type: 'credit_note', invcNo: 4 }], etims: { status: 'accepted', docId: 'fd-000201' } }),
      sale('s204', '000204', { timestamp: Date.now() + 4000 })]]);
    const ledgerBefore = await everythingOf(till);
    await dataTab(till);
    const guarded = await till.js(async () => { const d = { products: [], sales: [], held: [], nextReceipt: 2 }; await nitramRestoreConfirm(d); return { next: d.nextReceipt, kept: d.sales.length }; });
    check('the guard itself never lets the next receipt number fall below this computer\'s, and adds the three sales to what is restored', guarded.next === 9 && guarded.kept === 3, guarded);
    till.dialogs.length = 0;
    await till.page.setInputFiles('#restoreFile', file);
    await till.page.waitForEvent('framenavigated', { timeout: 15000 }).catch(() => {});
    await till.ready();
    const msg = till.dialogs.map(d => d.message).join('\n');
    check('the Owner is told that KRA and payment records are untouched and that three sales are kept', /NOT changed by this restore/.test(msg) && /3 sale\(s\) already sent to KRA or paid by M-Pesa are NOT in this file/.test(msg), msg.slice(0, 500));
    const kept = await till.js(() => S.sales.map(s => s.receipt));
    check('the fiscalised sale, the M-Pesa sale and the sale with a credit note are all still there', ['000201', '000202', '000203'].every(r => kept.includes(r)), kept);
    check('the old backup\'s own sale is there too, and the plain sale made after the backup is replaced as asked', kept.includes('000001') && !kept.includes('000204'), kept);
    check('the sale keeps its KRA data', await till.js(() => S.sales.find(s => s.id === 's201').etims.rcptSign) === 'SIGNATURE000A001');
    const nr = await till.js(() => S.nextReceipt);
    check('after the restore the local receipt number has not gone back (the app also keeps it above every receipt in use)', nr >= 9, nr);
    check('the payment and KRA records are exactly as before', (await everythingOf(till)) === ledgerBefore);
    check('the sales are in time order, newest first', await till.js(() => S.sales.map(s => Number(s.timestamp)).every((t, i, a) => i === 0 || a[i - 1] >= t)));
  },

  async 'Reset Demo Data is refused once KRA or payment records exist, and works on a clean computer'(till) {
    await dataTab(till);
    till.dialogs.length = 0;
    await till.js(() => nitramResetDemo()).catch(() => {});   // the page reloads
    check('on a computer with no KRA or payment records it asks, and resets when confirmed', till.dialogs.some(d => /Reset demo data/.test(d.message)));
    await till.wait(600);
    check('the saved business data was cleared by the reset', till.db.deletes === 1);
  },

  async 'Reset Demo Data is refused when records exist'(till) {
    await seed(till);
    await dataTab(till);
    till.dialogs.length = 0;
    await till.js(() => nitramResetDemo());
    check('the Owner is told why', till.dialogs.some(d => /Reset is not allowed on this computer/.test(d.message) && /4 KRA invoice record/.test(d.message)), till.dialogs);
    check('the saved business data was not touched', till.db.deletes === 0 && till.db.state !== null);
    await till.js(() => { S.activeRole = 'Cashier'; });
    till.dialogs.length = 0;
    await till.js(() => nitramResetDemo());
    check('a cashier cannot reset at all', till.db.deletes === 0 && (await till.toasts()).some(t => /Only the Owner/.test(t)));
  },

  async 'No script errors'(till) {
    await seed(till);
    await dataTab(till);
    const made = await createFile(till);
    await till.js(() => nitramRecDialogOff());
    check('none', till.errors.length === 0, till.errors);
  },
};

(async () => {
  const channel = process.env.NITRAM_BROWSER_CHANNEL;
  browser = await playwright.chromium.launch(channel ? { channel } : {});
  for (const [name, fn] of Object.entries(tests)) {
    if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
    console.log('\n' + name);
    const till = await openTill();
    try { await fn(till); if (till.errors.length) { failures++; console.log('  FAIL script errors: ' + till.errors.join(' | ')); } }
    catch (e) { failures++; console.log('  FAIL test crashed: ' + (e && e.stack || e)); }
    finally { await till.close().catch(() => {}); }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (SIMULATED: synthetic records, no KRA, no Safaricom)`);
  process.exit(failures ? 1 : 0);
})();
