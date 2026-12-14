// Behaviour tests for the M-Pesa prompt (Safaricom Daraja STK push). They drive the patched app in a
// real browser against a pretend Safaricom that checks every request the way Safaricom would.
// The sale must only complete when the pretend Safaricom says the customer paid.
//
// LABEL: ALL OF THESE ARE SIMULATED. Nothing here has touched Safaricom's Sandbox or Live system.
//  * the pretend Safaricom and the pretend desktop app (network gate, key store) are written in this file
//  * the payment ledger is the REAL ledger.sql running on real SQLite (through ledger_helper.py)
//  * the callback relay is the REAL relay/mpesa-callback-relay/worker.js with a stand-in for Cloudflare storage
// The Rust rules of the network gate and the Windows key protection have their own tests
// (.github/tests/foundation-rust-tests.ps1). A real Safaricom Sandbox test is a separate step the Owner runs.
//
//   node .github/tests/mpesa.behaviour.cjs path/to/dist [part of a test name]
//
// Needs "playwright" or "playwright-core", and Python 3 (for the ledger). Set NITRAM_BROWSER_CHANNEL=msedge to use installed Edge.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('playwright-core'); }

const dist = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT/dist');
const TOKEN = 'test-token';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const KEYS = { key: 'KEY123abc', secret: 'SECRET456def', passkey: 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919', shortCode: '174379', till: '5551234' };
const RELAY_HOST = 'relay.test.example';
const PATH_TOKEN = 'PathToken' + 'a1B2c3D4'.repeat(4), POLL_TOKEN = 'PollToken' + 'z9Y8x7W6'.repeat(4);
const RELAY_FILE = path.join(__dirname, '..', '..', 'relay', 'mpesa-callback-relay', 'worker.js');

// ---------- the pretend database (same as the other behaviour tests) ----------
function serve() {
  const db = { state: null };
  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
    if (req.url === '/health') return send(200, '{"ok":true}');
    if (req.url === '/state') {
      if (req.method === 'GET') return send(200, db.state ?? 'null');
      if (req.method === 'DELETE') { db.state = null; return send(200, '{"ok":true}'); }
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => (body += chunk));
      return req.on('end', () => { db.state = body; send(200, '{"ok":true,"revision":1}'); });
    }
    const file = path.join(dist, path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '') || 'index.html');
    if (!file.startsWith(dist) || !fs.existsSync(file)) return send(404, 'not found', 'text/plain');
    send(200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, db })));
}

// ---------- the pretend Safaricom ----------
// What happens to a prompt depends on the last two digits of the customer's number:
//   01 pays after two "still processing" answers   02 cancels on the phone   03 wrong PIN
//   04 times out   05 not enough balance   06 phone already has a prompt open (push refused)
//   07 never answers   08 the access token expires once, then pays   09 pays at once
//   10 callback address refused   11 shortcode refused
//   12 the connection drops after the prompt request arrives: nothing was registered, no answer
//   13 the prompt IS registered but the answer is lost on the way back
// A test can also decide how a prompt ends with fake.force(checkoutId, 'paid' | 'failed' | 'pending').
function pretendSafaricom() {
  const calls = [], prompts = new Map(), good = new Set();
  let counter = 0;
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify(body)); };
  const bad = (res, message, code = '400.002.02') => json(res, 400, { requestId: 'r' + ++counter, errorCode: code, errorMessage: 'Bad Request - ' + message });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', c => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/oauth/v1/generate') {
        const auth = String(req.headers.authorization || '');
        calls.push({ type: 'token' });
        if (!auth.startsWith('Basic ') || Buffer.from(auth.slice(6), 'base64').toString() !== KEYS.key + ':' + KEYS.secret || url.searchParams.get('grant_type') !== 'client_credentials') return json(res, 400, { requestId: 'r' + ++counter, errorCode: '400.008.01', errorMessage: 'Invalid Authentication passed' });
        const token = 'token-' + ++counter; good.add(token);
        return json(res, 200, { access_token: token, expires_in: '3599' });
      }
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!good.has(bearer)) return json(res, 401, { requestId: 'r' + ++counter, errorCode: '404.001.03', errorMessage: 'Invalid Access Token' });
      let body; try { body = JSON.parse(raw); } catch { return bad(res, 'Not JSON'); }
      const stamp = String(body.Timestamp || '');
      if (!/^\d{14}$/.test(stamp)) return bad(res, 'Invalid Timestamp');
      if (String(body.BusinessShortCode) !== KEYS.shortCode) return bad(res, 'Invalid BusinessShortCode');
      if (body.Password !== Buffer.from(KEYS.shortCode + KEYS.passkey + stamp).toString('base64')) return bad(res, 'Invalid Password');
      if (url.pathname === '/mpesa/stkpush/v1/processrequest') {
        calls.push({ type: 'push', body });
        const phone = String(body.PhoneNumber);
        if (!/^254[17]\d{8}$/.test(phone) || body.PartyA !== phone) return bad(res, 'Invalid PhoneNumber');
        if (!Number.isInteger(body.Amount) || body.Amount < 1) return bad(res, 'Invalid Amount');
        if (body.TransactionType !== 'CustomerBuyGoodsOnline') return bad(res, 'Invalid TransactionType');
        if (String(body.PartyB) !== KEYS.till) return bad(res, 'Invalid PartyB');
        if (!/^https:\/\//.test(String(body.CallBackURL || ''))) return bad(res, 'Invalid CallBackURL');
        if (String(body.AccountReference || '').length < 1 || String(body.AccountReference).length > 12) return bad(res, 'Invalid AccountReference');
        if (!String(body.TransactionDesc || '')) return bad(res, 'Invalid TransactionDesc');
        const scenario = phone.slice(-2);
        if (scenario === '06') return json(res, 500, { requestId: 'r' + ++counter, errorCode: '500.001.1001', errorMessage: 'Unable to lock subscriber, a transaction is already in process for the current subscriber' });
        if (scenario === '10') return bad(res, 'Invalid CallBackURL');
        if (scenario === '11') return bad(res, 'Invalid BusinessShortCode');
        if (scenario === '12') { req.socket.destroy(); return; }
        const id = ++counter, checkout = 'ws_CO_' + id;
        prompts.set(checkout, { scenario, queries: 0, expiredOnce: false, merchant: 'M' + id, force: null, callBack: body.CallBackURL, amount: body.Amount, phone });
        if (scenario === '13') { req.socket.destroy(); return; }
        return json(res, 200, { MerchantRequestID: 'M' + id, CheckoutRequestID: checkout, ResponseCode: '0', ResponseDescription: 'Success. Request accepted for processing', CustomerMessage: 'Success. Request accepted for processing' });
      }
      if (url.pathname === '/mpesa/stkpushquery/v1/query') {
        const p = prompts.get(body.CheckoutRequestID);
        calls.push({ type: 'query', body });
        if (!p) return bad(res, 'Invalid CheckoutRequestID');
        p.queries++;
        const pending = () => json(res, 500, { requestId: 'r' + ++counter, errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' });
        const done = (code, desc) => json(res, 200, { ResponseCode: '0', ResponseDescription: 'The service request has been accepted successfully', MerchantRequestID: p.merchant, CheckoutRequestID: body.CheckoutRequestID, ResultCode: String(code), ResultDesc: desc });
        const paid = () => done(0, 'The service request is processed successfully.');
        if (p.force === 'paid') return paid();
        if (p.force === 'failed') return done(1032, 'Request cancelled by user');
        if (p.force === 'pending') return pending();
        switch (p.scenario) {
          case '01': return p.queries > 2 ? paid() : pending();
          case '02': return p.queries > 1 ? done(1032, 'Request cancelled by user') : pending();
          case '03': return done(2001, 'The initiator information is invalid.');
          case '04': return done(1037, 'DS timeout user cannot be reached');
          case '05': return done(1, 'The balance is insufficient for the transaction.');
          case '07': return pending();
          case '08':
            if (!p.expiredOnce) { p.expiredOnce = true; good.delete(bearer); return json(res, 401, { requestId: 'r' + ++counter, errorCode: '404.001.03', errorMessage: 'Invalid Access Token' }); }
            return p.queries > 2 ? paid() : pending();
          case '09': return paid();
          // The Sandbox was seen answering a status check with a text code instead of a result number.
          case '14': return p.force === 'paid' ? paid() : done('SFC_IC0003', 'The receiver party information is invalid');
          default: return pending();
        }
      }
      json(res, 404, { errorMessage: 'not found' });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
    server, calls, prompts, base: 'http://127.0.0.1:' + server.address().port,
    count: type => calls.filter(c => c.type === type).length,
    force: (checkout, how) => { prompts.get(checkout).force = how; },
    last: () => [...prompts.keys()].pop(),
  })));
}

// ---------- the pretend callback relay: the REAL worker.js with a stand-in for Cloudflare storage ----------
let workerModule;
async function loadWorker() {
  if (!workerModule) workerModule = (await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(RELAY_FILE, 'utf8')).toString('base64'))).default;
  return workerModule;
}
function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(k) { const v = map.get(k); return v === undefined ? null : v; },
    async put(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
    async list({ prefix, limit }) { const keys = [...map.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name })); return { keys: keys.slice(0, limit), list_complete: keys.length <= limit }; },
  };
}
async function pretendRelay(secrets) {
  const worker = await loadWorker(), kv = fakeKv();
  // The Owner pastes the same two passwords into Cloudflare that the till holds.
  const env = { get PATH_TOKEN() { return secrets.get('relay.pathToken'); }, get POLL_TOKEN() { return secrets.get('relay.token'); }, CALLBACKS: kv };
  const fetchRelay = (method, p, body, headers) => worker.fetch(new Request('https://' + RELAY_HOST + p, { method, body, headers }), env);
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', c => (raw += c));
    req.on('end', async () => {
      const r = await fetchRelay(req.method, req.url, req.method === 'GET' ? undefined : raw, { Authorization: req.headers.authorization || '', 'Content-Type': 'application/json' });
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(await r.text());
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, kv, base: 'http://127.0.0.1:' + server.address().port, fetchRelay, waiting: () => [...kv.map.keys()].filter(k => k.startsWith('cb:')).length })));
}
const callbackBody = (checkout, { code = 0, amount = 150, phone = '254711000007', receipt = 'NLJ7RT61SV', merchant = '29115-34620561-1', desc } = {}) => JSON.stringify({ Body: { stkCallback: Object.assign({ MerchantRequestID: merchant, CheckoutRequestID: checkout, ResultCode: code, ResultDesc: desc || (code === 0 ? 'The service request is processed successfully.' : 'Request cancelled by user') }, code === 0 ? { CallbackMetadata: { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'TransactionDate', Value: 20261209120000 }, { Name: 'PhoneNumber', Value: Number(phone) }] } } : {}) } });

// ---------- the real ledger (ledger.sql on SQLite) ----------
function startLedger(file) {
  const py = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-I', path.join(__dirname, 'ledger_helper.py'), file], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  let buffer = '';
  py.stdout.setEncoding('utf8');
  py.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      const w = waiting.shift();
      if (w) { const r = JSON.parse(line); r.error !== undefined ? w.reject(new Error(r.error)) : w.resolve(r.ok); }
    }
  });
  return {
    call: (op, args) => new Promise((resolve, reject) => { waiting.push({ resolve, reject }); py.stdin.write(JSON.stringify({ op, args }) + '\n'); }),
    stop: () => { try { py.stdin.end(); py.kill(); } catch {} },
  };
}

// ---------- the pretend desktop app: network gate and key store, with the same rules as the Rust code ----------
const SECRET_NAMES = ['mpesa.consumerKey', 'mpesa.consumerSecret', 'mpesa.passkey', 'kra.cmcKey', 'relay.host', 'relay.pathToken', 'relay.token'];
function secretProblem(name, value) {
  if (!SECRET_NAMES.includes(name)) return 'That key name is not allowed.';
  if (!value || value.length > 1024 || !/^[\x21-\x7e]+$/.test(value) || /["\\{}]/.test(value)) return 'That key contains characters that are not allowed.';
  if (name === 'relay.host' && (/[\/:]/.test(value) || value !== value.toLowerCase())) return 'Enter the relay address as a plain host name, in lower case.';
  if ((name === 'relay.pathToken' || name === 'relay.token') && (value.length < 24 || !/^[A-Za-z0-9]+$/.test(value))) return 'Relay passwords must be at least 24 letters and digits.';
  return '';
}
function fillMarkers(till, service, text) {
  return text.replace(/\{\{([^}]*)\}\}/g, (whole, token) => {
    const parts = token.trim().split(':');
    const need = (name, label) => { const v = till.secrets.get(name); if (v === undefined) throw { kind: 'setup', message: 'The ' + label + ' is not saved on this computer yet.' }; return v; };
    const b64 = s => Buffer.from(s).toString('base64');
    if (service === 'mpesa' && parts[0] === 'mpesa.basic' && parts.length === 1) return b64(need('mpesa.consumerKey', 'Safaricom Consumer Key') + ':' + need('mpesa.consumerSecret', 'Safaricom Consumer Secret'));
    if (service === 'mpesa' && parts[0] === 'mpesa.password' && parts.length === 3) {
      if (!/^\d{1,12}$/.test(parts[1]) || !/^\d{14}$/.test(parts[2])) throw { kind: 'refused', message: 'The payment password marker is not valid.' };
      return b64(parts[1] + need('mpesa.passkey', 'Safaricom Passkey') + parts[2]);
    }
    if (service === 'mpesa' && parts[0] === 'relay.callbackUrl' && parts.length === 1) return 'https://' + need('relay.host', 'callback relay address') + '/cb/' + need('relay.pathToken', 'callback relay password');
    if (service === 'relay' && parts[0] === 'relay.token' && parts.length === 1) return need('relay.token', 'callback relay password');
    throw { kind: 'refused', message: 'That marker is not allowed here.' };
  });
}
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
  if (!['mpesa', 'relay'].includes(a.service)) return refuse();
  if (a.method !== 'GET' && a.method !== 'POST') return refuse('That request type is not allowed.');
  if (a.body && a.body.length > 20000) return refuse('The request is too large.');
  if (String(a.url).includes('{{')) return refuse();
  const allowedHeaders = a.service === 'mpesa' ? ['authorization', 'content-type'] : ['authorization', 'content-type', 'accept'];
  if (!Array.isArray(a.headers) || a.headers.some(h => !Array.isArray(h) || h.length !== 2)) return refuse('The headers must be a list of name and value pairs');
  for (const [n, v] of a.headers) if (!allowedHeaders.includes(String(n).toLowerCase()) || /[\x00-\x1f]/.test(v)) return refuse('That header is not allowed.');
  let u; try { u = new URL(a.url); } catch { return refuse(); }
  const testBase = a.service === 'mpesa' ? till.fake.base : till.relay.base;
  const isTest = u.origin === testBase;   // stands in for the real hosts, which are https only
  const realOk = u.protocol === 'https:' && !u.port && !u.username && (a.service === 'mpesa' ? ['api.safaricom.co.ke', 'sandbox.safaricom.co.ke'].includes(u.hostname) : u.hostname === till.secrets.get('relay.host'));
  if (!isTest && !realOk) { till.refused.push(a.url); return refuse(); }
  let headers, body;
  try { headers = a.headers.map(([n, v]) => [n, fillMarkers(till, a.service, v)]); body = a.body == null ? null : fillMarkers(till, a.service, a.body); }
  catch (e) { return { __err: e }; }
  if (!isTest) { till.seenUrls.push({ method: a.method, url: a.url }); return { ok: { status: 400, body: '{"errorCode":"400.008.01","errorMessage":"Invalid Authentication passed"}' } }; }
  const net = till.net, p = u.pathname;
  if (net.down) return { __err: { kind: 'not_sent', message: 'Could not reach the internet (could not resolve host).' } };
  if (a.service === 'relay' && net.relayDown) return { __err: { kind: 'not_sent', message: 'Could not reach the internet (could not resolve host).' } };
  if (a.service === 'relay' && p === '/ack' && net.ackFails) return { __err: { kind: 'unknown', message: 'No answer came back, so it is not known whether the request arrived.' } };
  if (a.service === 'mpesa' && p.includes('stkpushquery') && net.queryDown) return { __err: { kind: 'unknown', message: 'No answer came back, so it is not known whether the request arrived.' } };
  return forward(till, a.method, a.url, headers, body);
}
async function native(till, command, a) {
  try {
    if (command === 'gate_http') return await gate(till, a);
    if (command === 'secret_set') { const bad = secretProblem(a.name, a.value); if (bad) return { __err: { kind: 'refused', message: bad } }; till.secrets.set(a.name, a.value); return { ok: null }; }
    if (command === 'secret_delete') { till.secrets.delete(a.name); return { ok: null }; }
    if (command === 'secret_status') return { ok: { names: [...till.secrets.keys()], relay_host: till.secrets.get('relay.host') || null } };
    if (command === 'ledger_call') {
      if (till.ledgerDown) return { __err: 'The ledger is not available.' };
      const f = till.ledgerFailures.find(x => x.op === a.op && x.times > 0);
      if (f) { f.times--; return { __err: 'simulated database failure' }; }
      try { return { ok: await till.ledgerProc.call(a.op, a.args) }; } catch (e) { return { __err: String(e.message || e) }; }
    }
    return { ok: 'ok' };
  } catch (e) { return { __err: { kind: 'io', message: String(e && e.message || e) } }; }
}

let browser;
async function openTill(opts = {}) {
  const { server, db } = await serve();
  const fake = await pretendSafaricom();
  const secrets = new Map();
  const relay = await pretendRelay(secrets);
  const ledgerFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nitram-ledger-')), 'nitram-pos.sqlite3');
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  const timing = Object.assign({ first: 150, every: 150, max: 2500, tick: 50, done: 60, sweep: 600000, sweepAfter: 0, boot: 20, backoff: 1 }, opts.timing || {});
  await context.addInitScript(([p, t, fakeBase, relayBase, timing]) => {
    window.__nitramMpesaBase = fakeBase;
    window.__nitramRelayBase = relayBase;
    window.__nitramMpesaTiming = timing;
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'storage_info') return { port: p, token: t };
      const r = await window.__native(command, args || {});
      if (r && r.__err !== undefined) throw r.__err;
      return r ? r.ok : null;
    } } };
  }, [port, TOKEN, fake.base, relay.base, timing]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  const till = {
    page, db, errors, fake, relay, secrets, accept: true, promptText: 'Customer refunded KES 150 and the M-Pesa statement was checked',
    seenUrls: [], sent: [], refused: [], net: {}, ledgerDown: false, ledgerFailures: [], ledgerFile, ledgerProc: startLedger(ledgerFile),
    ready: async () => { await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 }); await page.waitForTimeout(300); },
    booted: () => page.evaluate(() => window._nitramMpesaBootPromise || true),
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    tab: async title => { await page.click(`.nav button[title="${title}"]`); await page.waitForTimeout(250); },
    toasts: () => page.evaluate(() => window.__toasts.splice(0)),
    sweep: async () => { await page.evaluate(async () => { for (let i = 0; i < 100 && window._nitramMpesaSweeping; i++) await new Promise(r => setTimeout(r, 20)); await nitramMpesaSweep(); }); },
    attempts: async filter => JSON.parse(await till.ledgerProc.call('pay_list', JSON.stringify(Object.assign({ limit: 500 }, filter || {})))).rows,
    attempt: async id => JSON.parse(await till.ledgerProc.call('pay_get', JSON.stringify({ id }))).row,
    events: async id => JSON.parse(await till.ledgerProc.call('pay_events', JSON.stringify({ id }))).rows.map(e => e.name),
    inbox: async () => JSON.parse(await till.ledgerProc.call('cb_pending', '{}')).rows,
    callback: async (checkout, o) => { const r = await relay.fetchRelay('POST', '/cb/' + secrets.get('relay.pathToken'), callbackBody(checkout, o)); return r.status; },
    restartLedger: async () => { till.ledgerProc.stop(); till.ledgerProc = startLedger(ledgerFile); },
    restart: async () => { await page.reload(); await till.ready(); await spy(); await till.booted(); },
    close: async () => { await context.close(); server.close(); fake.server.close(); relay.server.close(); till.ledgerProc.stop(); },
  };
  await page.exposeFunction('__native', (command, args) => native(till, command, args));
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('dialog', d => (till.accept ? d.accept(till.promptText) : d.dismiss()));
  const spy = () => page.evaluate(() => { window.__toasts = window.__toasts || []; if (window.__spied) return; window.__spied = true; const original = toast; toast = m => { window.__toasts.push(String(m)); original(m); }; });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await till.ready();
  await spy();
  await till.js(() => {
    S.products.unshift({ id: 'T1', barcode: 'T1', name: 'Audit Sugar', cat: 'Grocery', buy: 60, price: 100, stock: 100, reorder: 0 },
      { id: 'T2', barcode: 'T2', name: 'Audit Milk', cat: 'Dairy', buy: 30, price: 50, stock: 100, reorder: 0 },
      { id: 'T3', barcode: 'T3', name: 'Cents Tea', cat: 'Grocery', buy: 10, price: 100.5, stock: 100, reorder: 0 });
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
// The M-Pesa prompt is switched on: keys and relay details go into the pretend protected store, and the settings are saved.
async function switchOn(till, over = {}, keys = KEYS) {
  till.secrets.set('mpesa.consumerKey', keys.key); till.secrets.set('mpesa.consumerSecret', keys.secret); till.secrets.set('mpesa.passkey', keys.passkey);
  till.secrets.set('relay.host', RELAY_HOST); till.secrets.set('relay.pathToken', PATH_TOKEN); till.secrets.set('relay.token', POLL_TOKEN);
  await till.js(([k, over]) => {
    S.mpesa = Object.assign({ enabled: true, env: 'live', type: 'till', till: k.till, shortCode: k.shortCode, keysSaved: true }, over);
    save();
    return nitramMpesaLoadKeys();
  }, [KEYS, over]);
}
async function cartOf(till, ids) {
  await till.tab('New Sale');
  await till.js(list => { list.forEach(id => add(id)); render('sale'); }, ids);
}
async function chooseMpesa(till) { await till.page.click('button.pay:has-text("M-Pesa")'); await till.page.waitForSelector('#modal .modalbox'); }
async function sendPrompt(till, phone) {
  await till.page.fill('#mpesaPhone', phone);
  await till.page.click('#mpesaStart button:has-text("Send M-Pesa prompt")');
}
const boxText = till => till.js(() => document.getElementById('mpesaBox')?.innerText || '');
const modalText = till => till.js(() => document.getElementById('modal')?.innerText || '');
const sales = till => till.js(() => S.sales.length);
async function waitBox(till, text, timeout = 12000) { await till.page.waitForSelector(`#mpesaBox:has-text("${text}")`, { timeout }); }
const activity = till => till.js(() => (S.activityLog || []).map(a => a.action));
// A sale with a prompt that is sent and waiting (the phone ends 07, so Safaricom never answers by itself).
async function waitingPrompt(till, ids = ['T1', 'T2'], phone = '0711000007') {
  await switchOn(till);
  await cartOf(till, ids);
  const ref = await till.js(() => S.cartReference);
  await chooseMpesa(till);
  await sendPrompt(till, phone);
  await waitBox(till, 'Prompt sent');
  const [row] = await till.attempts({ sale_ref: ref });
  return { ref, row, checkout: row.checkout_id };
}
async function openSettingsTab(till) { await till.js(() => { S.activeRole = 'Owner'; S.settingsTab = 'mpesa'; render('settings'); }); await till.page.waitForFunction(() => document.getElementById('mpesaRecon') && document.getElementById('mpesaRecon').innerText !== 'Loading…'); }
const sendable = async till => (await modalText(till)).includes('Send M-Pesa prompt');

const tests = {
  async 'The Owner saves the shop details, and the keys stay out of the saved data and backups'(till) {
    await till.tab('Settings');
    await till.page.click('.settings-tab:has-text("M-Pesa Prompt")');
    check('the tab shows the M-Pesa prompt settings', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompt (Safaricom Daraja)'));
    check('it starts off', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompts are OFF'));
    check('it says plainly that no callback has been proven yet', (await till.js(() => document.querySelector('#page').innerText)).includes('Callback relay: not set up'));
    await till.page.click('#page label.switch:has(#mpesaSetEnabled)');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    await till.wait();
    check('missing details are refused', (await till.toasts()).some(t => /Till number/.test(t)) && (await till.js(() => !S.mpesa?.enabled)));
    await till.page.fill('#mpesaSetTill', '5551234');
    await till.page.fill('#mpesaSetKey', KEYS.key);
    await till.page.fill('#mpesaSetSecret', KEYS.secret);
    await till.page.fill('#mpesaSetPasskey', KEYS.passkey);
    await till.page.fill('#mpesaSetShort', '174379');
    await till.page.fill('#mpesaSetRelay', 'not-secure.example/x/y');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    await till.wait();
    check('a relay address with a path is refused', (await till.toasts()).some(t => /relay address/.test(t)) && (await till.js(() => !S.mpesa?.enabled)) && till.secrets.size === 0);
    await till.page.fill('#mpesaSetRelay', 'https://Nitram-Callbacks.Test.workers.dev/');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    await till.page.waitForFunction(() => window._nitramKeys.relayHost === 'nitram-callbacks.test.workers.dev');
    check('a pasted https:// address is cleaned up to the plain host name', till.secrets.get('relay.host') === 'nitram-callbacks.test.workers.dev');
    same('without the relay passwords the prompt stays off', await till.js(() => [S.mpesa.enabled, S.mpesa.till, S.mpesa.shortCode, S.mpesa.env, S.mpesa.type, nitramMpesaReady()]), [true, '5551234', '174379', 'live', 'till', false]);
    check('and the page says what is still needed', (await till.js(() => document.querySelector('#page').innerText)).includes('Still needed: Callback relay address and passwords'));
    await till.page.click('#page button:has-text("Create the relay passwords")');
    await till.page.waitForSelector('#mpesaPwPath');
    const shown = await till.js(() => [document.getElementById('mpesaPwPath').textContent, document.getElementById('mpesaPwPoll').textContent]);
    same('two long passwords are shown once and kept in the protected store', [shown[0] === till.secrets.get('relay.pathToken'), shown[1] === till.secrets.get('relay.token'), shown[0].length >= 40, shown[0] !== shown[1]], [true, true, true, true]);
    check('they are not in the saved data', !JSON.stringify(await till.js(() => S)).includes(shown[0]) && !JSON.stringify(await till.js(() => S)).includes(shown[1]));
    await till.page.click('#mpesaRelayMsg button:has-text("I have copied them")');
    await till.wait(300);
    check('after that they are gone from the screen', !(await till.js(() => document.body.innerText)).includes(shown[0]));
    same('now it is ready', await till.js(() => nitramMpesaReady()), true);
    check('the page says it is on', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompts are ON (Live: real money)'));
    check('and still does not claim the callback works', (await till.js(() => document.querySelector('#page').innerText)).includes('no real Safaricom callback has been received yet'));
    same('the keys are not shown again, only that they are saved', await till.js(() => [document.getElementById('mpesaSetKey').value, document.getElementById('mpesaSetSecret').value, document.getElementById('mpesaSetKey').placeholder.startsWith('Saved')]), ['', '', true]);
    same('the three keys are in the protected store', [till.secrets.get('mpesa.consumerKey'), till.secrets.get('mpesa.consumerSecret'), till.secrets.get('mpesa.passkey')], [KEYS.key, KEYS.secret, KEYS.passkey]);
    const stateText = JSON.stringify(await till.js(() => S));
    check('the keys are not in the data the app saves', !stateText.includes(KEYS.key) && !stateText.includes(KEYS.secret) && !stateText.includes(KEYS.passkey) && !(till.db.state || '').includes(KEYS.secret) && !(till.db.state || '').includes(KEYS.passkey));
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    await till.wait(300);
    check('saving again with the key boxes empty keeps the keys', till.secrets.get('mpesa.consumerSecret') === KEYS.secret && till.secrets.get('mpesa.passkey') === KEYS.passkey);
    const backup = await till.js(() => nitramBackupState());
    same('a backup file has the Till but no keys', [backup.mpesa.till, backup.mpesa.key, backup.mpesa.secret, backup.mpesa.passkey, backup.mpesa.keysSaved], ['5551234', undefined, undefined, undefined, undefined]);
    check('a backup file does not contain the key text anywhere', !JSON.stringify(backup).includes(KEYS.secret) && !JSON.stringify(backup).includes(KEYS.passkey) && !JSON.stringify(backup).includes(shown[0]));
    const restored = await till.js(() => { const data = nitramBackupState(); data.mpesa.secret = 'LEAKED-FROM-OLD-FILE'; nitramKeepMpesaKeys(data); return data.mpesa; });
    check('restoring a backup keeps the keys on this computer and takes none from the file', restored.secret === undefined && restored.keysSaved === true && till.secrets.get('mpesa.consumerSecret') === KEYS.secret);
    check('the activity log does not hold the keys', !JSON.stringify(await till.js(() => S.activityLog)).includes(KEYS.secret));
    await till.js(() => { S.settingsTab = 'general'; S.activeRole = 'Cashier'; setSettingsTab('mpesa'); });
    check('a cashier cannot open the tab', (await till.toasts()).some(t => /Only the Owner/.test(t)) && (await till.js(() => S.settingsTab !== 'mpesa')));
    check('and the panel itself refuses', await till.js(() => nitramMpesaSettingsPanel().includes('Only the Owner can change')));
  },

  async 'Test the keys: good keys are accepted and wrong ones are explained'(till) {
    await switchOn(till);
    await till.js(() => { S.settingsTab = 'mpesa'; render('settings'); });
    await till.page.click('#page button:has-text("Test the keys")');
    await till.page.waitForFunction(() => /accepted/.test(document.getElementById('mpesaTestMsg').innerText));
    check('good keys: accepted', true);
    await till.page.fill('#mpesaSetSecret', 'WRONG-SECRET');
    await till.page.click('#page button:has-text("Test the keys")');
    await till.page.waitForFunction(() => /did not accept the Consumer key/.test(document.getElementById('mpesaTestMsg').innerText));
    check('wrong secret: a clear message', true);
    check('the wrong secret was kept so the Owner can fix it, nothing was charged', (await till.fake.count('push')) === 0 && till.secrets.get('mpesa.consumerSecret') === 'WRONG-SECRET');
    check('the message does not repeat the secret', !(await till.js(() => document.getElementById('mpesaTestMsg').innerText)).includes('WRONG-SECRET'));
  },

  async 'A customer who pays: the sale completes only after Safaricom says so'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    const ref = await till.js(() => S.cartReference);
    await chooseMpesa(till);
    check('the prompt window opens', (await till.js(() => document.getElementById('modal').innerText)).includes('Send M-Pesa prompt'));
    check('the old pretend STK button is gone', !(await till.js(() => document.getElementById('modal').innerText)).includes('STK Push / Continue'));
    await till.page.fill('#mpesaPhone', '071200');
    await till.page.click('#mpesaStart button:has-text("Send M-Pesa prompt")');
    check('a bad number is refused before anything is sent', (await till.fake.count('push')) === 0 && (await till.toasts()).some(t => /Safaricom number/.test(t)) && (await till.attempts()).length === 0);
    await till.js(() => { window.__seen = []; new MutationObserver(() => { const box = document.getElementById('mpesaBox'); if (box) window.__seen.push(box.innerText); }).observe(document.getElementById('modal'), { childList: true, subtree: true, characterData: true }); });
    await sendPrompt(till, '0711 000 001');
    await waitBox(till, 'Prompt sent');
    const push = till.fake.calls.find(c => c.type === 'push').body;
    same('Safaricom got the right request', [push.Amount, push.PhoneNumber, push.PartyA, push.PartyB, push.BusinessShortCode, push.TransactionType], [150, '254711000001', '254711000001', KEYS.till, KEYS.shortCode, 'CustomerBuyGoodsOnline']);
    check('the callback address sent to Safaricom is the relay address with its secret path', push.CallBackURL === 'https://' + RELAY_HOST + '/cb/' + PATH_TOKEN, push.CallBackURL);
    check('the number was shown hidden', (await boxText(till)).includes('0711***001') && !(await boxText(till)).includes('0711000001'));
    same('no sale while the customer has not paid', await sales(till), 0);
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    check('the cashier saw "Payment received" before the sale closed', (await till.js(() => window.__seen)).some(t => t.includes('Payment received') && t.includes('confirmed by Safaricom')));
    const out = await till.js(() => ({ sale: S.sales[0], stock: [prod('T1').stock, prod('T2').stock], modal: document.getElementById('modal').style.display, payment: S.payment, details: S.paymentDetails, cart: S.cart.length }));
    same('the sale is saved as M-Pesa with the confirmation', [out.sale.payment, out.sale.total, out.sale.paymentDetails.verified, out.sale.paymentDetails.mode, out.sale.paymentDetails.status, out.sale.paymentDetails.phone], ['M-Pesa', 150, true, 'stk', 'confirmed', '254711000001']);
    check('the sale keeps the Safaricom request number', /^ws_CO_\d+$/.test(out.sale.paymentDetails.checkoutRequestId));
    same('stock was reduced, the window closed and the cart cleared', [out.stock, out.modal, out.payment, out.details, out.cart], [[99, 99], 'none', 'Cash', null, 0]);
    check('only one prompt was sent, and Safaricom was asked more than once', (await till.fake.count('push')) === 1 && (await till.fake.count('query')) >= 3);
    check('only one access token was needed', (await till.fake.count('token')) === 1);
    check('the receipt says Safaricom confirmed it', await till.js(() => { receipt(S.sales[0]); return document.getElementById('modal').innerText.includes('Confirmed by Safaricom'); }));
    const log = await activity(till);
    check('the activity log shows the prompt and the confirmation', log.includes('M-Pesa prompt sent') && log.includes('M-Pesa payment confirmed by Safaricom'), log);
    await till.page.waitForFunction(() => true);
    const [row] = await till.attempts({ sale_ref: ref });
    same('the ledger links the payment to the sale and its receipt', [row.status, row.sale_ref, row.data.receipt, row.data.saleId === out.sale.id, row.checkout_id === out.sale.paymentDetails.checkoutRequestId, out.sale.paymentDetails.attemptId === row.id], ['matched', ref, out.sale.receipt, true, true, true]);
    same('and keeps the whole story in order', (await till.events(row.id)).filter((n, i, all) => all.indexOf(n) === i), ['created', 'prompt_sent', 'confirmed', 'matched']);
  },

  async 'A customer who does not pay: nothing is sold, and each reason is explained'(till) {
    await switchOn(till);
    const cases = [['0711000002', 'Customer cancelled'], ['0711000003', 'Wrong PIN'], ['0711000004', 'No answer'], ['0711000005', 'Not enough M-Pesa balance']];
    for (const [phone, words] of cases) {
      await cartOf(till, ['T1']);
      await chooseMpesa(till);
      await sendPrompt(till, phone);
      await waitBox(till, words);
      same(words + ': no sale and no stock taken', await till.js(() => [S.sales.length, prod('T1').stock]), [0, 100]);
      await till.page.click('#mpesaBox button:has-text("Back")');
      await till.page.waitForSelector('#mpesaStart');
      check(words + ': Back returns to the number screen', (await till.js(() => document.getElementById('modal').innerText)).includes('Send M-Pesa prompt'));
      await till.js(() => closeModal());
      await till.js(() => { S.cart = []; S.cartReference = null; S.payment = 'Cash'; S.paymentDetails = null; render('sale'); });
    }
    const log = await activity(till);
    check('each failure is in the activity log', log.filter(a => a === 'M-Pesa prompt not paid').length === 4, log);
    same('each failure is in the payment ledger with Safaricom\'s reason', (await till.attempts()).map(r => [r.status, r.data.resultCode]).sort(), [['failed', 1], ['failed', 1032], ['failed', 1037], ['failed', 2001]]);
  },

  async 'Send again after a failure works, and a refused prompt is explained'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000002');
    await waitBox(till, 'Customer cancelled');
    await till.page.click('#mpesaBox button:has-text("Send again")');
    await waitBox(till, 'Prompt sent');
    same('a new prompt went to the same customer', [till.fake.count('push'), till.fake.calls.filter(c => c.type === 'push').map(c => c.body.PhoneNumber)], [2, ['254711000002', '254711000002']]);
    await till.page.waitForSelector('#mpesaBox:has-text("Customer cancelled")');
    await till.page.click('#mpesaBox button:has-text("Back")');
    await till.js(() => closeModal());
    await chooseMpesa(till);
    await sendPrompt(till, '0711000006');
    await waitBox(till, 'could not be sent');
    check('a phone that already has a prompt open: a clear message', (await boxText(till)).includes('already has an M-Pesa prompt open'), await boxText(till));
    await till.page.click('#mpesaBox button:has-text("Back")');
    await till.js(() => closeModal());
    await chooseMpesa(till);
    await sendPrompt(till, '0711000010');
    await waitBox(till, 'could not be sent');
    check('Safaricom refusing the callback address: says where to fix it', (await boxText(till)).includes('callback address'), await boxText(till));
    await till.page.click('#mpesaBox button:has-text("Back")');
    await till.js(() => closeModal());
    await chooseMpesa(till);
    await sendPrompt(till, '0711000011');
    await waitBox(till, 'could not be sent');
    check('Safaricom refusing the shortcode: says where to fix it', (await boxText(till)).includes('Till or passkey'), await boxText(till));
    same('none of these made a sale', await sales(till), 0);
    same('every refused prompt is in the ledger as not paid, and none is left open', (await till.attempts()).map(r => r.status), ['failed', 'failed', 'failed', 'failed', 'failed']);
  },

  async 'A customer who never answers: the screen times out and can check again'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000007');
    await waitBox(till, 'No answer yet');
    check('it offers Check again and Send again', (await boxText(till)).includes('Check again') && (await boxText(till)).includes('Send again'));
    await till.page.click('#mpesaBox button:has-text("Check again")');
    await till.wait(300);
    check('checking again while unpaid says so and sells nothing', (await till.toasts()).some(t => /Still no payment/.test(t)) && (await sales(till)) === 0);
    same('the screen is still waiting for a decision', (await boxText(till)).includes('No answer yet'), true);
    await till.page.click('#mpesaBox button:has-text("Send again")');
    await waitBox(till, 'Earlier prompt not finished');
    check('Send again is refused while Safaricom has not said how the first prompt ended', (await till.fake.count('push')) === 1 && !(await boxText(till)).includes('Send again'), await boxText(till));
  },

  async 'Cancel asks first, and a payment made while cancelling still counts'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000007');
    await waitBox(till, 'Prompt sent');
    till.accept = false;
    await till.page.click('#mpesaBox button:has-text("Cancel")');
    await till.wait(400);
    check('answering No keeps waiting', (await boxText(till)).includes('Prompt sent') && (await sales(till)) === 0);
    till.accept = true;
    await till.page.click('#mpesaBox button:has-text("Cancel")');
    await till.wait(400);
    same('answering Yes closes it without a sale', await till.js(() => [document.getElementById('modal').style.display, S.sales.length, S.paymentDetails, !!window._nitramMpesaRun]), ['none', 0, null, false]);
    check('the cancellation is in the activity log, and says Safaricom was not asked to cancel', (await activity(till)).includes('M-Pesa prompt cancelled by cashier') && JSON.stringify(await till.js(() => S.activityLog)).includes('Safaricom was not asked to cancel it'));
    const [kept] = await till.attempts();
    same('the ledger still tracks that prompt as open, marked as cancelled by the cashier only', [kept.status, !!kept.data.cashierCancelled], ['prompt_sent', true]);
    await till.js(() => { S.cart = []; S.cartReference = null; render('sale'); });
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000009');
    await till.page.waitForSelector('#mpesaBox:has-text("Prompt sent")');
    await till.page.click('#mpesaBox button:has-text("Cancel")').catch(() => {});
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    same('a customer who had already paid is not lost by pressing Cancel', await till.js(() => [S.sales[0].total, S.sales[0].paymentDetails.verified]), [150, true]);
  },

  async 'Closing the window while waiting does not send a second prompt'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await waitBox(till, 'Prompt sent');
    await till.js(() => closeModal());
    await till.wait(400);
    same('nothing was sold while the window was closed', await sales(till), 0);
    await till.page.click('button.pay:has-text("M-Pesa")');
    await waitBox(till, 'Prompt sent');
    check('reopening M-Pesa shows the same waiting prompt, not a new form', !(await till.js(() => document.getElementById('modal').innerText)).includes('Send M-Pesa prompt'));
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    same('one prompt, one sale', [till.fake.count('push'), await sales(till)], [1, 1]);
  },

  async 'An expired access token is renewed without bothering the cashier'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000008');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 12000 });
    check('the sale still completed', true);
    check('a second access token was fetched', (await till.fake.count('token')) === 2, till.fake.count('token'));
  },

  async 'Pressing Send twice sends one prompt'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await till.page.fill('#mpesaPhone', '0711000007');
    await till.page.evaluate(() => { nitramMpesaSend(); nitramMpesaSend(); });
    await waitBox(till, 'Prompt sent');
    same('one prompt', till.fake.count('push'), 1);
    same('and one record of it', (await till.attempts()).length, 1);
  },

  async 'A total with cents cannot be sent as a prompt'(till) {
    await switchOn(till);
    await cartOf(till, ['T3']);
    await chooseMpesa(till);
    const text = await till.js(() => document.getElementById('modal').innerText);
    check('it explains why', /whole number of shillings/.test(text), text);
    check('there is no Send button, but the manual option is there', !text.includes('Send M-Pesa prompt') && text.includes('record manually'));
    await till.js(() => closeModal());
    await till.js(() => { S.mpesa.requireVerified = true; save(); });
    await chooseMpesa(till);
    check('with the Owner rule on, no manual option either', !(await till.js(() => document.getElementById('modal').innerText)).includes('record manually'));
  },

  async 'A shift must be open and the stock must be there before a prompt is sent'(till) {
    await switchOn(till);
    await till.js(() => { S.requireShift = true; S.shift = null; save(); });
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    check('no shift: it says so and offers no Send', /Open a cashier shift/.test(await till.js(() => document.getElementById('modal').innerText)) && (await till.fake.count('push')) === 0);
    await till.js(() => { closeModal(); S.requireShift = false; S.products.find(p => p.id === 'T1').stock = 0; save(); render('sale'); });
    await chooseMpesa(till);
    check('no stock: it says so and sends nothing', /insufficient/.test(await till.js(() => document.getElementById('modal').innerText)) && (await till.fake.count('push')) === 0);
  },

  async 'Manual M-Pesa still works unless the Owner requires Safaricom confirmation'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await till.page.click('#mpesaStart button:has-text("record manually")');
    const legacy = await till.js(() => document.getElementById('modal').innerText);
    check('the manual window opens without the pretend STK button', legacy.includes('Record manual M-Pesa') && !legacy.includes('STK Push / Continue'), legacy);
    await till.page.fill('#mpesaManualRef', 'abc123xyz');
    await till.page.click('#modal button:has-text("Record manual M-Pesa")');
    await till.page.waitForFunction(() => S.sales.length === 1);
    same('the sale is recorded as manual, not confirmed', await till.js(() => [S.sales[0].paymentDetails.mode, S.sales[0].paymentDetails.verified, S.sales[0].paymentDetails.reference]), ['manual', false, 'ABC123XYZ']);
    check('and nothing was asked of Safaricom', (await till.fake.count('push')) === 0);
    await till.js(() => { S.mpesa.requireVerified = true; save(); });
    await cartOf(till, ['T2']);
    await till.js(() => { S.payment = 'M-Pesa'; S.paymentDetails = { method: 'M-Pesa', phone: '', status: 'demo-confirmed', reference: 'FAKE', mode: 'manual' }; completeSale(); });
    await till.wait(300);
    same('with the Owner rule on, a manual record cannot complete the sale', await sales(till), 1);
    check('and the cashier is sent back to the payment step', (await till.toasts()).some(t => /Complete the M-Pesa payment step first/.test(t)));
  },

  async 'With the prompt off, M-Pesa works exactly as before'(till) {
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    const text = await till.js(() => document.getElementById('modal').innerText);
    check('the old window with its manual option', text.includes('Record manual M-Pesa') && text.includes('STK Push / Continue'), text);
    await till.js(() => { S.mpesa = { enabled: true, till: '5551234' }; save(); closeModal(); });
    await chooseMpesa(till);
    check('switched on but with the keys missing, it also stays as before', (await till.js(() => document.getElementById('modal').innerText)).includes('Record manual M-Pesa'));
    await switchOn(till);
    await till.js(() => { closeModal(); });
    till.secrets.delete('mpesa.passkey');
    await till.js(() => nitramMpesaLoadKeys());
    await chooseMpesa(till);
    check('with the callback relay missing it stays as before too, and sends no prompt', (await till.js(() => document.getElementById('modal').innerText)).includes('Record manual M-Pesa') && (await till.fake.count('push')) === 0);
    await till.js(() => { closeModal(); });
    till.secrets.set('mpesa.passkey', KEYS.passkey); till.secrets.delete('relay.host');
    await till.js(() => nitramMpesaLoadKeys());
    await chooseMpesa(till);
    check('without the relay address it also stays as before', (await till.js(() => document.getElementById('modal').innerText)).includes('Record manual M-Pesa') && (await till.fake.count('push')) === 0);
  },

  async 'The KES 1 test prompt works from Settings and sells nothing'(till) {
    await switchOn(till);
    await till.js(() => { S.settingsTab = 'mpesa'; render('settings'); });
    await till.page.click('#page button:has-text("Send a KES 1 test prompt")');
    await till.page.fill('#mpesaPhone', '0711000009');
    await till.page.click('#mpesaStart button:has-text("Send KES 1 prompt")');
    await waitBox(till, 'Payment received');
    check('it says the setup works', (await boxText(till)).includes('Your M-Pesa setup works'));
    same('Safaricom was asked for KES 1', till.fake.calls.find(c => c.type === 'push').body.Amount, 1);
    await till.page.click('#mpesaBox button:has-text("Close")');
    await till.wait(300);
    same('no sale was made, and Settings is showing again', await till.js(() => [S.sales.length, document.querySelector('#page h1').innerText]), [0, 'Settings']);
    const [row] = await till.attempts();
    same('the test payment is closed in the ledger and does not wait for the Owner', [row.status, row.sale_ref.startsWith('TEST-'), row.data.resolution && row.data.resolution.by], ['settled', true, 'automatic']);
  },

  async 'The app calls Safaricom\'s real addresses, in the right order'(till) {
    await switchOn(till, {}, Object.assign({}, KEYS, { key: 'k', secret: 's', passkey: 'p'.repeat(40) }));
    await till.js(() => { delete window.__nitramMpesaBase; });
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await waitBox(till, 'could not be sent');
    same('live uses the live address and starts with the access token', till.seenUrls.map(u => u.method + ' ' + u.url), ['GET https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials']);
    await till.js(() => { closeModal(); window._nitramMpesaRun = null; S.mpesa.env = 'sandbox'; save(); S.settingsTab = 'mpesa'; render('settings'); });
    till.seenUrls.length = 0;
    // In Sandbox the prompt can only be sent from the Settings test button, never at checkout.
    await till.page.click('#page button:has-text("Send a KES 1 test prompt")');
    await till.page.fill('#mpesaPhone', '0711000001');
    await till.page.click('#mpesaStart button:has-text("Send KES 1 prompt")');
    await waitBox(till, 'could not be sent');
    same('sandbox uses the sandbox address', till.seenUrls.map(u => u.url), ['https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials']);
    check('the Consumer secret is not in the message shown to the cashier', !(await boxText(till)).includes('s:'));
    same('nothing was refused by the network gate', till.refused, []);
  },

  async 'The small helpers do what Safaricom expects'(till) {
    same('timestamp is Nairobi time', await till.js(() => nitramMpesaStamp(new Date('2026-12-07T19:30:05Z'))), '20261207223005');
    same('timestamp rolls over midnight in Nairobi', await till.js(() => nitramMpesaStamp(new Date('2026-12-31T21:00:00Z'))), '20270101000000');
    same('phone numbers', await till.js(() => ['0712345678', '+254712345678', '254712345678', '712345678', '0112345678', '0812345678', '071234567', '07123456789', 'abc', ''].map(nitramMpesaPhone)), ['254712345678', '254712345678', '254712345678', '254712345678', '254112345678', '', '', '', '', '']);
    same('masked number', await till.js(() => nitramMpesaMask('254712345678')), '0712***678');
    const security = await till.js(() => { const s = nitramMpesaSecurity({ shortCode: '174379', passkey: 'KEY' }); return [s.BusinessShortCode, s.Password === '{{mpesa.password:174379:' + s.Timestamp + '}}', JSON.stringify(s).includes('KEY')]; });
    same('the password is only a marker (shortcode and time stamp) that the desktop app turns into the real password', security, ['174379', true, false]);
  },

  // ================= new in the hardening: all SIMULATED, see the label at the top =================

  async 'Restart during a pending payment: the prompt is remembered, never repeated, and the sale completes'(till) {
    const { ref, row, checkout } = await waitingPrompt(till);
    same('the prompt is in the ledger with everything needed to recover it', [row.status, row.sale_ref, row.data.amount, row.data.phone, /^M\d+$/.test(row.data.merchantId), !!row.data.initiatedAt, !!row.created_at], ['prompt_sent', ref, 150, '254711000007', true, true, true]);
    // power cut: the page and the ledger program both vanish. Only the files on disk are left.
    await till.restartLedger();
    await till.restart();
    await till.tab('New Sale');
    same('the cart and its receipt reference came back', await till.js(() => [S.cart.length, S.cartReference]), [2, ref]);
    await chooseMpesa(till);
    await till.page.waitForSelector('#mpesaBox');
    check('M-Pesa shows the earlier prompt, not a blank form', !(await sendable(till)), await modalText(till));
    same('no second prompt was sent', await till.fake.count('push'), 1);
    till.fake.force(checkout, 'paid');
    await till.page.waitForFunction(() => S.sales.length === 1 || /Check again/.test(document.getElementById('mpesaBox')?.innerText || ''), null, { timeout: 10000 });
    if (!(await sales(till))) await till.page.click('#mpesaBox button:has-text("Check again")');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    same('one sale, and still only one prompt', [await sales(till), await till.fake.count('push')], [1, 1]);
    const sale = await till.js(() => S.sales[0]);
    const after = await till.attempt(row.id);
    same('the payment is matched to that sale', [after.status, after.data.receipt, sale.paymentDetails.checkoutRequestId], ['matched', sale.receipt, checkout]);
  },

  async 'A prompt whose outcome is unknown is never repeated, even after a restart, until the Owner resolves it'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    const ref = await till.js(() => S.cartReference);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000012');
    await waitBox(till, 'Not sure the prompt was sent');
    check('the cashier is told why another prompt is not sent', /another prompt is not sent/.test(await boxText(till)) && !(await boxText(till)).includes('Send again'), await boxText(till));
    const [row] = await till.attempts();
    same('the ledger says the outcome is not known', [row.status, row.sale_ref, row.checkout_id], ['unknown_push', ref, null]);
    await till.restartLedger();
    await till.restart();
    await till.tab('New Sale');
    await chooseMpesa(till);
    await waitBox(till, 'Not sure the last prompt was sent');
    check('after a restart it still will not send another, and offers no Send button', (await till.fake.count('push')) === 1 && !(await sendable(till)) && !(await boxText(till)).includes('Send again'));
    await till.js(() => { closeModal(); window.__nitramMpesaTiming.minute = 1; });
    await openSettingsTab(till);
    check('the Owner sees it in the list of payments needing attention', /not known whether the prompt reached the customer/.test(await till.js(() => document.getElementById('mpesaRecon').innerText)));
    await till.page.click('#mpesaRecon button:has-text("Resolve")');
    await till.page.waitForFunction(() => /Nothing needs attention/.test(document.getElementById('mpesaRecon').innerText));
    const closed = await till.attempt(row.id);
    same('resolving closes it with the Owner\'s note kept', [closed.status, closed.data.resolution.was, /refunded/.test(closed.data.resolution.note)], ['settled', 'unknown_push', true]);
    check('and the closure is in the event trail', (await till.events(row.id)).includes('settled'));
    await till.tab('New Sale');
    await chooseMpesa(till);
    check('now a new prompt can be sent for the sale', await sendable(till));
    await sendPrompt(till, '0711000009');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    same('the second prompt paid and the sale completed', [await till.fake.count('push'), await sales(till)], [2, 1]);
  },

  async 'A payment after the cashier cancelled is kept for the Owner, and is used if the same sale is still open'(till) {
    const { ref, row, checkout } = await waitingPrompt(till, ['T1']);
    await till.page.click('#mpesaBox button:has-text("Cancel")');
    await till.wait(400);
    same('the cashier cancelled: no sale, and the screen is closed', await till.js(() => [S.sales.length, document.getElementById('modal').style.display]), [0, 'none']);
    // the customer pays anyway, a little later
    till.fake.force(checkout, 'paid');
    same('Safaricom\'s callback reaches the relay', await till.callback(checkout, { amount: 100, phone: '254711000007' }), 200);
    same('and waits there', till.relay.waiting(), 1);
    await till.sweep();
    const a = await till.attempt(row.id);
    same('the payment is recorded as received, flagged as cancelled at the till, with the M-Pesa code', [a.status, !!a.data.cashierCancelled, a.data.mpesaReceipt, a.data.callbackSays, a.data.confirmedBy], ['confirmed', true, 'NLJ7RT61SV', 'paid', 'callback+query']);
    check('no sale was made by itself and no stock moved', (await sales(till)) === 0 && (await till.js(() => prod('T1').stock)) === 100);
    same('the relay was told it can forget the callback, and the inbox is clear', [till.relay.waiting(), (await till.inbox()).length], [0, 0]);
    await till.js(() => { window.__nitramMpesaTiming.minute = 1; });
    await openSettingsTab(till);
    const recon = await till.js(() => document.getElementById('mpesaRecon').innerText);
    check('the Owner is told the customer paid after the cashier cancelled', /paid after the cashier cancelled/.test(recon) && recon.includes('NLJ7RT61SV'), recon);
    check('the page now says a real callback was received and processed', (await till.js(() => document.querySelector('#page').innerText)).includes('a real Safaricom callback has been received and processed'));
    // the same sale is still open, so the payment is used for it instead of asking again
    await till.js(() => { window.__nitramMpesaTiming.minute = 60000; });
    await till.tab('New Sale');
    await till.js(() => add('T2'));
    await chooseMpesa(till);
    await waitBox(till, 'sale total changed');
    same('if the cart changed, the payment is NOT used and the cashier is stopped', [await sales(till), await till.fake.count('push')], [0, 1]);
    await till.js(() => { closeModal(); window._nitramMpesaRun = null; removeItem('T2'); });
    await chooseMpesa(till);
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    same('with the cart as it was, the payment already received completes the sale without a new prompt', [await till.fake.count('push'), (await till.attempt(row.id)).status, (await till.attempt(row.id)).sale_ref], [1, 'matched', ref]);
  },

  async 'A callback that arrives twice, or late, changes nothing twice'(till) {
    const { row, checkout } = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(checkout, 'paid');
    for (let i = 0; i < 3; i++) await till.callback(checkout, { amount: 100 });
    same('three copies sent by Safaricom are one result at the relay', till.relay.waiting(), 1);
    till.net.ackFails = true;   // the till collects it but the relay is never told, so it offers the same one again
    await till.sweep();
    await till.sweep();
    same('collected twice, handled once', (await till.events(row.id)).filter(n => n === 'callback_received').length, 1);
    same('the relay still holds it, because it was not told', till.relay.waiting(), 1);
    till.net.ackFails = false;
    await till.sweep();
    same('once the till can tell the relay, it is cleared', till.relay.waiting(), 0);
    const names = await till.events(row.id);
    same('the payment was confirmed once and nothing else happened twice', [names.filter(n => n === 'confirmed').length, (await till.attempt(row.id)).status], [1, 'confirmed']);
    // a callback that comes much later, after the sale has used the payment
    await till.tab('New Sale');
    await chooseMpesa(till);
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    same('the sale used the payment once', (await till.attempt(row.id)).status, 'matched');
    await till.callback(checkout, { amount: 100, desc: 'delivered again a day later' });
    await till.sweep();
    const late = await till.attempt(row.id);
    same('a late repeat is recorded but changes neither the state nor the sale', [late.status, await sales(till), (await till.events(row.id)).filter(n => n === 'confirmed').length, (await till.events(row.id)).filter(n => n === 'matched').length], ['matched', 1, 1, 1]);
  },

  async 'When the callback and Safaricom\'s status check disagree, nothing is sold and the Owner is told'(till) {
    // 1. the callback says paid, Safaricom's own answer says not paid
    let one = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(one.checkout, 'failed');
    await till.callback(one.checkout, { amount: 100 });
    await till.sweep();
    let a = await till.attempt(one.row.id);
    same('callback paid / status check failed: the state does not move, and it is flagged', [a.status, a.data.attention, a.data.callbackSays], ['prompt_sent', 'disagreement', 'paid']);
    await till.tab('New Sale');
    await chooseMpesa(till);
    await waitBox(till, 'needs the Owner');
    same('the cashier cannot complete the sale, nor send another prompt', [await sales(till), await till.fake.count('push'), (await boxText(till)).includes('Send again')], [0, 1, false]);
    // 2. the callback says not paid, Safaricom's own answer says paid
    await till.js(() => { S.cart = []; S.cartReference = null; S.paymentDetails = null; window._nitramMpesaRun = null; closeModal(); render('sale'); });
    let two = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(two.checkout, 'paid');
    await till.callback(two.checkout, { code: 1032 });
    await till.sweep();
    a = await till.attempt(two.row.id);
    same('callback not paid / status check paid: also flagged and not confirmed', [a.status, a.data.attention, a.data.callbackSays], ['prompt_sent', 'disagreement', 'failed']);
    // 3. the callback and the status check agree it was paid, but for another amount
    await till.js(() => { S.cart = []; S.cartReference = null; S.paymentDetails = null; render('sale'); });
    let three = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(three.checkout, 'paid');
    await till.callback(three.checkout, { amount: 90 });
    await till.sweep();
    a = await till.attempt(three.row.id);
    same('an amount that is not the amount asked for is flagged and never confirmed', [a.status, a.data.attention], ['prompt_sent', 'amount_mismatch']);
    await till.js(() => { window.__nitramMpesaTiming.minute = 1; });
    await openSettingsTab(till);
    const recon = await till.js(() => document.getElementById('mpesaRecon').innerText);
    check('the Owner\'s list shows all three', (recon.match(/disagree/g) || []).length === 2 && /not the amount asked for/.test(recon), recon);
    same('no sale was made by any of them', await sales(till), 0);
  },

  async 'Network interruptions never lose or invent a payment'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    till.net.down = true;
    await sendPrompt(till, '0711000007');
    await waitBox(till, 'could not be sent');
    check('no internet: the cashier is told, and Safaricom was not contacted', (await boxText(till)).includes('Could not reach') && (await till.fake.count('push')) === 0);
    let [first] = await till.attempts();
    same('the ledger says it was never sent, so it is safe to send again', [first.status, first.data.pushOutcome], ['failed', 'not_sent']);
    till.net.down = false;
    await till.page.click('#mpesaBox button:has-text("Send again")');
    await waitBox(till, 'Prompt sent');
    same('after the connection came back one prompt was sent', await till.fake.count('push'), 1);
    // Safaricom cannot be asked for a while
    till.net.queryDown = true;
    await till.page.click('#mpesaBox button:has-text("Check now")');
    await till.wait(500);
    check('a status check that gets no answer says so and sells nothing', (await till.toasts()).some(t => /Could not check with Safaricom/.test(t)) && (await sales(till)) === 0);
    const [open] = (await till.attempts()).filter(r => r.status === 'prompt_sent');
    same('and the prompt is still tracked, not forgotten and not failed', open.status, 'prompt_sent');
    till.net.queryDown = false;
    till.fake.force(open.checkout_id, 'paid');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    same('when Safaricom can be reached again the payment is picked up', [await sales(till), await till.fake.count('push')], [1, 1]);
  },

  async 'Callbacks wait at the relay while the till is offline, and nothing is lost'(till) {
    const { row, checkout } = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(checkout, 'paid');
    await till.callback(checkout, { amount: 100 });
    till.net.down = true;   // the whole internet connection is down
    await till.sweep();
    same('the till cannot reach anything: nothing changes, nothing is lost', [(await till.attempt(row.id)).status, till.relay.waiting()], ['prompt_sent', 1]);
    till.net.down = false;
    till.net.relayDown = true;   // only the relay is unreachable: Safaricom's own answer still settles the payment
    await till.sweep();
    same('with only the relay unreachable, the status check alone still finds the payment, and the callback keeps waiting', [(await till.attempt(row.id)).status, (await till.attempt(row.id)).data.callbackSays, till.relay.waiting()], ['confirmed', undefined, 1]);
    till.net.relayDown = false;
    await till.sweep();
    const later = await till.attempt(row.id);
    same('when the relay is back, the waiting callback is collected, recorded as evidence and cleared', [later.status, later.data.callbackSays, later.data.mpesaReceipt, till.relay.waiting()], ['confirmed', 'paid', 'NLJ7RT61SV', 0]);
  },

  async 'A prompt whose answer was lost on the way back is matched by its callback'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000013');
    await waitBox(till, 'Not sure the prompt was sent');
    const checkout = till.fake.last();
    const [row] = await till.attempts();
    same('the till does not know the request number and says so', [row.status, row.checkout_id], ['unknown_push', null]);
    till.fake.force(checkout, 'paid');
    await till.callback(checkout, { amount: 150, phone: '254711000013' });
    await till.sweep();
    const rows = await till.attempts();
    const a = rows[0];
    same('the callback fills in the missing request number and the payment is confirmed', [rows.length, a.id === row.id, a.checkout_id, a.status, a.data.linkedBy], [1, true, checkout, 'confirmed', 'callback']);
    await till.js(() => closeModal());
    await till.tab('New Sale');
    await chooseMpesa(till);
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    same('the sale completes from that payment with no second prompt', [await till.fake.count('push'), (await till.attempt(row.id)).status], [1, 'matched']);
  },

  async 'A payment Safaricom reports for a prompt this till has no record of is kept for the Owner'(till) {
    await switchOn(till);
    await till.callback('ws_CO_999999', { amount: 250, phone: '254722000001', receipt: 'QWE123RTY4' });
    await till.sweep();
    let rows = await till.attempts();
    same('it is kept as an unmatched payment', rows.map(r => [r.status, r.sale_ref, r.data.amount, r.data.mpesaReceipt, r.checkout_id]), [['orphan', 'UNMATCHED', 250, 'QWE123RTY4', 'ws_CO_999999']]);
    await till.callback('ws_CO_999999', { amount: 250, phone: '254722000001', receipt: 'QWE123RTY4' });
    await till.sweep();
    same('the same callback again does not create a second record', (await till.attempts()).length, 1);
    await openSettingsTab(till);
    const recon = await till.js(() => document.getElementById('mpesaRecon').innerText);
    check('the Owner sees amount, code and why', /no sale or prompt from this till matches/.test(recon) && recon.includes('QWE123RTY4') && recon.includes('250'), recon);
    await till.js(() => { S.activeRole = 'Cashier'; });
    await till.js(id => nitramMpesaResolve(id), rows[0].id);
    check('a cashier cannot resolve it', (await till.toasts()).some(t => /Only the Owner/.test(t)) && (await till.attempt(rows[0].id)).status === 'orphan');
    await till.js(() => { S.activeRole = 'Owner'; });
    till.promptText = 'abc';
    await till.js(id => nitramMpesaResolve(id), rows[0].id);
    check('a note that says nothing is refused', (await till.toasts()).some(t => /few words/.test(t)) && (await till.attempt(rows[0].id)).status === 'orphan');
    till.promptText = 'Refunded to the customer, M-Pesa code REF999, checked on the statement';
    await till.js(id => nitramMpesaResolve(id), rows[0].id);
    const done = await till.attempt(rows[0].id);
    same('with a proper note it is closed, and the note stays with the record', [done.status, done.data.resolution.was, done.data.resolution.note.includes('REF999')], ['settled', 'orphan', true]);
    await till.js(id => nitramMpesaResolve(id), rows[0].id);
    check('closing it a second time changes nothing', (await till.attempt(rows[0].id)).status === 'settled' && (await till.toasts()).some(t => /changed in the meantime/.test(t)));
  },

  async 'A payment is matched to its own sale, once'(till) {
    const A = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(A.checkout, 'paid');
    await till.callback(A.checkout, { amount: 100 });
    await till.sweep();
    same('sale A has a confirmed payment', (await till.attempt(A.row.id)).status, 'confirmed');
    // a different sale with the same total cannot use it
    await till.js(() => { S.cart = []; S.cartReference = null; S.paymentDetails = null; render('sale'); });
    await cartOf(till, ['T1']);
    const refB = await till.js(() => S.cartReference);
    check('sale B has its own reference', refB !== A.ref);
    await chooseMpesa(till);
    check('sale B is asked to pay: the payment for sale A is not offered to it', await sendable(till), await modalText(till));
    await till.js(() => closeModal());
    const forged = await till.js(([id, checkout]) => { const run = { id: 1, mode: 'sale', amount: 100, phone: '254711000007', account: 'x', attemptId: id, checkoutId: checkout, state: 'paid', startedAt: Date.now() }; window._nitramMpesaRun = run; return nitramMpesaFinish(run).then(() => document.getElementById('modal').innerText); }, [A.row.id, A.checkout]);
    check('even if the screen is made to try, sale B refuses to use sale A\'s payment', (await sales(till)) === 0 && /cannot be used for this sale/.test(forged), forged);
    // back to sale A (a held sale resumed): the payment completes it exactly once
    await till.js(([ref]) => { closeModal(); window._nitramMpesaRun = null; S.cartReference = ref; render('sale'); }, [A.ref]);
    await chooseMpesa(till);
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 8000 });
    // The payment is marked "matched" just after the sale is saved, so give that write a moment (bounded: a real failure still fails).
    let a = await till.attempt(A.row.id);
    for (let i = 0; i < 40 && a.status !== 'matched'; i++) { await till.wait(250); a = await till.attempt(A.row.id); }
    same('sale A used it and it is matched', [a.status, a.sale_ref], ['matched', A.ref]);
    const twice = await till.js(([id, checkout]) => { const run = { id: 2, mode: 'sale', amount: 100, phone: '254711000007', account: 'x', attemptId: id, checkoutId: checkout, state: 'paid', startedAt: Date.now() }; window._nitramMpesaRun = run; S.cart.length || add('T1'); return nitramMpesaFinish(run).then(() => S.sales.length); }, [A.row.id, A.checkout]);
    same('a payment that was already used cannot complete another sale', twice, 1);
    const bad = await till.ledgerProc.call('pay_update', JSON.stringify({ id: A.row.id, from: ['matched'], to: 'failed', patch: {} })).then(() => 'changed', e => String(e.message));
    check('and the database itself refuses to change a matched payment', /cannot change state/.test(bad), bad);
    const bad2 = await till.ledgerProc.call('pay_update', JSON.stringify({ id: A.row.id, from: ['matched'], to: 'matched', patch: { amount: 1 } })).then(() => 'changed', e => String(e.message));
    const after = await till.attempt(A.row.id);
    check('the amount, sale and request number of a payment cannot be rewritten either', /cannot change/.test(bad2) && after.data.amount === 100, bad2);
  },

  async 'No prompt is sent when the payment record is unavailable, and an unrecorded prompt is never lost'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    till.ledgerDown = true;
    await chooseMpesa(till);
    check('record unavailable: the cashier is told and nothing is sent', /payment record could not be opened/.test(await modalText(till)) && (await till.fake.count('push')) === 0);
    till.ledgerDown = false;
    await till.js(() => closeModal());
    await chooseMpesa(till);
    till.ledgerFailures.push({ op: 'pay_create', times: 1 });
    await sendPrompt(till, '0711000007');
    await waitBox(till, 'could not be sent');
    check('the record could not be written: nothing is sent to the customer', (await boxText(till)).includes('nothing was sent to the customer') && (await till.fake.count('push')) === 0);
    await till.page.click('#mpesaBox button:has-text("Send again")');
    await waitBox(till, 'Prompt sent');
    await till.page.click('#mpesaBox button:has-text("Cancel")');
    await till.wait(300);
    await till.js(() => { S.cart = []; S.cartReference = null; render('sale'); });
    // Safaricom accepts a prompt but the record of it cannot be saved
    await cartOf(till, ['T1']);
    const ref = await till.js(() => S.cartReference);
    await chooseMpesa(till);
    till.ledgerFailures.push({ op: 'pay_update', times: 3 });
    await sendPrompt(till, '0711000007');
    await waitBox(till, 'Prompt sent but not recorded');
    check('the cashier gets the Safaricom reference and is told not to send another', /ws_CO_\d+/.test(await boxText(till)) && /Do not send another/.test(await boxText(till)), await boxText(till));
    check('the reference is also in the activity log', JSON.stringify(await till.js(() => S.activityLog)).includes(till.fake.last()));
    const [stuck] = await till.attempts({ sale_ref: ref });
    same('the ledger still has the prompt, written before it was sent', stuck.status, 'initiating');
    await till.restart();
    await till.js(() => { window.__nitramMpesaTiming.minute = 1; });
    await till.sweep();
    same('after a restart it is marked as sent with the outcome not known, and listed for the Owner', [(await till.attempt(stuck.id)).status], ['unknown_push']);
  },

  async 'Keys kept by an earlier version are moved into protected storage'(till) {
    await till.js(([k]) => { S.mpesa = { enabled: true, env: 'live', type: 'till', till: k.till, shortCode: k.shortCode, key: k.key, secret: k.secret, passkey: k.passkey, callback: 'https://callback.invalid/pay' }; save(); }, [KEYS]);
    await till.wait(300);
    check('(before) the old data holds the keys in plain text', (till.db.state || '').includes(KEYS.secret));
    await till.restart();
    await till.wait(300);
    same('the keys are now in the protected store', [till.secrets.get('mpesa.consumerKey'), till.secrets.get('mpesa.consumerSecret'), till.secrets.get('mpesa.passkey')], [KEYS.key, KEYS.secret, KEYS.passkey]);
    const kept = await till.js(() => JSON.stringify(S.mpesa));
    check('and gone from the app\'s data, together with the placeholder callback address', !kept.includes(KEYS.secret) && !kept.includes(KEYS.passkey) && !kept.includes('callback.invalid'), kept);
    check('and gone from the saved database text', !(till.db.state || '').includes(KEYS.secret) && !(till.db.state || '').includes(KEYS.passkey));
    check('the move is in the activity log without any key', (await activity(till)).includes('M-Pesa keys moved to protected storage') && !JSON.stringify(await till.js(() => S.activityLog)).includes(KEYS.secret));
    check('the prompt stays off until a callback relay is set up', await till.js(() => !nitramMpesaReady()));
  },

  async 'No key or password appears anywhere the web page or the saved data can show it'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    // a failing request too, so error messages are covered
    await till.js(() => { S.cart = []; S.cartReference = null; render('sale'); });
    till.secrets.set('mpesa.consumerSecret', 'WRONG-SECRET-xyz');
    await till.js(() => { window._nitramMpesaToken = null; });
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await waitBox(till, 'could not be sent');
    const secretValues = [KEYS.key, KEYS.secret, KEYS.passkey, PATH_TOKEN, POLL_TOKEN, 'WRONG-SECRET-xyz'];
    const where = {
      'everything the page handed to the network gate': JSON.stringify(till.sent),
      'the app data in the page': JSON.stringify(await till.js(() => S)),
      'the saved database text': till.db.state || '',
      'the backup file': JSON.stringify(await till.js(() => nitramBackupState())),
      'the page text and markup': await till.js(() => document.documentElement.outerHTML),
      'browser storage': JSON.stringify(await till.js(() => ({ l: Object.assign({}, localStorage), s: Object.assign({}, sessionStorage) }))),
      'the payment ledger': JSON.stringify(await till.attempts()) + JSON.stringify(await till.inbox()),
      'the toasts shown': JSON.stringify(await till.toasts()),
    };
    for (const [label, text] of Object.entries(where)) check('no key or password in ' + label, secretValues.every(v => !text.includes(v)), secretValues.filter(v => text.includes(v)));
    check('the network gate only ever saw markers where keys belong', till.sent.some(c => (c.headers || []).some(h => h[1] === 'Basic {{mpesa.basic}}')) && till.sent.some(c => (c.body || '').includes('{{mpesa.password:')) && till.sent.some(c => (c.body || '').includes('{{relay.callbackUrl}}')));
    same('and nothing was refused by the gate', till.refused, []);
  },

  async 'The recovery sweep runs by itself'(till) {
    // this test uses a till whose sweep timer is fast
    const { row, checkout } = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); });
    till.fake.force(checkout, 'paid');
    await till.callback(checkout, { amount: 100 });
    for (let i = 0; i < 40 && (await till.attempt(row.id)).status !== 'confirmed'; i++) await till.wait(150);
    same('without anyone pressing anything, the callback is collected and the payment confirmed', (await till.attempt(row.id)).status, 'confirmed');
  },

  async 'The Owner can export every payment record, with customers\' numbers hidden'(till) {
    const { row } = await waitingPrompt(till, ['T1']);
    await till.js(() => { window._nitramMpesaRun = null; closeModal(); S.activeRole = 'Owner'; });
    const [download] = await Promise.all([till.page.waitForEvent('download'), till.js(() => nitramMpesaExport())]);
    const file = path.join(os.tmpdir(), 'nitram-export-' + process.pid + '.csv');
    await download.saveAs(file);
    const text = fs.readFileSync(file, 'utf8'); fs.unlinkSync(file);
    check('the file lists the payment with its Safaricom request number and a hidden phone number', text.includes(row.checkout_id) && text.includes('0711***007') && !text.includes('254711000007') && !text.includes('0711000007'), text);
    check('and has the columns an accountant needs', /Time \(Nairobi\)","Sale reference","State","Amount KES"/.test(text) && /Used by receipt/.test(text) && /Owner note/.test(text));
    check('and says which mode each payment was made in, and what Safaricom answered', /"Mode","Result code","Result text","Callback said","Callback code","Callback received \(Nairobi\)","Unclear status answer"/.test(text) && /"Live"/.test(text), text);
    await till.js(() => { S.activeRole = 'Cashier'; });
    const blocked = await till.js(() => { let downloaded = false; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { downloaded = true; }; return nitramMpesaExport().then(() => { HTMLAnchorElement.prototype.click = click; return downloaded; }); });
    check('a cashier cannot export them', blocked === false);
  },

  // ================= found in the first real Sandbox test (2026-12-13): Sandbox must stay a test, and odd answers are not verdicts =================

  async 'Sandbox mode is test only: checkout never offers or sends M-Pesa prompts for real sales'(till) {
    await switchOn(till, { env: 'sandbox', requireVerified: true });
    same('in Sandbox, prompts are not ready for checkout, and the Owner\'s "only confirmed payments" rule does not block manual M-Pesa', await till.js(() => [nitramMpesaReady(), nitramMpesaBlocks(), nitramMpesaConfigured()]), [false, false, true]);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    const shown = await modalText(till);
    check('the cashier gets the usual manual M-Pesa screen, with no Send prompt button', !shown.includes('Send M-Pesa prompt') && shown.includes('Record manual M-Pesa'), shown);
    same('nothing was sent to Safaricom and nothing was written to the payment ledger', [await till.fake.count('push'), await till.fake.count('token'), (await till.attempts()).length], [0, 0, 0]);
    await till.js(() => closeModal());
    const direct = await till.js(async () => { const run = { id: Date.now(), mode: 'sale', amount: 150, phone: '254711000001', account: 'X', state: 'sending', startedAt: Date.now() }; await nitramMpesaLaunch(run); return [run.state, run.title]; });
    same('even a direct attempt to send a sale prompt in Sandbox is refused', direct, ['error', 'Not sent']);
    same('still nothing sent, nothing recorded, no sale', [await till.fake.count('push'), (await till.attempts()).length, await sales(till)], [0, 0, 0]);
    await till.js(() => { S.settingsTab = 'mpesa'; render('settings'); });
    check('the Owner is told plainly that Sandbox is test only', (await till.js(() => document.querySelector('#page').innerText)).includes('Sandbox mode: test only'));
    await till.js(() => { S.mpesa.env = 'live'; save(); });
    same('switching back to Live makes the same settings ready for checkout again', await till.js(() => nitramMpesaReady()), true);
  },

  async 'The KES 1 test prompt works in Sandbox even with the switch off, says so, and is recorded as Sandbox'(till) {
    await switchOn(till, { enabled: false, env: 'sandbox' });
    await till.js(() => { S.settingsTab = 'mpesa'; render('settings'); });
    await till.page.click('#page button:has-text("Send a KES 1 test prompt")');
    const dialog = await modalText(till);
    check('the dialog says Sandbox and tells the Owner to cancel a prompt that shows up on a real phone', dialog.includes('(Sandbox)') && dialog.includes('do not enter an M-Pesa PIN'), dialog);
    await till.page.fill('#mpesaPhone', '0711000009');
    await till.page.click('#mpesaStart button:has-text("Send KES 1 prompt")');
    await waitBox(till, 'Payment received');
    await till.page.click('#mpesaBox button:has-text("Close")');
    await till.wait(300);
    const [row] = await till.attempts();
    same('the record says it was a Sandbox test, and no sale was made', [row.data.env, row.data.mode, row.status, await sales(till)], ['sandbox', 'test', 'settled', 0]);
  },

  async 'A status answer that is not a result number is not a failure: it is written down and the prompt stays open'(till) {
    await switchOn(till);
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000014');
    await waitBox(till, 'No answer yet');
    const text = await boxText(till);
    check('the screen does not say the payment failed, and never shows a code of NaN', !/failed|NaN/i.test(text), text);
    const [row] = await till.attempts();
    same('the prompt is still open in the ledger, and Safaricom\'s unfamiliar code is kept exactly as it came', [row.status, row.data.oddQueryCode, row.data.oddQueryDesc], ['prompt_sent', 'SFC_IC0003', 'The receiver party information is invalid']);
    same('the unclear answer is in the payment story exactly once, however many times Safaricom was asked', [(await till.events(row.id)).filter(n => n === 'status_query_unclear').length, (await till.fake.count('query')) > 1], [1, true]);
    same('no sale and no stock taken', await till.js(() => [S.sales.length, prod('T1').stock]), [0, 100]);
    same('it does not need the Owner yet (nothing is wrong with the money)', await till.js(r => nitramMpesaAttention(r, Date.now()), row), '');
    // Safaricom settles it for real later: the sale then completes normally.
    till.fake.force(row.checkout_id, 'paid');
    await till.page.click('#mpesaBox button:has-text("Check again")');
    await till.page.waitForFunction(() => S.sales.length === 1, null, { timeout: 10000 });
    same('a real answer afterwards completes the sale, with one prompt only', [await sales(till), await till.fake.count('push'), (await till.attempt(row.id)).status], [1, 1, 'matched']);
  },
};

(async () => {
  const channel = process.env.NITRAM_BROWSER_CHANNEL;
  browser = await playwright.chromium.launch(channel ? { channel } : {});
  const wanted = process.argv.slice(3).join(' ');
  for (const [name, test] of Object.entries(tests)) {
    if (wanted && !name.includes(wanted)) continue;
    console.log('\n' + name);
    let till;
    try {
      till = await openTill(name === 'The recovery sweep runs by itself' ? { timing: { sweep: 250 } } : {});
      await test(till);
      check('no script errors', till.errors.length === 0, till.errors);
    } catch (error) {
      failures++;
      console.log('  FAIL stopped: ' + String(error.stack || error).split('\n').slice(0, 4).join(' | '));
    } finally {
      if (till) await till.close();
    }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (all SIMULATED: no Safaricom Sandbox, no Live money)`);
  process.exit(failures ? 1 : 0);
})();
