// Behaviour tests for receiving a stock dispatch on the Cashier computer. They drive the patched app in a real browser and
// import real files through the Receive dispatch button: a dispatch with a product this computer does not know must change
// nothing and say exactly what is wrong (every line, not just the first); harmless barcode differences are matched only when
// exactly one product fits; a normal dispatch is received exactly as before.
//
//   node .github/tests/dispatch-receiving.behaviour.cjs path/to/dist
//
// Needs "playwright" or "playwright-core". Set NITRAM_BROWSER_CHANNEL=msedge to use installed Edge.
const fs = require('fs');
const http = require('http');
const path = require('path');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('playwright-core'); }

const dist = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT/dist');
const BRAND = /BETTA-STOCK-DISPATCH/.test(fs.readFileSync(path.join(dist, 'app.js'), 'utf8')) ? 'betta' : 'nitram'; // Betta renames its dispatch files on purpose, so each brand reads only its own.
const TOKEN = 'test-token';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const NOW = new Date('2026-12-09T14:30:00+03:00').getTime();
const at = iso => new Date(iso).getTime();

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

let browser;
async function openTill() {
  const { server, db } = await serve();
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', viewport: { width: 1366, height: 900 } });
  await context.addInitScript(([p, t, now]) => {
    window.__TAURI__ = { core: { invoke: async c => (c === 'storage_info' ? { port: p, token: t } : 'ok') } };
    // The clock stands still at the chosen moment, so the expected figures never depend on when the test runs.
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(now); else super(...a); }
      static now() { return now; }
    }
    window.Date = FixedDate;
  }, [port, TOKEN, NOW]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('dialog', d => d.accept());
  const till = {
    page, errors,
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    tab: async title => { await page.click(`.nav button[title="${title}"]`); await page.waitForTimeout(250); },
    close: async () => { await context.close(); server.close(); },
  };
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 });
  await page.waitForTimeout(400);
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
const close = (label, actual, expected, tolerance = 0.02) => check(label, Math.abs(actual - expected) <= tolerance, { actual, expected });

const PRODUCTS = [
  { id: '6161101234567', barcode: '6161101234567', name: 'Test Rice 1kg', cat: 'Grocery', buy: 100, price: 150, stock: 10, reorder: 0 },
  { id: '5000112345678', barcode: '5000112345678', name: 'Test Sugar 2kg', cat: 'Grocery', buy: 200, price: 260, stock: 5, reorder: 0 },
  { id: '0123456789012', barcode: '0123456789012', name: 'Test Tea 500g', cat: 'Grocery', buy: 90, price: 130, stock: 7, reorder: 0 },
  { id: 'SKU-77', barcode: '8990000000017', name: 'Test Oil 1L', cat: 'Grocery', buy: 250, price: 330, stock: 3, reorder: 0 },
  { id: 'X1', barcode: '7770000000001', name: 'Twin One', cat: 'Grocery', buy: 10, price: 20, stock: 1, reorder: 0 },
  { id: 'X2', barcode: '7770000000001', name: 'Twin Two', cat: 'Grocery', buy: 10, price: 20, stock: 1, reorder: 0 },
];
let counter = 0;
const dispatchOf = items => ({ schema: BRAND.toUpperCase() + '-STOCK-DISPATCH', version: 1, dispatchId: 'DSP-TEST-' + (++counter), sender: 'Owner', receiver: 'Cashier', createdAt: '2026-12-16T10:00:00.000Z', status: 'sent', items });
const line = (productId, name, quantity, barcode = productId) => ({ productId, name, barcode, quantity });
async function setup(till) {
  await till.js(p => { S.products.unshift(...p); S.activeRole = 'Cashier'; S.stockDispatches = []; save(); render('dispatch'); }, PRODUCTS);
  await till.page.waitForSelector('#page input[type=file]', { state: 'attached' });
}
async function importFile(till, name, text) {
  await till.page.locator('#page input[type=file]').first().setInputFiles({ name, mimeType: name.endsWith('.csv') ? 'text/csv' : 'application/json', buffer: Buffer.from(text) });
  await till.wait(400);
}
const importJson = (till, data) => importFile(till, data.dispatchId + '.' + BRAND + '-dispatch.json', JSON.stringify(data));
const stock = (till, ...ids) => till.js(ids => ids.map(id => Number(S.products.find(p => p.id === id).stock)), ids);
const dialog = till => till.js(() => { const m = document.getElementById('modal'); return { open: getComputedStyle(m).display !== 'none', title: m.querySelector('h2')?.innerText || '', rows: [...m.querySelectorAll('[data-dispatch-problems] tbody tr')].map(tr => [...tr.children].map(td => td.innerText)), lines: [...m.querySelectorAll('[data-received-product]')].map(i => i.dataset.receivedProduct), text: m.innerText }; });

const tests = {
  async 'A normal dispatch is received exactly as before'(till) {
    await setup(till);
    await importJson(till, dispatchOf([line('6161101234567', 'Test Rice 1kg', 4), line('5000112345678', 'Test Sugar 2kg', 3)]));
    const d = await dialog(till);
    same('the Verify stock received dialog opens with both lines', [d.title, d.lines], ['Verify stock received', ['6161101234567', '5000112345678']]);
    same('nothing is added until the cashier confirms', await stock(till, '6161101234567', '5000112345678'), [10, 5]);
    await till.js(() => confirmStockDispatchReceipt());
    same('after confirming, stock goes up by what was sent', await stock(till, '6161101234567', '5000112345678'), [14, 8]);
    same('the dispatch is recorded as received', await till.js(() => [S.stockDispatches.length, S.stockDispatches[0].status, S.stockDispatches[0].acknowledgement.items.map(x => x.received)]), [1, 'received', [4, 3]]);
  },

  async 'A product this computer does not know: nothing changes, the problem is explained, and the same file works once the product is added'(till) {
    await setup(till);
    const data = dispatchOf([line('6161101234567', 'Test Rice 1kg', 4), line('8996001320655', 'Test Biscuits', 6), line('5000112345678', 'Test Sugar 2kg', 3)]);
    await importJson(till, data);
    const d = await dialog(till);
    same('a clear dialog opens instead of a short error message', [d.open, d.title], [true, 'This dispatch cannot be received yet']);
    same('it names the product, its barcode, how many were sent and what is wrong', d.rows, [['Test Biscuits', '8996001320655', '6', 'This product is not on this computer']]);
    check('it says nothing was changed and what to do', /Nothing was changed/.test(d.text) && /add it with exactly this barcode/.test(d.text), d.text);
    check('it does not offer to receive anything', d.lines.length === 0 && !/Confirm receipt/.test(d.text));
    same('no stock moved on any product', await stock(till, '6161101234567', '5000112345678'), [10, 5]);
    same('the dispatch was not used up: no record, nothing pending', await till.js(() => [S.stockDispatches.length, window.pendingStockDispatch || null]), [0, null]);
    await till.js(() => closeModal());
    await till.js(() => { S.products.unshift({ id: '8996001320655', barcode: '8996001320655', name: 'Test Biscuits', cat: 'Grocery', buy: 20, price: 30, stock: 0, reorder: 0 }); save(); render('dispatch'); });
    await till.page.waitForSelector('#page input[type=file]', { state: 'attached' });
    await importFile(till, 'second-try.' + BRAND + '-dispatch.json', JSON.stringify(data));
    same('after adding the product the very same file opens normally with all three lines', (await dialog(till)).lines, ['6161101234567', '8996001320655', '5000112345678']);
    await till.js(() => confirmStockDispatchReceipt());
    same('and all three arrive', await stock(till, '6161101234567', '8996001320655', '5000112345678'), [14, 6, 8]);
  },

  async 'Every problem line is listed at once, with its own reason'(till) {
    await setup(till);
    await importJson(till, dispatchOf([line('111111111111', 'Unknown Thing', 2), line('6161101234567', 'Test Rice 1kg', 2.5), line('5000112345678', 'Test Sugar 2kg', ''), line('0123456789012', 'Test Tea 500g', -3), line('SKU-77', 'Test Oil 1L', 1)]));
    const d = await dialog(till);
    same('four problems are listed together and the good line is not', d.rows, [
      ['Unknown Thing', '111111111111', '2', 'This product is not on this computer'],
      ['Test Rice 1kg', '6161101234567', '2.5', 'The quantity must be a whole number above zero'],
      ['Test Sugar 2kg', '5000112345678', '(blank)', 'The quantity must be a whole number above zero'],
      ['Test Tea 500g', '0123456789012', '-3', 'The quantity must be a whole number above zero'],
    ]);
    same('nothing at all was received, not even the good line', await stock(till, '6161101234567', '5000112345678', '0123456789012', 'SKU-77'), [10, 5, 7, 3]);
  },

  async 'A CSV file gets the same treatment'(till) {
    await setup(till);
    const head = 'dispatch_id,sender,receiver,created_at,status,product_id,name,barcode,quantity\n';
    await importFile(till, 'csv-one.' + BRAND + '-dispatch.csv', '\ufeff' + head + 'DSP-CSV-1,Owner,Cashier,2026-12-16T10:00:00Z,sent,6161101234567,Test Rice 1kg,6161101234567,2\nDSP-CSV-1,Owner,Cashier,2026-12-16T10:00:00Z,sent,8996001320655,Test Biscuits,8996001320655,6\nDSP-CSV-1,Owner,Cashier,2026-12-16T10:00:00Z,sent,5000112345678,Test Sugar 2kg,5000112345678,1.5\n');
    const d = await dialog(till);
    same('both bad lines are explained', d.rows.map(r => [r[0], r[3]]), [['Test Biscuits', 'This product is not on this computer'], ['Test Sugar 2kg', 'The quantity must be a whole number above zero']]);
    same('and nothing was received', await stock(till, '6161101234567', '5000112345678'), [10, 5]);
    await importFile(till, 'csv-two.' + BRAND + '-dispatch.csv', '\ufeff' + head + 'DSP-CSV-2,Owner,Cashier,2026-12-16T10:00:00Z,sent,6161101234567,Test Rice 1kg,6161101234567,2\nDSP-CSV-2,Owner,Cashier,2026-12-16T10:00:00Z,sent,5000112345678,Test Sugar 2kg,5000112345678,1\n');
    same('a good CSV opens the normal dialog', (await dialog(till)).lines, ['6161101234567', '5000112345678']);
  },

  async 'Harmless barcode differences are matched, but only when exactly one product fits'(till) {
    await setup(till);
    await importJson(till, dispatchOf([line(' 6161101234567 ', 'Test Rice 1kg', 1), line('123456789012', 'Test Tea 500g', 2), line('8990000000017', 'Test Oil 1L', 3)]));
    const d = await dialog(till);
    same('a barcode with stray spaces, one that lost its leading zero, and one that is only in the barcode field all find their product', d.lines, ['6161101234567', '0123456789012', 'SKU-77']);
    await till.js(() => confirmStockDispatchReceipt());
    same('the stock lands on exactly those products', await stock(till, '6161101234567', '0123456789012', 'SKU-77', '5000112345678'), [11, 9, 6, 5]);
    same('where the sender used a different ID, the acknowledgement says so', await till.js(() => S.stockDispatches[0].acknowledgement.items.map(x => x.sentProductId || null)), [' 6161101234567 ', '123456789012', '8990000000017']);
    await till.js(() => { S.stockDispatches = []; render('dispatch'); });
    await till.page.waitForSelector('#page input[type=file]', { state: 'attached' });
    await importJson(till, dispatchOf([line('7770000000001', 'Twin', 1)]));
    const t = await dialog(till);
    same('a barcode that two products share is NOT guessed: it is reported as not found', t.rows, [['Twin', '7770000000001', '1', 'This product is not on this computer']]);
    same('and neither twin received anything', await stock(till, 'X1', 'X2'), [1, 1]);
  },

  async 'Closing the explanation leaves the till working'(till) {
    await setup(till);
    await importJson(till, dispatchOf([line('222222222222', 'Nobody', 1)]));
    await till.page.click('#modal button.btn');
    await till.wait(200);
    same('the dialog is gone', (await dialog(till)).open, false);
    same('the cashier can go straight on selling', await till.js(() => { render('sale'); return !!document.querySelector('.complete'); }), true);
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
    } catch (e) {
      failures++;
      console.log('  FAIL stopped: ' + String(e && e.message || e).split('\n').slice(0, 3).join(' | '));
    } finally {
      if (till) await till.close().catch(() => {});
    }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (dispatch receiving; made-up data)`);
  process.exit(failures ? 1 : 0);
})();
