// Behaviour tests for the M-Pesa prompt (Safaricom Daraja STK push). They drive the patched app in a
// real browser against a pretend Safaricom that checks every request the way Safaricom would.
// The sale must only complete when the pretend Safaricom says the customer paid.
//
//   node .github/tests/mpesa.behaviour.cjs path/to/dist [part of a test name]
//
// Needs "playwright" or "playwright-core". Set NITRAM_BROWSER_CHANNEL=msedge to use installed Edge.
const fs = require('fs');
const http = require('http');
const path = require('path');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('playwright-core'); }

const dist = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT/dist');
const TOKEN = 'test-token';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const KEYS = { key: 'KEY123abc', secret: 'SECRET456def', passkey: 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919', shortCode: '174379', till: '5551234' };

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
        const id = ++counter, checkout = 'ws_CO_' + id;
        prompts.set(checkout, { scenario, queries: 0, expiredOnce: false, merchant: 'M' + id });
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
          default: return pending();
        }
      }
      json(res, 404, { errorMessage: 'not found' });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, calls, base: 'http://127.0.0.1:' + server.address().port, count: type => calls.filter(c => c.type === type).length })));
}

let browser;
async function openTill() {
  const { server, db } = await serve();
  const fake = await pretendSafaricom();
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  await context.addInitScript(([p, t]) => {
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'storage_info') return { port: p, token: t };
      if (command === 'mpesa_http') {
        if (!Array.isArray(args.headers) || args.headers.some(h => !Array.isArray(h) || h.length !== 2)) throw 'The headers must be a list of name and value pairs';
        return await window.__mpesaRelay(args.method, args.url, args.headers, args.body ?? null);
      }
      return 'ok';
    } } };
  }, [port, TOKEN]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [], seenUrls = [];
  await page.exposeFunction('__mpesaRelay', (method, url, headers, body) => new Promise((resolve, reject) => {
    // The real desktop command only allows Safaricom's own addresses. Here the pretend Safaricom answers on this computer.
    if (!url.startsWith('http://127.0.0.1')) { seenUrls.push({ method, url }); return resolve({ status: 400, body: '{"errorCode":"400.008.01","errorMessage":"Invalid Authentication passed"}' }); }
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: Object.fromEntries(headers) }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => (text += c)); res.on('end', () => resolve({ status: res.statusCode, body: text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  }));
  page.on('pageerror', e => errors.push(String(e.message || e)));
  const till = {
    page, db, errors, fake, seenUrls, accept: true,
    ready: async () => { await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 }); await page.waitForTimeout(400); },
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    tab: async title => { await page.click(`.nav button[title="${title}"]`); await page.waitForTimeout(250); },
    toasts: () => page.evaluate(() => window.__toasts.splice(0)),
    close: async () => { await context.close(); server.close(); fake.server.close(); },
  };
  page.on('dialog', d => (till.accept ? d.accept() : d.dismiss()));
  const spy = () => page.evaluate(() => { window.__toasts = []; const original = toast; toast = m => { window.__toasts.push(String(m)); original(m); }; });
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
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

// ---------- helpers that use the real screens ----------
// The M-Pesa prompt is switched on and pointed at the pretend Safaricom, with quick timing so tests are fast.
async function switchOn(till, over = {}) {
  await till.js(([base, keys, over]) => {
    window.__nitramMpesaBase = base;
    window.__nitramMpesaTiming = { first: 150, every: 150, max: 2500, tick: 50, done: 60 };
    S.mpesa = Object.assign({ enabled: true, env: 'live', type: 'till', till: keys.till, shortCode: keys.shortCode, key: keys.key, secret: keys.secret, passkey: keys.passkey, callback: '' }, over);
    save();
  }, [till.fake.base, KEYS, over]);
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
const sales = till => till.js(() => S.sales.length);
async function waitBox(till, text, timeout = 12000) { await till.page.waitForSelector(`#mpesaBox:has-text("${text}")`, { timeout }); }
const activity = till => till.js(() => (S.activityLog || []).map(a => a.action));

const tests = {
  async 'The Owner saves the shop details, and the keys stay out of backups'(till) {
    await till.tab('Settings');
    await till.page.click('.settings-tab:has-text("M-Pesa Prompt")');
    check('the tab shows the M-Pesa prompt settings', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompt (Safaricom Daraja)'));
    check('it starts off', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompts are OFF'));
    await till.page.click('#page label.switch:has(#mpesaSetEnabled)');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    check('missing details are refused', (await till.toasts()).some(t => /Till number/.test(t)) && (await till.js(() => !S.mpesa?.enabled)));
    await till.page.fill('#mpesaSetTill', '5551234');
    await till.page.fill('#mpesaSetKey', KEYS.key);
    await till.page.fill('#mpesaSetSecret', KEYS.secret);
    await till.page.fill('#mpesaSetPasskey', KEYS.passkey);
    await till.page.fill('#mpesaSetShort', '174379');
    await till.page.fill('#mpesaSetCallback', 'http://not-secure.example/x');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    check('an address that is not https is refused', (await till.toasts()).some(t => /https/.test(t)) && (await till.js(() => !S.mpesa?.enabled)));
    await till.page.fill('#mpesaSetCallback', '');
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    await till.wait();
    same('saved', await till.js(() => [S.mpesa.enabled, S.mpesa.till, S.mpesa.shortCode, S.mpesa.env, S.mpesa.type, nitramMpesaReady()]), [true, '5551234', '174379', 'live', 'till', true]);
    check('the page says it is on', (await till.js(() => document.querySelector('#page').innerText)).includes('M-Pesa prompts are ON (Live: real money)'));
    same('the keys are not shown again, only that they are saved', await till.js(() => [document.getElementById('mpesaSetKey').value, document.getElementById('mpesaSetSecret').value, document.getElementById('mpesaSetKey').placeholder.startsWith('Saved')]), ['', '', true]);
    await till.page.click('#page button:has-text("Save M-Pesa Settings")');
    check('saving again with the key boxes empty keeps the keys', await till.js(k => S.mpesa.key === k.key && S.mpesa.secret === k.secret && S.mpesa.passkey === k.passkey, KEYS));
    const backup = await till.js(() => nitramBackupState());
    same('a backup file has the Till but no keys', [backup.mpesa.till, backup.mpesa.key, backup.mpesa.secret, backup.mpesa.passkey], ['5551234', undefined, undefined, undefined]);
    check('a backup file does not contain the key text anywhere', !JSON.stringify(backup).includes(KEYS.secret) && !JSON.stringify(backup).includes(KEYS.passkey));
    const restored = await till.js(() => { const data = nitramBackupState(); nitramKeepMpesaKeys(data); return data.mpesa; });
    check('restoring a backup keeps the keys already on this computer', restored.key === KEYS.key && restored.secret === KEYS.secret && restored.passkey === KEYS.passkey);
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
    check('the wrong secret was kept so the Owner can fix it, nothing was charged', (await till.fake.count('push')) === 0);
  },

  async 'A customer who pays: the sale completes only after Safaricom says so'(till) {
    await switchOn(till);
    await cartOf(till, ['T1', 'T2']);
    await chooseMpesa(till);
    check('the prompt window opens', (await till.js(() => document.getElementById('modal').innerText)).includes('Send M-Pesa prompt'));
    check('the old pretend STK button is gone', !(await till.js(() => document.getElementById('modal').innerText)).includes('STK Push / Continue'));
    await till.page.fill('#mpesaPhone', '071200');
    await till.page.click('#mpesaStart button:has-text("Send M-Pesa prompt")');
    check('a bad number is refused before anything is sent', (await till.fake.count('push')) === 0 && (await till.toasts()).some(t => /Safaricom number/.test(t)));
    await till.js(() => { window.__seen = []; new MutationObserver(() => { const box = document.getElementById('mpesaBox'); if (box) window.__seen.push(box.innerText); }).observe(document.getElementById('modal'), { childList: true, subtree: true, characterData: true }); });
    await sendPrompt(till, '0711 000 001');
    await waitBox(till, 'Prompt sent');
    const push = till.fake.calls.find(c => c.type === 'push').body;
    same('Safaricom got the right request', [push.Amount, push.PhoneNumber, push.PartyA, push.PartyB, push.BusinessShortCode, push.TransactionType], [150, '254711000001', '254711000001', KEYS.till, KEYS.shortCode, 'CustomerBuyGoodsOnline']);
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
      check(words + ': Back returns to the number screen', (await till.js(() => document.getElementById('modal').innerText)).includes('Send M-Pesa prompt'));
      await till.js(() => closeModal());
      await till.js(() => { S.cart = []; S.cartReference = null; S.payment = 'Cash'; S.paymentDetails = null; render('sale'); });
    }
    const log = await activity(till);
    check('each failure is in the activity log', log.filter(a => a === 'M-Pesa prompt not paid').length === 4, log);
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
    check('the cancellation is in the activity log', (await activity(till)).includes('M-Pesa prompt cancelled by cashier'));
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
    await till.wait(200);
    same('no sale was made, and Settings is showing again', await till.js(() => [S.sales.length, document.querySelector('#page h1').innerText]), [0, 'Settings']);
  },

  async 'The app calls Safaricom\'s real addresses, in the right order'(till) {
    await till.js(() => { window.__nitramMpesaTiming = { first: 150, every: 150, max: 2500, tick: 50, done: 60 }; S.mpesa = { enabled: true, env: 'live', till: '5551234', key: 'k', secret: 's', passkey: 'p'.repeat(40) }; save(); });
    await cartOf(till, ['T1']);
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await waitBox(till, 'could not be sent');
    same('live uses the live address and starts with the access token', till.seenUrls.map(u => u.method + ' ' + u.url), ['GET https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials']);
    await till.js(() => { closeModal(); window._nitramMpesaRun = null; S.mpesa.env = 'sandbox'; save(); });
    till.seenUrls.length = 0;
    await chooseMpesa(till);
    await sendPrompt(till, '0711000001');
    await waitBox(till, 'could not be sent');
    same('sandbox uses the sandbox address', till.seenUrls.map(u => u.url), ['https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials']);
    check('the Consumer secret is not in the message shown to the cashier', !(await boxText(till)).includes('s:'));
  },

  async 'The small helpers do what Safaricom expects'(till) {
    same('timestamp is Nairobi time', await till.js(() => nitramMpesaStamp(new Date('2026-12-07T19:30:05Z'))), '20261207223005');
    same('timestamp rolls over midnight in Nairobi', await till.js(() => nitramMpesaStamp(new Date('2026-12-31T21:00:00Z'))), '20270101000000');
    same('phone numbers', await till.js(() => ['0712345678', '+254712345678', '254712345678', '712345678', '0112345678', '0812345678', '071234567', '07123456789', 'abc', ''].map(nitramMpesaPhone)), ['254712345678', '254712345678', '254712345678', '254712345678', '254112345678', '', '', '', '', '']);
    same('masked number', await till.js(() => nitramMpesaMask('254712345678')), '0712***678');
    const password = await till.js(() => { const c = { shortCode: '174379', passkey: 'KEY' }; const s = nitramMpesaSecurity(c); return [s.BusinessShortCode, s.Password === btoa('174379KEY' + s.Timestamp)]; });
    same('password is the shortcode, passkey and time joined and encoded', password, ['174379', true]);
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
      till = await openTill();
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
  console.log(`\n${passes} checks passed, ${failures} failed.`);
  process.exit(failures ? 1 : 0);
})();
