// Behaviour tests for KRA eTIMS (OSCU). They drive the patched app in a real browser against a PRETEND KRA.
//
// LABEL: ALL OF THESE ARE SIMULATED. Nothing here has touched KRA's Sandbox or KRA's real system, and nothing
// here is KRA approval.
//  * the pretend KRA is written in this file from KRA's published OSCU specification v2.0 (field names, lengths,
//    required fields, code tables). It is stricter than the app in places, so a wrong or extra field is caught.
//    It is MY READING of the specification, not KRA's own rules: only the KRA Sandbox can confirm the details
//    the specification leaves open (see the "unproven" list in the pull request).
//  * the invoice ledger is the REAL ledger.sql running on real SQLite (through ledger_helper.py)
//  * the pretend desktop app (network gate, key store) mirrors the rules of the Rust code, which has its own tests
//    (.github/tests/foundation-rust-tests.ps1)
//
//   node .github/tests/etims.behaviour.cjs path/to/dist [part of a test name]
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
const CMC = 'CMCKEY' + '9f8e7d6c5b4a3921'.repeat(3);   // the pretend KRA's communication key: must never be seen anywhere but the key store
const TIN = 'P051234567Z';

// ---------- the pretend database (same as the other behaviour tests) ----------
function serve() {
  const db = { state: null };
  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (req.url === '/health') return send(200, '{"ok":true}');
    if (req.url === '/state') {
      if (req.method === 'GET') return send(200, db.state ?? 'null');
      if (req.method === 'DELETE') { db.state = null; return send(200, '{"ok":true}'); }
      let body = ''; req.setEncoding('utf8'); req.on('data', c => (body += c));
      return req.on('end', () => { db.state = body; send(200, '{"ok":true,"revision":1}'); });
    }
    const file = path.join(dist, path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '') || 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return send(404, 'not found', 'text/plain');
    send(200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, db })));
}

// ---------- the pretend KRA ----------
const TOP = ['tin','bhfId','cmcKey','trdInvcNo','invcNo','orgInvcNo','custTin','custNm','rcptTyCd','pmtTyCd','salesSttsCd','cfmDt','salesDt','stockRlsDt','cnclReqDt','cnclDt','rfdDt','rfdRsnCd','totItemCnt','taxblAmtA','taxblAmtB','taxblAmtC','taxblAmtD','taxblAmtE','taxRtA','taxRtB','taxRtC','taxRtD','taxRtE','taxAmtA','taxAmtB','taxAmtC','taxAmtD','taxAmtE','totTaxblAmt','totTaxAmt','totAmt','prchrAcptcYn','remark','regrId','regrNm','modrId','modrNm','receipt','itemList'];
const TOP_REQ = TOP.filter(k => !['custTin','custNm','pmtTyCd','stockRlsDt','cnclReqDt','cnclDt','rfdDt','rfdRsnCd','remark'].includes(k));
const ITEM = ['itemSeq','itemClsCd','itemCd','itemNm','bcd','pkgUnitCd','pkg','qtyUnitCd','qty','prc','splyAmt','dcRt','dcAmt','isrccCd','isrccNm','isrcRt','isrcAmt','taxTyCd','taxblAmt','totTaxAmt','totAmt'];
const ITEM_REQ = ['itemSeq','itemCd','itemNm','pkgUnitCd','pkg','qtyUnitCd','qty','prc','splyAmt','dcRt','dcAmt','taxTyCd','taxblAmt','totTaxAmt','totAmt'];
const RCPT = ['custTin','custMblNo','rcptPbctDt','trdeNm','adrs','topMsg','btmMsg','prchrAcptcYn'];
const MAXLEN = { tin: 11, bhfId: 2, trdInvcNo: 50, custTin: 11, custNm: 60, rcptTyCd: 5, pmtTyCd: 5, salesSttsCd: 5, cfmDt: 14, salesDt: 8, rfdDt: 14, rfdRsnCd: 5, prchrAcptcYn: 1, regrId: 20, regrNm: 60, modrId: 20, modrNm: 60, itemClsCd: 10, itemCd: 20, itemNm: 200, bcd: 20, pkgUnitCd: 5, qtyUnitCd: 5, taxTyCd: 5, rcptPbctDt: 14, trdeNm: 20, adrs: 200, topMsg: 20, btmMsg: 20, custMblNo: 20 };
const money2 = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
function pretendKra() {
  const st = { installed: false, items: new Map(), invoices: new Map(), received: [], saves: [], inits: [], queue: [], dupMode: '994', requireRegistered: true, counter: 0, credited: new Map(), held: [], codesAt: '20261210080000', fieldsSeen: new Set() };
  const stamp = () => '20261210' + String(100000 + (st.counter % 80000));
  const reply = (res, obj, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const ok = (data, extra) => Object.assign({ resultCd: '000', resultMsg: 'Successful', resultDt: '20261210120000', data }, extra);
  const fail = (code, msg) => ({ resultCd: code, resultMsg: msg, resultDt: '20261210120000', data: null });
  function receiptData(invcNo) {
    const n = [...st.invoices.values()].filter(x => x.accepted).length;
    const data = { curRcptNo: n, totRcptNo: n, intrlData: ('INTRL' + String(invcNo).padStart(4, '0') + 'ABCDEFGHJKLMNPQRSTUV').slice(0, 26), rcptSign: ('SIG' + String(invcNo).padStart(3, '0') + 'ABCDEFGHJKLMNPQRSTUV').slice(0, 16), sdcDateTime: '20261210120' + String(100 + (invcNo % 800)).padStart(3, '0') };
    return data;
  }
  // The rules from the specification, as I read them. Returns the first thing that is wrong.
  function checkSale(b) {
    for (const k of Object.keys(b)) if (!TOP.includes(k)) return 'unknown field ' + k;
    for (const k of TOP_REQ) if (b[k] === undefined || b[k] === null) return 'missing required field ' + k;
    for (const k of Object.keys(MAXLEN)) if (b[k] !== undefined && String(b[k]).length > MAXLEN[k]) return k + ' is too long';
    if (b.tin !== TIN || b.bhfId !== '00') return 'tin or bhfId does not match the device';
    if (!Number.isInteger(b.invcNo) || b.invcNo < 1 || !Number.isInteger(b.orgInvcNo)) return 'invcNo and orgInvcNo must be whole numbers';
    if (!/^\d{14}$/.test(b.cfmDt) || !/^\d{8}$/.test(b.salesDt) || b.cfmDt.slice(0, 8) !== b.salesDt) return 'cfmDt / salesDt format';
    if (!['S', 'R'].includes(b.rcptTyCd)) return 'rcptTyCd must be S or R';
    if (b.pmtTyCd !== undefined && !['01', '02', '03', '04', '05', '06', '07'].includes(b.pmtTyCd)) return 'pmtTyCd not in the payment table';
    if (b.salesSttsCd !== '02') return 'salesSttsCd';
    if (b.prchrAcptcYn !== 'N' && b.prchrAcptcYn !== 'Y') return 'prchrAcptcYn';
    if (b.custTin !== undefined && !/^[A-Z]\d{9}[A-Z]$/.test(b.custTin)) return 'custTin is not a KRA PIN';
    const r = b.receipt || {};
    for (const k of Object.keys(r)) if (!RCPT.includes(k)) return 'unknown receipt field ' + k;
    if (!/^\d{14}$/.test(r.rcptPbctDt || '') || !r.prchrAcptcYn) return 'receipt.rcptPbctDt / prchrAcptcYn';
    const L = b.itemList;
    if (!Array.isArray(L) || !L.length || b.totItemCnt !== L.length) return 'itemList / totItemCnt';
    const sums = { A: [0, 0], B: [0, 0], C: [0, 0], D: [0, 0], E: [0, 0] };
    let tot = 0;
    for (const [i, it] of L.entries()) {
      for (const k of Object.keys(it)) if (!ITEM.includes(k)) return 'unknown item field ' + k;
      for (const k of ITEM_REQ) if (it[k] === undefined || it[k] === null) return 'item ' + (i + 1) + ' missing ' + k;
      for (const k of Object.keys(MAXLEN)) if (it[k] !== undefined && String(it[k]).length > MAXLEN[k]) return 'item ' + k + ' is too long';
      if (it.itemSeq !== i + 1) return 'itemSeq must count 1,2,3';
      for (const k of ['pkg', 'qty', 'prc', 'splyAmt', 'dcRt', 'dcAmt', 'taxblAmt', 'totTaxAmt', 'totAmt']) if (!money2(it[k])) return 'item ' + k + ' must be a number with at most 2 decimals';
      if (!sums[it.taxTyCd]) return 'taxTyCd';
      if (it.qty <= 0 || it.prc <= 0) return 'qty and prc must be positive';
      if (Math.abs(it.splyAmt - it.prc * it.qty) > 0.005) return 'splyAmt is not prc x qty';
      if (Math.abs(it.totAmt - (it.splyAmt - it.dcAmt)) > 0.005) return 'totAmt is not splyAmt - dcAmt';
      if (Math.abs(it.taxblAmt + it.totTaxAmt - it.totAmt) > 0.005) return 'taxblAmt + totTaxAmt is not totAmt';
      const rate = b['taxRt' + it.taxTyCd];
      if (Math.abs(it.totTaxAmt - Math.round(it.totAmt * rate / (100 + rate) * 100) / 100) > 0.011) return 'tax is not the tax part of a tax-inclusive price';
      sums[it.taxTyCd][0] += it.taxblAmt; sums[it.taxTyCd][1] += it.totTaxAmt; tot += it.totAmt;
      if (st.requireRegistered && !st.items.has(it.itemCd)) return 'item ' + it.itemCd + ' is not registered';
    }
    for (const k of Object.keys(sums)) {
      if (!money2(b['taxblAmt' + k]) || !money2(b['taxAmt' + k]) || !money2(b['taxRt' + k])) return 'header amounts for ' + k;
      if (Math.abs(b['taxblAmt' + k] - sums[k][0]) > 0.005 || Math.abs(b['taxAmt' + k] - sums[k][1]) > 0.005) return 'header tax amounts for ' + k + ' are not the sum of the items';
    }
    if (Math.abs(b.totAmt - tot) > 0.005) return 'totAmt is not the sum of the items';
    if (Math.abs(b.totTaxAmt - Object.values(sums).reduce((n, x) => n + x[1], 0)) > 0.005 || Math.abs(b.totTaxblAmt - Object.values(sums).reduce((n, x) => n + x[0], 0)) > 0.005) return 'totTaxAmt / totTaxblAmt';
    if (b.rcptTyCd === 'S' && b.orgInvcNo !== 0) return 'a sale must have orgInvcNo 0';
    if (b.rcptTyCd === 'R') {
      const orig = st.invoices.get(b.orgInvcNo);
      if (!orig || !orig.accepted || orig.req.rcptTyCd !== 'S') return 'orgInvcNo does not match an accepted sale';
      if (!['01', '02', '03', '04', '05', '06'].includes(b.rfdRsnCd) || !/^\d{14}$/.test(b.rfdDt || '')) return 'a credit note needs rfdRsnCd and rfdDt';
      for (const it of L) {
        const sold = orig.req.itemList.find(x => x.itemCd === it.itemCd);
        if (!sold) return 'credit note item was not on the original invoice';
        const key = b.orgInvcNo + '|' + it.itemCd, done = st.credited.get(key) || 0;
        if (done + it.qty > sold.qty) return 'credit note quantity is more than was sold';
      }
    }
    return '';
  }
  const server = http.createServer((req, res) => {
    let raw = ''; req.setEncoding('utf8'); req.on('data', c => (raw += c));
    req.on('end', async () => {
      const p = req.url.split('?')[0].replace('/etims-api', '');
      let b; try { b = JSON.parse(raw); } catch { return reply(res, fail('911', 'No request full text')); }
      st.received.push({ path: p, method: req.method, headers: req.headers, body: b });
      if (p === '/selectInitOsdcInfo') {
        st.inits.push(b);
        if (b.tin !== TIN || b.bhfId !== '00' || b.dvcSrlNo !== 'DEV-0001') return reply(res, fail('901', 'Not a valid device'));
        if (st.installed) return reply(res, fail('902', 'Device already installed'));
        st.installed = true;
        return reply(res, ok({ info: { tin: TIN, taxprNm: 'TEST TRADER LTD', bsnsActv: 'Retail', bhfId: '00', bhfNm: 'Head Office', bhfOpenDt: '20200101', hqYn: 'Y', dvcId: 'DVC0001', sdcId: 'KRACU0100000001', mrcNo: 'KRAMW010001', cmcKey: CMC } }));
      }
      if (b.cmcKey !== CMC || b.tin !== TIN) return reply(res, fail('901', 'Not a valid device'));
      if (p === '/selectCodeList') {
        if (!/^\d{14}$/.test(b.lastReqDt || '')) return reply(res, fail('910', 'Request parameter error'));
        if (b.lastReqDt >= st.codesAt) return reply(res, fail('001', 'No search result'));
        return reply(res, ok({ clsList: [
          { cdCls: '04', cdClsNm: 'Taxation Type', useYn: 'Y', dtlList: [{ cd: 'A', cdNm: 'A-Exempt', useYn: 'Y' }, { cd: 'B', cdNm: 'B-16.00%', userDfnCd1: '16', useYn: 'Y' }, { cd: 'C', cdNm: 'C-0%', useYn: 'Y' }, { cd: 'D', cdNm: 'D-Non-VAT', useYn: 'Y' }, { cd: 'E', cdNm: 'E-8.00%', userDfnCd1: '8', useYn: 'Y' }] },
          { cdCls: '10', cdClsNm: 'Quantity Unit', useYn: 'Y', dtlList: [{ cd: 'U', cdNm: 'Pieces/item [Number]', useYn: 'Y' }, { cd: 'KG', cdNm: 'Kilogram', useYn: 'Y' }] },
          { cdCls: '17', cdClsNm: 'Packaging Unit', useYn: 'Y', dtlList: [{ cd: 'NT', cdNm: 'Net', useYn: 'Y' }, { cd: 'BA', cdNm: 'Barrel', useYn: 'Y' }] } ] }, { resultDt: st.codesAt }));
      }
      if (p === '/saveItem') {
        const need = ['itemClsCd', 'itemCd', 'itemTyCd', 'itemNm', 'orgnNatCd', 'pkgUnitCd', 'qtyUnitCd', 'taxTyCd', 'dftPrc', 'isrcAplcbYn', 'useYn', 'regrId', 'regrNm', 'modrId', 'modrNm'];
        const known = need.concat(['tin', 'bhfId', 'cmcKey', 'itemStdNm', 'btchNo', 'bcd', 'grpPrcL1', 'grpPrcL2', 'grpPrcL3', 'grpPrcL4', 'grpPrcL5', 'addInfo', 'sftyQty']);
        for (const k of Object.keys(b)) if (!known.includes(k)) return reply(res, fail('910', 'unknown field ' + k));
        for (const k of need) if (b[k] === undefined || b[k] === '') return reply(res, fail('910', 'missing required field ' + k));
        if (!/^\d{10}$/.test(b.itemClsCd) || !money2(b.dftPrc) || b.itemCd.length > 20) return reply(res, fail('910', 'itemClsCd / dftPrc / itemCd'));
        if (!/^KE\d[A-Z0-9]{4}\d{7}$/.test(b.itemCd) && !/^KE\d[A-Z0-9]+\d{7}$/.test(b.itemCd)) return reply(res, fail('910', 'itemCd does not follow the KRA pattern'));
        st.items.set(b.itemCd, b);
        return reply(res, ok(null));
      }
      if (p === '/saveTrnsSalesOsdc') {
        st.saves.push(b);
        const act = st.queue.shift() || 'ok';
        const bad = checkSale(b);
        if (act === 'drop_before') return req.socket.destroy();
        if (act === 'down500') { res.writeHead(502, { 'Content-Type': 'text/html' }); return res.end('<html>Bad gateway</html>'); }
        if (act === 'server999') return reply(res, fail('999', 'Unknown error'));
        if (act === 'weird') return reply(res, fail('801', 'Something new'));
        if (bad) return reply(res, fail('910', 'Request parameter error: ' + bad));
        if (act === 'reject') return reply(res, fail('921', 'Declared sales or sales invoice data cannot be received'));
        const dup = st.invoices.get(b.invcNo);
        if (dup && dup.accepted) {
          if (st.dupMode === '994') return reply(res, fail('994', 'Overlapping data'));
          return reply(res, ok(dup.data));
        }
        st.counter++;
        const entry = { req: b, accepted: true, data: null };
        st.invoices.set(b.invcNo, entry);
        entry.data = receiptData(b.invcNo);
        if (b.rcptTyCd === 'R') for (const it of b.itemList) { const k = b.orgInvcNo + '|' + it.itemCd; st.credited.set(k, (st.credited.get(k) || 0) + it.qty); }
        if (act === 'drop_after') return req.socket.destroy();
        if (act === 'hold') { st.held.push(() => reply(res, ok(entry.data))); return; }
        if (act === 'incomplete') return reply(res, ok({ curRcptNo: entry.data.curRcptNo, totRcptNo: entry.data.totRcptNo }));
        if (act && act.startsWith('missing_')) { const d = Object.assign({}, entry.data); delete d[act.slice(8)]; return reply(res, ok(d)); }
        return reply(res, ok(entry.data));
      }
      return reply(res, fail('912', 'Request Method error'));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ server, base, state: st, script: (...a) => st.queue.push(...a), release: () => { st.held.splice(0).forEach(f => { try { f(); } catch {} }); },
      sales: () => [...st.invoices.values()].filter(x => x.accepted), saveCalls: () => st.received.filter(x => x.path === '/saveTrnsSalesOsdc'), all: () => st.received });
  }));
}

// ---------- the real ledger (ledger.sql on SQLite) ----------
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
  return { call: (op, args) => new Promise((resolve, reject) => { waiting.push({ resolve, reject }); py.stdin.write(JSON.stringify({ op, args }) + '\n'); }), stop: () => { try { py.stdin.end(); py.kill(); } catch {} } };
}

// ---------- the pretend desktop app: network gate and key store, with the same rules as the Rust code ----------
const SECRET_NAMES = ['mpesa.consumerKey', 'mpesa.consumerSecret', 'mpesa.passkey', 'kra.cmcKey', 'relay.host', 'relay.pathToken', 'relay.token'];
function forward(till, method, url, headers, body) {
  return new Promise(resolve => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: Object.fromEntries(headers) }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => (text += c)); res.on('end', () => resolve({ ok: { status: res.statusCode, body: text } }));
    });
    req.on('error', e => resolve({ __err: e.code === 'ECONNREFUSED' ? { kind: 'not_sent', message: 'Could not reach the internet (connection refused).' } : { kind: 'unknown', message: 'No answer came back, so it is not known whether the request arrived.' } }));
    if (body) req.write(body);
    req.end();
  });
}
async function gate(till, a) {
  const refuse = message => ({ __err: { kind: 'refused', message: message || 'That internet address is not allowed.' } });
  till.sent.push(JSON.parse(JSON.stringify(a)));   // exactly what the web page handed over, before any key is filled in
  if (a.service !== 'kra') return refuse();
  if (a.method !== 'GET' && a.method !== 'POST') return refuse('That request type is not allowed.');
  if (a.body && a.body.length > 65536) return refuse('The request is too large.');
  if (String(a.url).includes('{{')) return refuse();
  if (!Array.isArray(a.headers) || a.headers.some(h => !Array.isArray(h) || h.length !== 2)) return refuse('The headers must be a list of name and value pairs');
  for (const [n, v] of a.headers) if (!['content-type', 'accept', 'tin', 'bhfid', 'cmckey'].includes(String(n).toLowerCase()) || /[\x00-\x1f]/.test(v)) return refuse('That header is not allowed.');
  let u; try { u = new URL(a.url); } catch { return refuse(); }
  const isTest = u.origin === till.kra.base;   // stands in for the real Sandbox host, which is https only
  const realOk = u.protocol === 'https:' && !u.port && !u.username && u.hostname === 'etims-api-sbx.kra.go.ke';
  if (!isTest && !realOk) { till.refused.push(a.url); return refuse(); }
  let body;
  try {
    body = a.body == null ? null : a.body.replace(/\{\{([^}]*)\}\}/g, (w, t) => {
      if (t.trim() !== 'kra.cmcKey') throw { kind: 'refused', message: 'That marker is not allowed here.' };
      const v = till.secrets.get('kra.cmcKey'); if (v === undefined) throw { kind: 'setup', message: 'The KRA communication key is not saved on this computer yet.' };
      return v;
    });
  } catch (e) { return { __err: e }; }
  if (!isTest) { till.seenUrls.push({ method: a.method, url: a.url }); return { ok: { status: 503, body: 'not reachable in a test' } }; }
  if (till.net.down) return { __err: { kind: 'not_sent', message: 'Could not reach the internet (could not resolve host).' } };
  const r = await forward(till, a.method, a.url, a.headers, body);
  if (r.ok && a.capture === 'kra.cmcKey') {
    const m = /"cmcKey"\s*:\s*"([^"]*)"/.exec(r.ok.body);
    if (m) { till.secrets.set('kra.cmcKey', m[1]); r.ok.body = r.ok.body.replace(m[0], '"cmcKey":"[stored in protected storage]"'); }
  }
  return r;
}
async function native(till, command, a) {
  try {
    if (command === 'gate_http') return await gate(till, a);
    if (command === 'secret_set') { if (!SECRET_NAMES.includes(a.name)) return { __err: { kind: 'refused', message: 'That key name is not allowed.' } }; till.secrets.set(a.name, a.value); return { ok: null }; }
    if (command === 'secret_delete') { till.secrets.delete(a.name); return { ok: null }; }
    if (command === 'secret_status') return { ok: { names: [...till.secrets.keys()], relay_host: till.secrets.get('relay.host') || null } };
    if (command === 'ledger_call') {
      if (till.ledgerDown) return { __err: 'The ledger is not available.' };
      try { return { ok: await till.ledgerProc.call(a.op, a.args) }; } catch (e) { return { __err: String(e.message || e) }; }
    }
    return { ok: 'ok' };
  } catch (e) { return { __err: { kind: 'io', message: String(e && e.message || e) } }; }
}

let browser;
async function openTill(opts = {}) {
  const { server, db } = await serve();
  const kra = await pretendKra();
  const secrets = new Map();
  const ledgerFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nitram-etims-')), 'nitram-pos.sqlite3');
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  const timing = Object.assign({ sweep: 600000, boot: 20, stale: 150, backoff: 1, wait: 4000, poll: 40, maxTries: 6 }, opts.timing || {});
  await context.addInitScript(([p, t, kraBase, timing]) => {
    window.__nitramEtimsBase = kraBase + '/etims-api';
    window.__nitramEtimsTiming = timing;
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'storage_info') return { port: p, token: t };
      const r = await window.__native(command, args || {});
      if (r && r.__err !== undefined) throw r.__err;
      return r ? r.ok : null;
    } } };
  }, [port, TOKEN, kra.base, timing]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  const till = {
    page, db, errors, kra, secrets, accept: true, promptText: 'Checked with KRA: the invoice is not on their records',
    seenUrls: [], sent: [], refused: [], net: {}, ledgerDown: false, ledgerFile, ledgerProc: startLedger(ledgerFile),
    ready: async () => { await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 }); await page.waitForTimeout(300); },
    booted: () => page.evaluate(() => window._nitramEtimsBootPromise || true),
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    tab: async title => { await page.click(`.nav button[title="${title}"]`); await page.waitForTimeout(250); },
    toasts: () => page.evaluate(() => window.__toasts.splice(0)),
    sweep: async () => { await page.evaluate(async () => { for (let i = 0; i < 100 && window._nitramEtimsSweeping; i++) await new Promise(r => setTimeout(r, 20)); await nitramEtimsSweep(); }); },
    docs: async filter => JSON.parse(await till.ledgerProc.call('fiscal_list', JSON.stringify(Object.assign({ limit: 500 }, filter || {})))).rows.reverse(),
    doc: async ref => JSON.parse(await till.ledgerProc.call('fiscal_get', JSON.stringify({ local_ref: ref, doc_type: 'sale', env: 'sandbox' }))).row,
    docById: async id => JSON.parse(await till.ledgerProc.call('fiscal_get', JSON.stringify({ id }))).row,
    events: async id => JSON.parse(await till.ledgerProc.call('fiscal_events', JSON.stringify({ id }))).rows.map(e => e.name),
    restart: async () => { await page.reload(); await till.ready(); await spy(); await till.booted(); },
    close: async () => { await context.close(); server.close(); kra.server.close(); till.ledgerProc.stop(); },
  };
  await page.exposeFunction('__native', (command, args) => native(till, command, args));
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('dialog', d => (till.accept ? d.accept(till.promptText) : d.dismiss()));
  const spy = () => page.evaluate(() => { window.__toasts = window.__toasts || []; if (window.__spied) return; window.__spied = true; const original = toast; toast = m => { window.__toasts.push(String(m)); original(m); }; });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await till.ready();
  await spy();
  await till.js(() => {
    S.products.unshift(
      { id: 'T1', barcode: 'T1', name: 'Audit Sugar', cat: 'Grocery', buy: 60, price: 100, stock: 100, reorder: 0, kraTax: 'B' },
      { id: 'T2', barcode: 'T2', name: 'Audit Milk', cat: 'Dairy', buy: 30, price: 50, stock: 100, reorder: 0, kraTax: 'A' },
      { id: 'T3', barcode: 'T3', name: 'Cents Tea', cat: 'Grocery', buy: 10, price: 100.5, stock: 100, reorder: 0, kraTax: 'E' },
      { id: 'T4', barcode: 'T4', name: 'Unclassified Soap', cat: 'Home', buy: 10, price: 80, stock: 100, reorder: 0 });
    S.requireShift = false;
    save();
  });
  await till.booted();
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

// ---------- helpers that use the real screens ----------
const GOOD = { enabled: true, tin: TIN, bhfId: '00', dvcSrlNo: 'DEV-0001', bizName: 'Test Trader Ltd', address: 'Test Street', defaultClass: '5059690800', pkgUnit: 'NT', unitMap: { pcs: 'U' }, autoRegister: true };
// The shop's KRA settings are in place and the device is already set up (the key is in the protected store).
async function switchOn(till, over = {}, setup = true) {
  if (setup) till.secrets.set('kra.cmcKey', CMC);
  await till.js(async ([g, o]) => {
    S.etims = Object.assign({}, g, o, { device: { taxprNm: 'TEST TRADER LTD', bhfNm: 'Head Office', sdcId: 'KRACU0100000001', mrcNo: 'KRAMW010001', dvcId: 'DVC0001' } });
    save();
    await nitramMpesaLoadKeys();
  }, [GOOD, over]);
}
async function cartOf(till, ids) { await tidyScreen(till); await till.tab('New Sale'); await till.js(list => { list.forEach(id => add(id)); render('sale'); }, ids); }
// A cashier presses OK on a message and closes a pop-up before going on; the tests do the same.
async function tidyScreen(till) {
  await till.js(() => { const d = document.getElementById('etimsDlg'); if (d && document.getElementById('etimsDlgOk')) nitramEtimsDialogOff(); const m = document.getElementById('modal'); if (m && m.style.display === 'grid') closeModal(); });
}
// Presses Complete Sale and waits until the app has finished with it.
async function finish(till) {
  await tidyScreen(till);
  await till.page.click('button.complete');
  await till.page.waitForFunction(() => !window._nitramEtimsBusy, null, { timeout: 30000 });
  await till.wait(120);
}
const dialogText = till => till.js(() => document.getElementById('etimsDlg')?.innerText || '');
const sales = till => till.js(() => S.sales.length);
const lastSale = till => till.js(() => JSON.parse(JSON.stringify(S.sales[0] || null)));
const ref = till => till.js(() => S.cartReference);
async function closeDialog(till) { await till.js(() => nitramEtimsDialogOff()); }
async function ownerSettings(till) { await till.js(() => { S.activeRole = 'Owner'; S.settingsTab = 'etims'; render('settings'); }); await till.page.waitForFunction(() => document.getElementById('etimsInvoices') && document.getElementById('etimsInvoices').innerText !== 'Loading…'); }
const savesOf = (till) => till.kra.saveCalls().map(c => c.body);
async function everythingStored(till) {
  // everything the app keeps anywhere: the saved business data, the whole ledger, the page, what the page handed to the gate
  const docs = await till.docs();
  const events = [];
  for (const d of docs) events.push(await till.events(d.id));
  const kv = await till.ledgerProc.call('kv_list', JSON.stringify({ prefix: '' }));
  return JSON.stringify([till.db.state, docs, events, kv, till.sent, await till.js(() => document.documentElement.outerHTML + JSON.stringify(S) + JSON.stringify(window.__toasts || []))]);
}

const tests = {
  async 'The Owner enters the shop details, and KRA eTIMS cannot be switched on until they are complete'(till) {
    await ownerSettings(till);   // no communication key yet: the device has not been set up
    check('the tab is there and says it is Sandbox only', (await till.page.innerText('#page')).includes('SANDBOX ONLY'));
    await till.page.fill('#etimsSetTin', 'p05123');
    await till.page.fill('#etimsSetBhf', '0');
    await till.page.check('#etimsSetEnabled', { force: true });
    await till.page.click('button:has-text("Save KRA settings")');
    await till.wait(400);
    check('an incomplete form is saved but eTIMS stays off', (await till.js(() => nitramEtimsOn())) === false);
    check('and it says exactly what is missing', (await till.page.innerText('#etimsMsg')).includes('KRA PIN must be 11'));
    await till.page.fill('#etimsSetTin', TIN.toLowerCase());
    await till.page.fill('#etimsSetBhf', '00'); await till.page.fill('#etimsSetDvc', 'DEV-0001'); await till.page.fill('#etimsSetBiz', 'Test Trader Ltd');
    await till.page.fill('#etimsSetCls', '5059690800'); await till.page.fill('#etimsSetPkg', 'nt');
    await till.js(() => { S.etims.unitMap = { pcs: 'U' }; });
    await till.page.fill('#etimsRateB', '120');
    await till.page.click('button:has-text("Save KRA settings")'); await till.wait(300);
    check('a tax rate above 100 is refused with a reason', (await till.page.innerText('#etimsMsg')).includes('class B'));
    await till.page.fill('#etimsRateB', '16');
    await till.page.check('#etimsSetEnabled', { force: true });
    await till.page.click('button:has-text("Save KRA settings")'); await till.wait(400);
    const c = await till.js(() => ({ tin: S.etims.tin, pkg: S.etims.pkgUnit, on: nitramEtimsOn() }));
    check('the PIN and the packaging code are kept in capitals', c.tin === TIN && c.pkg === 'NT');
    check('and still off, because the device has not been set up with KRA', c.on === false);
  },

  async 'Setting the device up: the key goes to protected storage only, and KRA\'s answers are explained'(till) {
    await till.js(S0 => { S.etims = Object.assign({}, S.etims, S0); save(); }, Object.assign({}, GOOD, { enabled: false }));
    await ownerSettings(till);
    await till.page.fill('#etimsSetDvc', 'WRONG-SERIAL');
    await till.page.click('button:has-text("Set up the device with KRA")'); await till.wait(500);
    check('a wrong device serial number is explained', (await till.page.innerText('#etimsMsg')).includes('does not recognise this device (901)'));
    check('and no key was stored', !till.secrets.has('kra.cmcKey'));
    await till.page.fill('#etimsSetDvc', 'DEV-0001');
    await till.page.click('button:has-text("Set up the device with KRA")'); await till.wait(600);
    check('KRA accepts the right details', (await till.page.innerText('#etimsMsg')).includes('KRA accepted the device for TEST TRADER LTD'));
    check('the communication key is in the protected store', till.secrets.get('kra.cmcKey') === CMC);
    const dev = await till.js(() => S.etims.device);
    check('the non-secret device facts are kept (branch, control unit, MRC)', dev.bhfNm === 'Head Office' && dev.sdcId === 'KRACU0100000001' && dev.mrcNo === 'KRAMW010001');
    const init = till.kra.state.inits;
    check('the set-up call carried only the PIN, branch and serial, and no key', init.length === 2 && Object.keys(init[1]).sort().join() === 'bhfId,dvcSrlNo,tin');
    check('the key never reached the web part (the answer it saw had it blanked)', !(await everythingStored(till)).includes(CMC));
    await till.page.click('button:has-text("Set up the device with KRA")'); await till.wait(500);
    check('setting up twice is explained (KRA shows the key once)', (await till.page.innerText('#etimsMsg')).includes('already installed (902)'));
    check('and the saved key was not lost', till.secrets.get('kra.cmcKey') === CMC);
  },

  async 'KRA\'s code lists: the date moves forward only after a good answer'(till) {
    await switchOn(till, { enabled: false });
    await ownerSettings(till);
    till.net.down = true;
    await till.page.click('button:has-text("code lists")'); await till.wait(400);
    check('no internet: it says so', (await till.page.innerText('#etimsMsg')).includes('Could not reach'));
    check('and nothing was saved', (JSON.parse(await till.ledgerProc.call('kv_get', JSON.stringify({ key: 'sync:codes' }))).value) === null);
    till.net.down = false;
    await till.page.click('button:has-text("code lists")'); await till.wait(500);
    check('then the lists are saved', (await till.page.innerText('#page')).includes('Saved 3 KRA code list'));
    const mark = JSON.parse(await till.ledgerProc.call('kv_get', JSON.stringify({ key: 'sync:codes' }))).value;
    check('the date of the last good answer is kept', mark && mark.lastReqDt === '20261210080000');
    await till.js(() => { S.activeRole = 'Owner'; S.settingsTab = 'etims'; render('settings'); });
    await till.page.click('button:has-text("code lists")'); await till.wait(400);
    check('asking again gets "nothing newer" and that is not an error', (await till.page.innerText('#etimsMsg')).includes('no newer code lists'));
    const lastReq = till.kra.all().filter(x => x.path === '/selectCodeList').map(x => x.body.lastReqDt);
    check('the first ask used an old date, the later ones the saved date', lastReq[0] === '20180101000000' && lastReq[lastReq.length - 1] === '20261210080000');
    const q = await till.js(() => nitramEtimsCodeOptions('qty').map(o => o.cd).join());
    check('the unit list is found by its name and offered', q === 'U,KG');
  },

  async 'A product with no tax class, or a unit with no KRA code, cannot be sold: nothing is sent to KRA'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T4']);
    await finish(till);
    const t = await dialogText(till);
    check('the product without a class is named', t.includes('Unclassified Soap') && t.includes('no KRA tax class'));
    check('the sale was not completed and the cart is still there', (await sales(till)) === 0 && (await till.js(() => S.cart.length)) === 2);
    check('nothing at all was sent to KRA', till.kra.all().length === 0);
    check('and no invoice record or number was used', (await till.docs()).length === 0);
    await closeDialog(till);
    await till.js(() => { S.cart = S.cart.filter(x => x.id !== 'T4'); S.etims.unitMap = {}; });
    await finish(till);
    check('a unit without a KRA code is named too', (await dialogText(till)).includes('has no KRA unit code'));
    await closeDialog(till);
    await till.js(() => { S.etims.enabled = false; });
    await finish(till);
    check('with eTIMS switched off the same sale completes as it always did', (await sales(till)) === 1 && (await lastSale(till)).etims === 'DEMO ONLY — NOT CONNECTED');
    check('and KRA was never contacted', till.kra.all().length === 0);
  },

  async 'A valid cash sale: KRA accepts, the sale keeps KRA\'s data, and the local receipt number stays separate'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2', 'T3']);
    const local = await ref(till);
    await finish(till);
    const s = await lastSale(till);
    check('the sale was completed', (await sales(till)) === 1);
    check('the local receipt number is still the six-digit one', /^\d{6}$/.test(s.receipt) && s.receipt === local);
    check('KRA data is on the sale: invoice number, receipt number, signature, internal data, control unit', s.etims.status === 'accepted' && s.etims.invcNo === 1 && s.etims.curRcptNo === 1 && s.etims.rcptSign.length === 16 && s.etims.intrlData.length === 26 && s.etims.sdcId === 'KRACU0100000001' && s.etims.mrcNo === 'KRAMW010001');
    check('and the KRA number is not the local receipt number', String(s.etims.invcNo) !== s.receipt);
    check('the strict pretend KRA found the request correct (mixed tax classes, cents, header sums)', savesOf(till).length === 1 && till.kra.sales().length === 1, savesOf(till).length);
    const q = savesOf(till)[0];
    check('the request had the right totals: 100 + 50 + 100.50', q.totAmt === 250.5 && q.totItemCnt === 3 && q.trdInvcNo === s.receipt && q.rcptTyCd === 'S' && q.orgInvcNo === 0 && q.pmtTyCd === '01');
    check('prices are tax-inclusive: class B 100 holds 13.79 tax, class E 100.50 holds 7.44, class A none', q.taxAmtB === 13.79 && q.taxAmtE === 7.44 && q.taxAmtA === 0 && q.taxblAmtB === 86.21);
    check('every field sent is in the specification (the pretend KRA refuses unknown fields)', till.kra.sales().length === 1);
    check('the key was added by the desktop app, not the page', till.sent.every(x => !x.body || (x.body.includes('{{kra.cmcKey}}') || x.url.includes('selectInit'))) && !JSON.stringify(till.sent).includes(CMC));
    const doc = await till.doc(s.receipt);
    check('the invoice record is accepted and linked to this sale', doc.status === 'accepted' && doc.data.saleId === s.id && doc.data.receipt === s.receipt);
    same('with a full history', await till.events(doc.id), ['created', 'submitted', 'accepted', 'linked_to_sale']);
    check('stock was taken off', (await till.js(() => prod('T1').stock)) === 99);
    // the receipt
    await till.js(() => printLast());
    const r = await till.page.innerText('#modal');
    check('the receipt shows KRA\'s data and is marked as a Sandbox test', r.includes('KRA SANDBOX TEST') && r.includes(s.etims.rcptSign) && r.includes(s.etims.intrlData) && r.includes('KRACU0100000001') && r.includes('Receipt No:'));
    check('the receipt does not claim a QR code that was not made', r.includes('QR code is not printed yet'));
    const plain = await till.js(() => receiptPlainText(S.sales[0]));
    check('the printed text carries the same KRA data', plain.includes('Receipt signature: ' + s.etims.rcptSign) && plain.includes('KRA INVOICE No: 1'));
  },

  async 'Products are registered with KRA once, and again only when they change'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']); await finish(till);
    const first = till.kra.all().filter(x => x.path === '/saveItem');
    check('the first sale registered the product', first.length === 1 && /^KE2NTU\d{7}$/.test(first[0].body.itemCd) && first[0].body.taxTyCd === 'B' && first[0].body.dftPrc === 100);
    await cartOf(till, ['T1']); await finish(till);
    check('the second sale did not register it again', till.kra.all().filter(x => x.path === '/saveItem').length === 1);
    check('and used the same KRA item code', savesOf(till)[1].itemList[0].itemCd === first[0].body.itemCd);
    await till.js(() => { prod('T1').price = 120; save(); });
    await cartOf(till, ['T1']); await finish(till);
    const all = till.kra.all().filter(x => x.path === '/saveItem');
    check('a changed price registers it again under the same code', all.length === 2 && all[1].body.itemCd === first[0].body.itemCd && all[1].body.dftPrc === 120);
    await cartOf(till, ['T2']); await finish(till);
    check('a second product gets the next code', till.kra.all().filter(x => x.path === '/saveItem')[2].body.itemCd.endsWith('0000002'));
  },

  async 'The customer PIN is checked, sent to KRA and printed'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.promptText = 'bad pin';
    await till.js(() => nitramEtimsCustomer());
    check('a PIN that is not a KRA PIN is refused', (await till.toasts()).some(t => t.includes('looks like P051234567Z')) && !(await till.js(() => S.cartCustomer)));
    till.promptText = 'A123456789B';
    await till.js(() => nitramEtimsCustomer());
    check('a good PIN is kept with this sale', (await till.js(() => S.cartCustomer.tin)) === 'A123456789B');
    await finish(till);
    const q = savesOf(till)[0];
    check('KRA received the customer PIN on the invoice and the receipt', q.custTin === 'A123456789B' && q.receipt.custTin === 'A123456789B');
    check('the sale and its receipt show it', (await lastSale(till)).etims.custTin === 'A123456789B');
    check('and the next sale starts without it', !(await till.js(() => S.cartCustomer)));
  },

  async 'M-Pesa and KRA stay separate: KRA refusing does not lose the confirmed payment, and the prompt is not sent again'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    const r = await ref(till);
    await till.js(r => { S.payment = 'M-Pesa'; S.paymentDetails = { method: 'M-Pesa', phone: '254711000009', status: 'confirmed', reference: '', mode: 'stk', verified: true, checkoutRequestId: 'ws_CO_TEST1', merchantRequestId: 'm1', attemptId: 'pa-test-1', mpesaReceipt: 'NLJ7RT61SV' }; }, r);
    till.kra.script('reject');
    await finish(till);
    check('KRA refused, so the sale was not completed', (await sales(till)) === 0);
    check('the confirmed M-Pesa payment is still there for the retry', (await till.js(() => S.paymentDetails && S.paymentDetails.checkoutRequestId)) === 'ws_CO_TEST1' && (await till.js(() => S.payment)) === 'M-Pesa');
    check('KRA was told it was mobile money', savesOf(till)[0].pmtTyCd === '06');
    await finish(till);
    const s = await lastSale(till);
    check('the retry completes the sale with the same payment, no second prompt needed', s && s.payment === 'M-Pesa' && s.paymentDetails.checkoutRequestId === 'ws_CO_TEST1' && s.etims.status === 'accepted');
    const doc = await till.docById(s.etims.docId);
    check('the sale, the local receipt, the KRA invoice and the M-Pesa payment are permanently linked', doc.data.saleId === s.id && doc.data.receipt === s.receipt && doc.data.checkoutRequestId === 'ws_CO_TEST1' && doc.data.paymentAttemptId === 'pa-test-1');
    check('M-Pesa success alone never made an invoice: the refused try is kept as its own record', (await till.docs()).length === 2 && (await till.docs())[0].status === 'rejected');
  },

  async 'KRA refuses the invoice: the sale does not complete, the reason is shown, and a retry is a new attempt with a new number'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('reject');
    await finish(till);
    const t = await dialogText(till);
    check('the cashier is told KRA refused it, with KRA\'s code and reason', t.includes('KRA refused the invoice (921)') && t.includes('Nothing was sold'));
    check('no sale, cart kept, stock untouched', (await sales(till)) === 0 && (await till.js(() => S.cart.length)) === 1 && (await till.js(() => prod('T1').stock)) === 100);
    const d1 = await till.docs();
    check('the invoice record says rejected, with the reason', d1.length === 1 && d1[0].status === 'rejected' && d1[0].data.rejection.code === '921');
    await closeDialog(till);
    await finish(till);
    const s = await lastSale(till), d2 = await till.docs();
    check('the retry is a second record with the next invoice number', d2.length === 2 && d2[1].invc_no === d2[0].invc_no + 1 && d2[1].local_ref === d2[0].local_ref + '~2');
    check('and now the sale is completed and fiscalised', s.etims.status === 'accepted' && s.etims.invcNo === d2[1].invc_no);
    check('the refused record is still there, never deleted or reused', d2[0].status === 'rejected');
  },

  async 'A request that timed out is sent again with the SAME invoice number, never a new one'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('drop_before');
    await finish(till);
    const d1 = (await till.docs())[0];
    check('no answer: the outcome is shown as unknown and the sale is not completed', d1.status === 'unknown' && (await sales(till)) === 0);
    check('the cashier is told not to give a receipt yet', (await dialogText(till)).includes('Do not give the customer a receipt yet'));
    await closeDialog(till);
    await finish(till);
    const s = await lastSale(till), calls = savesOf(till);
    check('the second try carried the very same invoice number', calls.length === 2 && calls[0].invcNo === calls[1].invcNo && calls[1].invcNo === d1.invc_no);
    check('it completed, and only one invoice exists at KRA', s.etims.status === 'accepted' && till.kra.sales().length === 1);
    same('the record shows the whole story', await till.events(d1.id), ['created', 'submitted', 'outcome_unknown', 'submitted', 'accepted', 'linked_to_sale']);
  },

  async 'KRA took the invoice but the answer was lost: never counted as accepted, never sent as a new invoice'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('drop_after');
    await finish(till);
    let d = (await till.docs())[0];
    check('unknown, not accepted', d.status === 'unknown' && (await sales(till)) === 0);
    await closeDialog(till);
    await finish(till);   // this KRA answers a repeated number with 994 (overlapping data)
    d = (await till.docs())[0];
    check('KRA says it already has that number, but never sent its signature: the Owner has to decide', d.status === 'attention' && d.data.attention.code === '994');
    check('no sale was made and no signature was invented', (await sales(till)) === 0 && !d.data.response);
    check('the cashier is told to ask the Owner', (await dialogText(till)).includes('Ask the Owner'));
    await closeDialog(till);
    check('the same invoice number was used for both tries', savesOf(till).length === 2 && savesOf(till)[0].invcNo === savesOf(till)[1].invcNo);
    await finish(till);
    check('the sale cannot be pushed through while the invoice is unresolved', (await sales(till)) === 0 && till.kra.saveCalls().length === 2);
    // The Owner decides.
    await ownerSettings(till);
    await till.js(() => { S.activeRole = 'Owner'; });
    till.promptText = 'x';
    await till.js(id => nitramEtimsResolve(id), d.id);
    check('a note of at least 5 letters is needed to close it', (await till.docs())[0].status === 'attention');
    till.promptText = 'Checked the KRA portal: invoice is on their records, will cancel later';
    await till.js(id => nitramEtimsResolve(id), d.id);
    const closed = (await till.docs())[0];
    check('with a note the Owner closes it, and the note is kept', closed.status === 'rejected' && closed.data.ownerResolved.note.includes('Checked the KRA portal'));
    check('and the audit trail records who and why', (await till.events(closed.id)).includes('owner_resolved'));
    await till.js(() => { S.activeRole = 'Owner'; closeModal(); });
    await cartOf(till, ['T1']);
    await finish(till);
    check('afterwards the sale can be made under a new invoice number', (await sales(till)) === 1 && (await lastSale(till)).etims.invcNo === closed.invc_no + 1);
  },

  async 'If KRA answers a repeated number with the same receipt, the sale completes once with that receipt'(till) {
    await switchOn(till);
    till.kra.state.dupMode = 'idempotent';
    await cartOf(till, ['T1']);
    till.kra.script('drop_after');
    await finish(till);
    await closeDialog(till);
    await finish(till);
    const s = await lastSale(till);
    check('one sale, accepted, with KRA\'s receipt data', (await sales(till)) === 1 && s.etims.status === 'accepted' && s.etims.curRcptNo === 1);
    check('KRA holds exactly one invoice for it and it was sent twice with one number', till.kra.sales().length === 1 && savesOf(till).length === 2 && savesOf(till)[0].invcNo === savesOf(till)[1].invcNo);
  },

  async 'The application is closed while an invoice is being sent: after the restart it is sent again with the same number, and the sale is not duplicated'(till) {
    await switchOn(till);
    till.kra.state.dupMode = 'idempotent';
    await cartOf(till, ['T1']);
    const r = await ref(till);
    till.kra.script('hold');
    const click = till.page.click('button.complete');
    for (let i = 0; i < 100 && till.kra.state.saves.length === 0; i++) await till.wait(50);
    check('KRA received it and is holding the answer back', till.kra.state.saves.length === 1);
    check('the record says submitted', (await till.doc(r)).status === 'submitted');
    await till.restart();   // the window is closed and opened again: the answer is lost
    till.kra.release();
    check('after the restart the cart is still there and nothing was sold', (await till.js(() => S.cart.length)) === 1 && (await sales(till)) === 0);
    await till.wait(300);
    await till.sweep();
    const d = await till.doc(r);
    check('the recovery sweep found it, sent the same invoice again, and KRA\'s answer was recorded', d.status === 'accepted' && d.data.response.rcptSign.length === 16);
    check('with the same number, and still one invoice at KRA', savesOf(till).length === 2 && savesOf(till)[1].invcNo === savesOf(till)[0].invcNo && till.kra.sales().length === 1);
    check('the sale is not made by the background recovery', (await sales(till)) === 0);
    await finish(till);
    const s = await lastSale(till);
    check('Complete Sale then uses the invoice KRA already accepted, without a third call', (await sales(till)) === 1 && s.etims.docId === d.id && savesOf(till).length === 2);
    check('and the invoice is linked to the sale', (await till.docById(d.id)).data.saleId === s.id);
  },

  async 'No internet: the sale cannot complete (KRA does not allow offline invoicing), and nothing is queued behind the cashier\'s back'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await finish(till);   // registers the product while the net is up
    await cartOf(till, ['T1']);
    till.net.down = true;
    await finish(till);
    const t = await dialogText(till);
    check('the cashier is told KRA could not be reached and the sale was not completed', t.includes('could not reach KRA') && t.includes('does not allow invoicing without its answer'));
    const open = (await till.docs()).filter(d => d.status !== 'accepted');
    check('the record is "awaiting submission", never sent, so it can be resumed', open.length === 1 && open[0].status === 'awaiting' && !open[0].data.everSent);
    await closeDialog(till);
    await till.sweep(); await till.sweep();
    check('the background sweep does not send an invoice that was never sent: an abandoned sale can never become an invoice', till.kra.saveCalls().length === 1);
    till.net.down = false;
    await finish(till);
    const s = await lastSale(till);
    check('when the internet is back the same record is used and the sale completes', (await sales(till)) === 2 && s.etims.invcNo === open[0].invc_no);
  },

  async 'KRA says "succeeded" but sends no receipt signature: the invoice is NOT counted as accepted'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('incomplete');
    await finish(till);
    const d = (await till.docs())[0];
    check('it needs the Owner, and no sale was made', d.status === 'attention' && (await sales(till)) === 0 && d.data.attention.message.includes('complete receipt signature'));
    check('nothing was recorded as KRA data', !d.data.response);
    // each part of the signature data matters on its own: leaving out any one of them is not an accepted invoice
    for (const field of ['curRcptNo', 'totRcptNo', 'intrlData', 'rcptSign', 'sdcDateTime']) {
      await closeDialog(till);
      await till.js(() => { S.cart = []; S.cartReference = null; });
      await cartOf(till, ['T1']);
      const refNow = await ref(till);
      till.kra.script('missing_' + field);
      await finish(till);
      const x = (await till.docs()).find(y => y.local_ref === refNow);
      check('without "' + field + '" it is not accepted and no sale is made', !!x && x.status === 'attention' && (await sales(till)) === 0);
    }
  },

  async 'A reply NITRAM does not understand is never treated as accepted; a server error is retried a limited number of times'(till) {
    await switchOn(till, {}, true);
    await till.js(() => { window.__nitramEtimsTiming = Object.assign({}, window.__nitramEtimsTiming, { maxTries: 3 }); });
    await cartOf(till, ['T1']);
    till.kra.script('weird');
    await finish(till);
    let d = (await till.docs())[0];
    check('an unknown result code needs the Owner', d.status === 'attention' && d.data.attention.code === '801' && (await sales(till)) === 0);
    await till.js(() => { S.cart = []; S.cartReference = null; });
    await closeDialog(till);
    await cartOf(till, ['T2']);
    till.kra.script('server999', 'server999', 'server999', 'server999');
    await finish(till);
    d = (await till.docs()).find(x => x.local_ref !== (d && d.local_ref)) || (await till.docs())[1];
    check('a server error (999) leaves it unknown, not accepted', d.status === 'unknown' && (await sales(till)) === 0);
    await closeDialog(till);
    await till.sweep(); await till.wait(20); await till.sweep(); await till.wait(20); await till.sweep();
    d = await till.docById(d.id);
    check('the sweep tries again on its own, then stops and asks the Owner', d.status === 'attention' && d.data.attempts === 3 && d.data.attention.message.includes('after 3 tries'));
  },

  async 'A bad gateway page (HTML) from the internet is "outcome unknown", never accepted'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('down500');
    await finish(till);
    const d = (await till.docs())[0];
    check('unknown', d.status === 'unknown' && (await sales(till)) === 0);
  },

  async 'Double-clicking Complete Sale sends one invoice'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await till.page.evaluate(() => { document.querySelector('button.complete').click(); document.querySelector('button.complete').click(); document.querySelector('button.complete').click(); });
    await till.page.waitForFunction(() => !window._nitramEtimsBusy);
    await till.wait(150);
    check('one sale, one invoice at KRA', (await sales(till)) === 1 && till.kra.sales().length === 1 && (await till.docs()).length === 1);
  },

  async 'The cart is changed while an earlier attempt is unsettled: a different invoice cannot be slipped in'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.script('drop_before');
    await finish(till);
    await closeDialog(till);
    await till.js(() => { add('T2'); render('sale'); });
    await finish(till);
    check('it is refused with an explanation', (await dialogText(till)).includes('has not been settled and the items are different'));
    check('and nothing more was sent to KRA', till.kra.saveCalls().length === 1);
    await closeDialog(till);
    await till.js(() => { S.cart = S.cart.filter(x => x.id === 'T1'); render('sale'); });
    await finish(till);
    check('putting the sale back exactly as it was lets the same invoice go through', (await sales(till)) === 1 && savesOf(till)[1].invcNo === savesOf(till)[0].invcNo);
  },

  async 'A credit note for a return references the original invoice and is accepted before stock goes back'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T3']);
    await till.js(() => { S.cart.find(x => x.id === 'T1').qty = 3; render('sale'); });
    await finish(till);
    const s = await lastSale(till);
    await till.js(() => { S.activeRole = 'Owner'; });
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id);
    await till.page.fill('#return-T1', '2');
    await till.page.click('button:has-text("Return")');
    await till.page.waitForFunction(() => !window._nitramEtimsBusy); await till.wait(200);
    const after = await lastSale(till);
    const cn = savesOf(till)[1];
    check('KRA received a credit note (R) that names the original invoice', cn.rcptTyCd === 'R' && cn.orgInvcNo === s.etims.invcNo && cn.rfdRsnCd === '06' && /^\d{14}$/.test(cn.rfdDt));
    check('for the returned quantity only, at the original price and tax', cn.itemList.length === 1 && cn.itemList[0].qty === 2 && cn.itemList[0].totAmt === 200 && cn.totAmt === 200 && cn.taxAmtB === 27.59);
    check('it has its own, next KRA invoice number', cn.invcNo === s.etims.invcNo + 1);
    check('stock went back only after KRA accepted', (await till.js(() => prod('T1').stock)) === 100 - 3 + 2 && after.returnedQty === 2);
    check('the sale keeps the credit note with KRA\'s data', after.creditNotes.length === 1 && after.creditNotes[0].type === 'credit_note' && after.creditNotes[0].orgInvcNo === s.etims.invcNo && after.creditNotes[0].rcptSign.length === 16);
    check('the original invoice is untouched and still accepted', (await till.docById(s.etims.docId)).status === 'accepted');
    const cnDoc = (await till.docs({ doc_type: 'credit_note' }))[0];
    check('the credit note record is linked to the sale and to the original invoice', cnDoc.status === 'accepted' && cnDoc.data.originalInvcNo === s.etims.invcNo && cnDoc.data.saleId === s.id && cnDoc.local_ref === s.receipt + '-CN~1');
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id);
    const page = await till.page.innerText('#modal');
    check('the sale details show the invoice and the credit note', page.includes('KRA eTIMS') && page.includes('Credit note ' + cnDoc.invc_no));
    await till.js(id => nitramEtimsCreditNoteView(id, 0), s.id);
    const r = await till.page.innerText('#modal');
    check('the credit note can be shown as a receipt with its own KRA data', r.includes('CREDIT NOTE') && r.includes('Original KRA invoice') && r.includes(after.creditNotes[0].rcptSign));
    // a second, smaller return
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id);
    await till.page.fill('#return-T1', '1');
    await till.page.click('tr:has(#return-T1) button:has-text("Return")'); await till.page.waitForFunction(() => !window._nitramEtimsBusy); await till.wait(200);
    const cn2 = savesOf(till)[2];
    check('a second return is a second credit note with the next number', cn2 && cn2.rcptTyCd === 'R' && cn2.invcNo === cn.invcNo + 1 && (await till.docs({ doc_type: 'credit_note' })).length === 2);
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id);
    check('the total returned can never be more than was sold (checked before KRA is asked)', await till.js(() => document.getElementById('return-T1').getAttribute('max')) === '0');
  },

  async 'A credit note KRA refuses, or cannot be asked, changes nothing; a timeout retries the same credit note number'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']); await finish(till);
    const s = await lastSale(till);
    await till.js(() => { S.activeRole = 'Owner'; });
    const go = async q => { await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id); await till.page.fill('#return-T1', q); await till.page.click('tr:has(#return-T1) button:has-text("Return")'); await till.page.waitForFunction(() => !window._nitramEtimsBusy); await till.wait(200); };
    till.kra.script('reject');
    await go('1');
    check('refused: stock and the sale are unchanged and the reason is shown', (await till.js(() => prod('T1').stock)) === 99 && !(await lastSale(till)).returnedQty && (await dialogText(till)).includes('KRA refused the credit note'));
    await closeDialog(till);
    till.net.down = true;
    await go('1');
    check('no internet: nothing changes and the Owner is told', (await till.js(() => prod('T1').stock)) === 99 && (await dialogText(till)).includes('could not reach KRA'));
    await closeDialog(till); till.net.down = false;
    till.kra.script('drop_before');
    await go('1');
    const unk = (await till.docs({ doc_type: 'credit_note' })).find(d => d.status === 'unknown');
    check('a timeout leaves the credit note "outcome unknown" and the stock unchanged', !!unk && (await till.js(() => prod('T1').stock)) === 99);
    await closeDialog(till);
    await go('1');
    const cns = savesOf(till).filter(x => x.rcptTyCd === 'R');
    check('the retry sends the same credit note number again and then the stock goes back', cns[cns.length - 1].invcNo === unk.invc_no && cns[cns.length - 2].invcNo === unk.invc_no && (await till.js(() => prod('T1').stock)) === 100);
  },

  async 'Returns: an old sale with no KRA invoice returns as before; a fiscalised sale always needs a credit note, even if eTIMS was switched off'(till) {
    await switchOn(till, { enabled: false });
    await cartOf(till, ['T1']); await finish(till);   // an ordinary sale, not sent to KRA
    const old = await lastSale(till);
    await till.js(() => { S.activeRole = 'Owner'; });
    await till.js(() => { S.etims.enabled = true; save(); });
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), old.id);
    await till.page.fill('#return-T1', '1'); await till.page.click('tr:has(#return-T1) button:has-text("Return")'); await till.wait(250);
    check('the old sale\'s return works as before, with no credit note and no call to KRA', (await till.js(() => prod('T1').stock)) === 100 && till.kra.all().length === 0);
    await cartOf(till, ['T1']); await finish(till);
    const s = await lastSale(till);
    check('the new sale is fiscalised', s.etims.status === 'accepted');
    await till.js(() => { S.etims.enabled = false; save(); });
    await till.js(id => saleDetails(S.sales.find(x => x.id === id)), s.id);
    await till.page.fill('#return-T1', '1'); await till.page.click('tr:has(#return-T1) button:has-text("Return")');
    await till.page.waitForFunction(() => !window._nitramEtimsBusy); await till.wait(250);
    check('with eTIMS switched off, returning a fiscalised sale still sends a credit note to KRA', savesOf(till).some(x => x.rcptTyCd === 'R' && x.orgInvcNo === s.etims.invcNo));
  },

  async 'An invoice KRA accepted but no sale used is listed for the Owner and can be cancelled with a credit note'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    till.kra.state.dupMode = 'idempotent';
    till.kra.script('drop_after');
    await finish(till); await closeDialog(till);
    await till.js(() => { S.cart = []; S.cartReference = null; save(); });
    await till.sweep();
    const d = (await till.docs())[0];
    check('the sweep learned KRA had accepted it', d.status === 'accepted' && !d.data.saleId);
    await till.js(id => { S.activeRole = 'Owner'; window._age = id; }, d.id);
    // (the list waits two minutes before calling an accepted invoice unused, so the clock is moved on below)
    await till.js(() => { window.__realNow = Date.now; Date.now = () => window.__realNow() + 600000; });
    await ownerSettings(till);
    const t = await till.page.innerText('#etimsInvoices');
    check('the Owner sees it as accepted by KRA, not used by a sale', t.includes('Accepted by KRA, not yet used by a sale') && t.includes('Cancel with credit note'));
    await till.js(id => nitramEtimsCancelOrphan(id), d.id);
    await till.wait(400);
    const cn = (await till.docs({ doc_type: 'credit_note' }))[0];
    check('the credit note was accepted and refers to that invoice', cn && cn.status === 'accepted' && cn.data.originalInvcNo === d.invc_no && savesOf(till).slice(-1)[0].orgInvcNo === d.invc_no);
    check('the original is marked as cancelled by credit note, and is not deleted', (await till.docById(d.id)).data.orphan === 'credited' && (await till.docById(d.id)).status === 'accepted');
    await till.js(() => { Date.now = window.__realNow; });
  },

  async 'The Owner sees every state, can export for accounting, and a cashier cannot reach any of it'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']); await finish(till);                      // accepted
    await cartOf(till, ['T2']); till.kra.script('reject'); await finish(till); await closeDialog(till);   // rejected
    await till.js(() => { S.cart = []; S.cartReference = null; });
    await cartOf(till, ['T3']); till.kra.script('drop_before'); await finish(till); await closeDialog(till);   // unknown
    await till.js(() => { S.cart = []; S.cartReference = null; });
    await cartOf(till, ['T1', 'T2']); till.kra.script('weird'); await finish(till); await closeDialog(till);   // attention
    await till.js(() => { S.cart = []; S.cartReference = null; });
    await cartOf(till, ['T2', 'T3']); till.net.down = true; await finish(till); await closeDialog(till); till.net.down = false;   // awaiting
    await ownerSettings(till);
    const t = await till.page.innerText('#etimsInvoices');
    for (const label of ['Awaiting submission', 'Accepted by KRA', 'Rejected by KRA', 'Submission outcome unknown', 'Requires Owner attention'])
      check('the list shows: ' + label, t.includes(label));
    check('and the counts of each', /Accepted by KRA: 1/.test(t) && /Rejected by KRA: 1/.test(t) && /Requires Owner attention: 1/.test(t));
    const [dl] = await Promise.all([till.page.waitForEvent('download'), till.page.click('button:has-text("Export all KRA invoices")')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8');
    check('the CSV export has one row per invoice with the KRA numbers and signatures', csv.split('\r\n').length === 6 && csv.includes('KRA invoice no') && csv.includes('SIG001') && csv.includes('Sale'));
    check('the CSV has no keys in it', !csv.includes(CMC));
    await till.js(() => { S.activeRole = 'Cashier'; S.settingsTab = 'etims'; render('settings'); });
    const cashier = await till.page.innerText('#page');
    check('a cashier cannot open the KRA settings', !cashier.includes('Set up the device with KRA') && !cashier.includes('Fetch KRA'));
  },

  async 'The KRA Sandbox self-test runs the whole path and reports each step'(till) {
    await switchOn(till);
    await till.js(() => { S.etims.pkgUnit = 'NT'; });
    await ownerSettings(till);
    await till.js(() => nitramEtimsSelfTest());
    const rep = await till.page.innerText('#etimsMsg');
    check('every step passed against the pretend KRA', !rep.includes('FAIL') && rep.includes('PASS  Code lists') && rep.includes('PASS  Item registration') && rep.includes('PASS  Test invoice') && rep.includes('PASS  Test credit note'), rep);
    check('the report says it is a real call and carries no key', rep.includes('REAL call') && !rep.includes(CMC));
    check('it made one invoice and one credit note for it', till.kra.sales().length === 2 && savesOf(till)[1].rcptTyCd === 'R');
    check('the self-test invoices are marked and are not offered as unused invoices', (await till.docs()).every(d => d.data.selfTest === true && d.data.orphan === 'selftest'));
    till.kra.script('reject');
    await till.js(() => nitramEtimsSelfTest());
    check('when KRA refuses, the report says FAIL and gives KRA\'s code', (await till.page.innerText('#etimsMsg')).includes('FAIL') && (await till.page.innerText('#etimsMsg')).includes('921'));
  },

  async 'The communication key is nowhere except the key store, and only the KRA Sandbox address can be reached'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T3']); await finish(till);
    await ownerSettings(till);
    const [dl] = await Promise.all([till.page.waitForEvent('download'), till.page.click('button:has-text("Export all KRA invoices")')]);
    check('the key is not in the saved data, the ledger, the page, the events, what the page handed to the gate, or the export', !(await everythingStored(till)).includes(CMC) && !fs.readFileSync(await dl.path(), 'utf8').includes(CMC));
    const backup = await till.js(() => JSON.stringify(nitramBackupState()));
    check('a business backup has no key (and keeps the non-secret settings)', !backup.includes(CMC) && backup.includes('"bizName"'));
    const ask = (url, over) => till.js(async ([url, over]) => { try { await nitramGate('kra', 'POST', url, Object.assign({ 'Content-Type': 'application/json' }, over || {}), '{}'); return 'sent'; } catch (e) { return e.kind + ':' + e.message; } }, [url, over]);
    check('KRA\'s production address is refused in this build', (await ask('https://etims-api.kra.go.ke/etims-api/saveTrnsSalesOsdc')).startsWith('refused'));
    check('look-alike addresses are refused', (await ask('https://etims-api-sbx.kra.go.ke.evil.com/x')).startsWith('refused') && (await ask('https://etims-api-sbx.kra.go.ke@evil.com/x')).startsWith('refused') && (await ask('http://etims-api-sbx.kra.go.ke/x')).startsWith('refused') && (await ask('https://etims-api-sbx.kra.go.ke:8443/x')).startsWith('refused'));
    check('a header that is not on the list is refused', (await ask('https://etims-api-sbx.kra.go.ke/etims-api/x', { Authorization: 'Bearer x' })).startsWith('refused'));
    check('the real Sandbox address is allowed (and was not reachable from this test)', (await ask('https://etims-api-sbx.kra.go.ke/etims-api/x')).startsWith('sent') && till.seenUrls.length === 1);
    check('all refused addresses were recorded as refused, none were contacted', till.refused.length >= 5 && till.seenUrls.length === 1);
  },

  async 'No script errors'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']); await finish(till);
    await ownerSettings(till);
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
    finally { await till.close(); }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (all SIMULATED: no KRA Sandbox, no KRA approval)`);
  process.exit(failures ? 1 : 0);
})();
