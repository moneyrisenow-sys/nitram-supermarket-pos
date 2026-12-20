// Behaviour tests for "a dispatch carries the details of new products". Two separate computers are simulated in a real browser:
// the Owner computer makes a dispatch file (JSON from the Dispatch tab, CSV and Excel from the Stock page) and a Cashier computer
// that has never seen the new products receives that exact file. The cashier must end up with the products created with exactly
// the details the Owner has, with the right stock, and must refuse (changing nothing) when the details cannot be trusted.
//
//   node .github/tests/dispatch-products.behaviour.cjs path/to/dist [part of a test name]
//
// Needs "playwright" or "playwright-core". Set NITRAM_BROWSER_CHANNEL=msedge to use installed Edge.
// The Excel test uses the real SheetJS library when the build has it (the CI build does). Where the library is only a stub,
// a tiny stand-in that keeps the sheets as plain rows is used, and the output says so.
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
async function openTill(role) {
  const { server, db } = await serve();
  const port = server.address().port;
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  await context.addInitScript(([p, t, now]) => {
    window.__TAURI__ = { core: { invoke: async c => (c === 'storage_info' ? { port: p, token: t } : 'ok') } };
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
    page, errors, role,
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    close: async () => { await context.close(); server.close(); },
  };
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 });
  await page.waitForTimeout(400);
  await till.js(r => { S.activeRole = r; S.stockDispatches = []; save(); }, role);
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

// ---------- the Owner's products ----------
const SHARED = { id: '6161101234567', barcode: '6161101234567', name: 'Test Rice 1kg', cat: 'Grocery', buy: 100, price: 150, stock: 40, reorder: 0 };
// Typed in by hand in the product form: only the basic fields.
const NEW_HAND = { id: '6009876543210', name: 'Cola 500ml', cat: 'Beverages', buy: 42.5, price: 60, stock: 0, reorder: 6 };
// From the product catalogue: has a separate barcode, unit and tax class.
const NEW_CAT = { id: 'SKU-NEW-9', barcode: '8996001320655', name: 'Biscuits, "Choco" 200g', cat: 'Snacks', buy: 18, price: 30, stock: 0, reorder: 12, unit: 'pkt', vatType: 'VATABLE', status: 'active' };
const CASHIER_SHARED = { ...SHARED, price: 155, stock: 10 }; // the cashier already has it, with a price of its own

// The clock is frozen in these tests, so two receipts would get the same time and the same key. Make one look `minutesAgo` old.
async function receive(till, product, quantity, minutesAgo = 0) {
  await till.js(() => openStockAdjustment());
  await till.page.selectOption('#adjProduct', product);
  await till.page.selectOption('#adjType', 'add');
  await till.page.fill('#adjQty', String(quantity));
  await till.page.selectOption('#adjReason', 'Delivery received');
  await till.page.click('#modal button:has-text("Save Adjustment")');
  await till.wait(80);
  if (minutesAgo) await till.js(([id, m]) => { const r = S.stockAdjustments.find(x => x.productId === id && !x.aged); r.id = Date.now() - m * 60000; r.aged = true; r.date = new Date(r.id).toLocaleString(); save(); }, [product, minutesAgo]);
}
// The Owner computer with the three products, the two new ones just delivered.
async function ownerWithDelivery() {
  const owner = await openTill('Owner');
  await owner.js(p => { S.products.unshift(...p); save(); }, [SHARED, NEW_HAND, NEW_CAT]);
  await receive(owner, NEW_HAND.id, 12);
  await receive(owner, NEW_CAT.id, 24, 5);
  await owner.js(() => render('dispatch'));
  await owner.page.waitForSelector('[data-dispatch-select]');
  return owner;
}
async function sendFromDispatchTab(owner, productNames) {
  for (const name of productNames) await owner.page.locator('#page tr', { hasText: name }).locator('[data-dispatch-select]').check();
  const [download] = await Promise.all([owner.page.waitForEvent('download'), owner.page.click('#page button:has-text("Dispatch selected offline")')]);
  return fs.readFileSync(await download.path(), 'utf8');
}
async function sendFromStockPage(owner, format, quantities) {
  await owner.js(() => openStockDispatch());
  await owner.page.fill('#dispatchReceiver', 'Cashier');
  await owner.page.selectOption('#dispatchFormat', format);
  for (const [id, qty] of Object.entries(quantities)) await owner.page.fill(`[data-dispatch-product="${id}"]`, String(qty));
  const [download] = await Promise.all([owner.page.waitForEvent('download'), owner.js(() => createStockDispatch())]);
  return { name: download.suggestedFilename(), buffer: fs.readFileSync(await download.path()) };
}

// ---------- the Cashier computer ----------
async function cashier(products = [CASHIER_SHARED]) {
  const till = await openTill('Cashier');
  await till.js(() => { window.__baseCount = S.products.length; });
  await till.js(p => { S.products.unshift(...p.map(x => ({ ...x }))); save(); render('dispatch'); }, products);
  await till.page.waitForSelector('#page input[type=file]', { state: 'attached' });
  return till;
}
async function importFile(till, name, buffer) {
  await till.page.locator('#page input[type=file]').first().setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer) });
  await till.wait(450);
}
const importJson = (till, data) => importFile(till, (data.dispatchId || 'x') + '.' + BRAND + '-dispatch.json', JSON.stringify(data));
const dialog = till => till.js(() => {
  const m = document.getElementById('modal');
  return {
    open: getComputedStyle(m).display !== 'none', title: m.querySelector('h2')?.innerText || '', text: m.innerText,
    rows: [...m.querySelectorAll('[data-dispatch-problems] tbody tr')].map(tr => [...tr.children].map(td => td.innerText)),
    lines: [...m.querySelectorAll('[data-received-product]')].map(i => i.dataset.receivedProduct),
    badges: m.querySelectorAll('[data-new-product-badge]').length,
    missingNote: !!m.querySelector('[data-product-change-missing]'),
  };
});
const confirm = async till => { const [reply] = await Promise.all([till.page.waitForEvent('download'), till.js(() => confirmStockDispatchReceipt())]); return JSON.parse(fs.readFileSync(await reply.path(), 'utf8')); };
const product = (till, id) => till.js(id => { const p = S.products.find(x => x.id === id); return p ? { ...p } : null; }, id);
// The app ships with a catalogue of thousands of products, so counts are always compared with the count at the start.
const count = till => till.js(() => S.products.length - (window.__baseCount ?? 0));
let n = 0;
const handMade = (items, extra = {}) => ({ schema: BRAND.toUpperCase() + '-STOCK-DISPATCH', version: 1, dispatchId: 'DSP-HAND-' + (++n), sender: 'Owner', receiver: 'Cashier', createdAt: '2026-12-16T10:00:00.000Z', status: 'sent', items, ...extra });
const withProduct = (id, name, quantity, details, barcode = id) => ({ productId: id, name, barcode, quantity, product: details === undefined ? undefined : { id, barcode, name, cat: 'Snacks', buy: 10, price: 15, reorder: 2, unit: 'pcs', vatType: 'VATABLE', ...details } });
const FRESH = { id: '7000000000011', barcode: '7000000000011' };

const tests = {
  async 'The Owner makes the file, a cashier who has never seen the products receives it, and sells them'() {
    const owner = await ownerWithDelivery();
    let till;
    try {
      const text = await sendFromDispatchTab(owner, ['Cola 500ml', 'Biscuits, "Choco" 200g']);
      const file = JSON.parse(text);
      same('the file has a line for each ticked product', file.items.map(x => x.productId), ['6009876543210', 'SKU-NEW-9']);
      same('the hand-typed product carries everything it has, with sensible defaults for the rest', file.items[0].product, { id: '6009876543210', barcode: '6009876543210', name: 'Cola 500ml', cat: 'Beverages', buy: 42.5, price: 60, reorder: 6, unit: 'pcs', vatType: '' });
      same('the catalogue product carries its own barcode, unit and tax class', file.items[1].product, { id: 'SKU-NEW-9', barcode: '8996001320655', name: 'Biscuits, "Choco" 200g', cat: 'Snacks', buy: 18, price: 30, reorder: 12, unit: 'pkt', vatType: 'VATABLE' });

      till = await cashier();
      same('the cashier computer starts without the two products', [await product(till, '6009876543210'), await product(till, 'SKU-NEW-9')], [null, null]);
      await importFile(till, file.dispatchId + '.' + BRAND + '-dispatch.json', text);
      const d = await dialog(till);
      same('the Verify stock received dialog opens', [d.title, d.lines], ['Verify stock received', ['6009876543210', 'SKU-NEW-9']]);
      same('both lines are marked as new products', d.badges, 2);
      check('the dialog shows the new product barcode, category and selling price', /Barcode 8996001320655/.test(d.text) && /Snacks/.test(d.text) && /Beverages/.test(d.text) && /60/.test(d.text), d.text);
      same('nothing is created until the cashier confirms', await count(till), 1);

      const ack = await confirm(till);
      same('Cola was created exactly as the Owner has it, with the received stock', await product(till, '6009876543210'), { id: '6009876543210', barcode: '6009876543210', name: 'Cola 500ml', cat: 'Beverages', buy: 42.5, price: 60, stock: 12, reorder: 6, unit: 'pcs', vatType: '', status: 'active' });
      same('the biscuits were created with their own barcode, unit and tax class', await product(till, 'SKU-NEW-9'), { id: 'SKU-NEW-9', barcode: '8996001320655', name: 'Biscuits, "Choco" 200g', cat: 'Snacks', buy: 18, price: 30, stock: 24, reorder: 12, unit: 'pkt', vatType: 'VATABLE', status: 'active' });
      same('no duplicate products appeared', await count(till), 3);
      same('the acknowledgement lists the new products and marks their lines', [ack.newProducts, ack.items.map(x => !!x.newProduct)], [[{ productId: '6009876543210', name: 'Cola 500ml' }, { productId: 'SKU-NEW-9', name: 'Biscuits, "Choco" 200g' }], [true, true]]);
      same('the dispatch is simply "received"', await till.js(() => S.stockDispatches[0].status), 'received');
      check('the activity log says which products were added', await till.js(() => S.activityLog.filter(x => x.action === 'Product added from dispatch').length === 2));

      await till.js(() => render('sale'));
      same('the new product sells straight away, by id and by its own barcode', await till.js(() => { add('6009876543210'); add('SKU-NEW-9'); return S.cart.map(x => [x.id, x.qty]); }), [['6009876543210', 1], ['SKU-NEW-9', 1]]);
      same('and the shop counts it as a stocked product with its barcode', await till.js(() => S.products.find(p => p.barcode === '8996001320655').name), 'Biscuits, "Choco" 200g');

      await owner.js(() => render('dispatch'));
      await owner.page.setInputFiles('#dispatchAckFile', { name: 'reply.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(ack)) });
      await owner.wait(500);
      same('the Owner imports the reply as normal', await owner.js(() => S.stockDispatches[0].status), 'received');
      check('no script errors on either computer', owner.errors.length === 0 && till.errors.length === 0, [owner.errors, till.errors]);
    } finally { await owner.close(); if (till) await till.close(); }
  },

  async 'A product the cashier already has is never duplicated or overwritten by the details in the file'() {
    const till = await cashier();
    try {
      await importJson(till, handMade([withProduct(SHARED.id, 'Test Rice 1kg', 5, { cat: 'Wrong', buy: 1, price: 999, name: 'Test Rice 1kg' })]));
      same('it opens as an ordinary line, not a new product', await dialog(till).then(d => [d.title, d.lines, d.badges]), ['Verify stock received', [SHARED.id], 0]);
      await confirm(till);
      same('stock went up, the cashier\'s own price and category were not touched, and there is still one rice', [await product(till, SHARED.id).then(p => [p.stock, p.price, p.cat, p.buy]), await count(till)], [[15, 155, 'Grocery', 100], 1]);
    } finally { await till.close(); }
  },

  async 'Received less than sent, or none at all: the product is still added'() {
    const till = await cashier();
    try {
      await importJson(till, handMade([withProduct('7000000000011', 'Juice A', 10, {}), withProduct('7000000000028', 'Juice B', 6, {})]));
      await till.js(() => { const [a, b] = [...document.querySelectorAll('[data-received-product]')]; a.value = 7; b.value = 0; });
      const ack = await confirm(till);
      same('Juice A has the 7 received and Juice B exists with none', [await product(till, '7000000000011').then(p => p.stock), await product(till, '7000000000028').then(p => p.stock)], [7, 0]);
      same('the shortage is recorded for the Owner', [ack.discrepancies.map(x => [x.productId, x.sent, x.received, x.shortage]), await till.js(() => S.stockDispatches[0].status)], [[['7000000000011', 10, 7, 3], ['7000000000028', 6, 0, 6]], 'received-with-discrepancy']);
    } finally { await till.close(); }
  },

  async 'Details that cannot be trusted stop the whole dispatch, with the reason for each line, and change nothing'() {
    const till = await cashier();
    try {
      const good = withProduct('7000000000011', 'Good New Juice', 3, {});
      const file = handMade([
        good,
        withProduct('7000000000028', '', 3, { name: '' }),
        withProduct('7000000000035', 'Minus Price', 3, { price: -5 }),
        withProduct('7000000000042', 'Words For Buy', 3, { buy: 'cheap' }),
        withProduct('7000000000059', 'Half Reorder', 3, { reorder: 2.5 }),
        withProduct('7000000000066', 'Wrong Id', 3, { id: 'SOMETHING-ELSE' }),
        withProduct('7000000000073', 'Free Product', 3, { price: '' }),
        withProduct('7000000000080', 'Zero Qty', 0, {}),
        withProduct('NEW-A', 'Takes Rice Barcode', 2, { barcode: SHARED.barcode }),
        { ...withProduct('7000000000097', 'Dup One', 1, {}) }, { ...withProduct('7000000000097', 'Dup Two', 1, {}) },
      ]);
      await importJson(till, file);
      const d = await dialog(till);
      same('the dialog is the "cannot be received" one', d.title, 'This dispatch cannot be received yet');
      same('every bad line is listed with its own reason, and the good one is not', d.rows.map(r => [r[0], r[3]]), [
        ['(no name)', 'The product details in the file are incomplete'],
        ['Minus Price', 'The product details in the file are incomplete'],
        ['Words For Buy', 'The product details in the file are incomplete'],
        ['Half Reorder', 'The product details in the file are incomplete'],
        ['Wrong Id', 'The product details in the file are incomplete'],
        ['Free Product', 'The product details in the file are incomplete'],
        ['Zero Qty', 'The quantity must be a whole number above zero'],
        ['Takes Rice Barcode', 'A different product on this computer already uses this barcode'],
        ['Dup Two', 'This new product appears more than once in the file'],
      ]);
      same('not even the good new product was created, and no stock moved', [await product(till, '7000000000011'), await product(till, SHARED.id).then(p => p.stock), await count(till)], [null, 10, 1]);
    } finally { await till.close(); }
  },

  async 'A barcode that two products share is not guessed, and an old file without details still gets the clear message'() {
    const till = await cashier([CASHIER_SHARED, { id: 'X1', barcode: '7770000000001', name: 'Twin One', cat: 'Grocery', buy: 1, price: 2, stock: 1, reorder: 0 }, { id: 'X2', barcode: '7770000000001', name: 'Twin Two', cat: 'Grocery', buy: 1, price: 2, stock: 1, reorder: 0 }]);
    try {
      await importJson(till, handMade([withProduct('TWIN-NEW', 'Twin Clone', 1, { barcode: '7770000000001' }), withProduct('8888888888888', 'Old Style Line', 2, undefined)]));
      same('the twin is refused and the old-style line is "not on this computer"', (await dialog(till)).rows.map(r => [r[0], r[3]]), [['Twin Clone', 'A different product on this computer already uses this barcode'], ['Old Style Line', 'This product is not on this computer']]);
      same('nothing changed', await count(till), 3);
    } finally { await till.close(); }
  },

  async 'Closing the dialog creates nothing, and the same file can be imported again later'() {
    const till = await cashier();
    try {
      const file = handMade([withProduct('7000000000011', 'Juice A', 4, {})]);
      await importJson(till, file);
      await till.js(() => closeModal());
      same('after closing: no product, no record', [await product(till, '7000000000011'), await till.js(() => S.stockDispatches.length)], [null, 0]);
      await importJson(till, file);
      await confirm(till);
      same('importing again then confirming adds it once', [await product(till, '7000000000011').then(p => p.stock), await count(till)], [4, 2]);
      await importJson(till, file);
      same('and the same file cannot be received twice', [await till.js(() => document.getElementById('modal').style.display), await count(till), await product(till, '7000000000011').then(p => p.stock)], ['none', 2, 4]);
    } finally { await till.close(); }
  },

  async 'A product change for a product that this very dispatch adds is not reported as missing'() {
    const till = await cashier();
    try {
      await importJson(till, handMade([withProduct('7000000000011', 'Juice A', 4, { price: 20 })], { changes: [{ productId: '7000000000011', name: 'Juice A', price: 20, buy: 10 }, { productId: '1234500000000', name: 'Not Here', price: 5 }] }));
      const d = await dialog(till);
      same('the unknown product is still reported, the new one is not', [d.missingNote, /1 product\(s\) are not on this computer/.test(d.text), /Juice A/.test(d.text.split('not on this computer')[1] || '')], [true, true, false]);
      await till.js(() => closeModal());
      await importJson(till, handMade([withProduct('7000000000011', 'Juice A', 4, { price: 20 })], { changes: [{ productId: '7000000000011', name: 'Juice A', price: 20, buy: 10 }] }));
      same('with only the new product\'s change there is no red note at all', (await dialog(till)).missingNote, false);
      await confirm(till);
      same('and the dispatch is plainly "received"', await till.js(() => S.stockDispatches[0].status), 'received');
    } finally { await till.close(); }
  },

  async 'CSV: the details travel in extra columns, awkward characters survive, and older files still work'() {
    const owner = await openTill('Owner');
    let till;
    try {
      await owner.js(p => { S.products.unshift(...p.map(x => ({ ...x }))); save(); }, [{ ...SHARED, stock: 40 }, { ...NEW_HAND, stock: 20 }, { ...NEW_CAT, stock: 30 }]);
      const { name, buffer } = await sendFromStockPage(owner, 'csv', { [NEW_HAND.id]: 8, [NEW_CAT.id]: 9 });
      const text = buffer.toString('utf8');
      same('the CSV keeps the old columns first and adds the new ones after them', text.split('\n')[0].replace('\ufeff', '').replace(/\r$/, '').split(',').map(x => x.replace(/^"|"$/g, '')), ['dispatch_id', 'sender', 'receiver', 'created_at', 'status', 'product_id', 'name', 'barcode', 'quantity', 'category', 'buying_price', 'selling_price', 'unit', 'vat_type', 'reorder_level']);
      check('the file name is a CSV dispatch', new RegExp('\\.' + BRAND + '-dispatch\\.csv$').test(name), name);
      till = await cashier();
      await importFile(till, name, buffer);
      const d = await dialog(till);
      same('the cashier sees two new products', [d.title, d.lines, d.badges], ['Verify stock received', [NEW_HAND.id, NEW_CAT.id], 2]);
      await confirm(till);
      same('the comma and the quotes in the name came through, and the numbers are numbers', await product(till, NEW_CAT.id), { id: 'SKU-NEW-9', barcode: '8996001320655', name: 'Biscuits, "Choco" 200g', cat: 'Snacks', buy: 18, price: 30, stock: 9, reorder: 12, unit: 'pkt', vatType: 'VATABLE', status: 'active' });
      same('the hand-typed product too', await product(till, NEW_HAND.id), { id: '6009876543210', barcode: '6009876543210', name: 'Cola 500ml', cat: 'Beverages', buy: 42.5, price: 60, stock: 8, reorder: 6, unit: 'pcs', vatType: '', status: 'active' });
      const old = 'dispatch_id,sender,receiver,created_at,status,product_id,name,barcode,quantity\nDSP-OLD-1,Owner,Cashier,2026-12-16T10:00:00Z,sent,' + SHARED.id + ',Test Rice 1kg,' + SHARED.id + ',3\n';
      await importFile(till, 'old.' + BRAND + '-dispatch.csv', old);
      same('a CSV from an older version (no new columns) opens as before', (await dialog(till)).lines, [SHARED.id]);
      await till.js(() => closeModal());
      const noDetails = 'dispatch_id,sender,receiver,created_at,status,product_id,name,barcode,quantity,category,buying_price,selling_price,unit,vat_type,reorder_level\nDSP-OLD-2,Owner,Cashier,2026-12-16T10:00:00Z,sent,5555555555555,Blank Details,5555555555555,3,,,,,,\n';
      await importFile(till, 'blank.' + BRAND + '-dispatch.csv', noDetails);
      same('new columns left empty count as "no details"', (await dialog(till)).rows.map(r => [r[0], r[3]]), [['Blank Details', 'This product is not on this computer']]);
      check('no script errors', owner.errors.length === 0 && till.errors.length === 0, [owner.errors, till.errors]);
    } finally { await owner.close(); if (till) await till.close(); }
  },

  async 'Excel: the details travel in extra columns of the Items sheet'() {
    const owner = await openTill('Owner');
    let till;
    try {
      const shim = () => {
        if (window.XLSX && window.XLSX.utils && window.XLSX.writeFile) return 'real';
        window.XLSX = {
          utils: { book_new: () => ({ SheetNames: [], Sheets: {} }), json_to_sheet: rows => ({ rows }), book_append_sheet: (wb, ws, name) => { wb.SheetNames.push(name); wb.Sheets[name] = ws; }, sheet_to_json: ws => JSON.parse(JSON.stringify(ws.rows)) },
          writeFile: (wb, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(wb)])); a.download = name; a.click(); },
          read: buf => JSON.parse(new TextDecoder().decode(buf)),
        };
        return 'stand-in';
      };
      await owner.js(p => { S.products.unshift(...p.map(x => ({ ...x }))); save(); }, [{ ...SHARED, stock: 40 }, { ...NEW_HAND, stock: 20 }, { ...NEW_CAT, stock: 30 }]);
      const kind = await owner.js(shim);
      const { name, buffer } = await sendFromStockPage(owner, 'xlsx', { [NEW_CAT.id]: 5, [NEW_HAND.id]: 2 });
      console.log('  (Excel library: ' + kind + ')');
      till = await cashier();
      await till.js(shim);
      await importFile(till, name, buffer);
      const d = await dialog(till);
      same('the cashier sees two new products', [d.title, d.lines.sort(), d.badges], ['Verify stock received', [NEW_HAND.id, NEW_CAT.id].sort(), 2]);
      await confirm(till);
      same('created with the exact details', [await product(till, NEW_CAT.id), await product(till, NEW_HAND.id)], [
        { id: 'SKU-NEW-9', barcode: '8996001320655', name: 'Biscuits, "Choco" 200g', cat: 'Snacks', buy: 18, price: 30, stock: 5, reorder: 12, unit: 'pkt', vatType: 'VATABLE', status: 'active' },
        { id: '6009876543210', barcode: '6009876543210', name: 'Cola 500ml', cat: 'Beverages', buy: 42.5, price: 60, stock: 2, reorder: 6, unit: 'pcs', vatType: '', status: 'active' }]);
      check('no script errors', owner.errors.length === 0 && till.errors.length === 0, [owner.errors, till.errors]);
    } finally { await owner.close(); if (till) await till.close(); }
  },
};

(async () => {
  const channel = process.env.NITRAM_BROWSER_CHANNEL;
  browser = await playwright.chromium.launch(channel ? { channel } : {});
  const wanted = process.argv.slice(3).join(' ');
  for (const [name, test] of Object.entries(tests)) {
    if (wanted && !name.includes(wanted)) continue;
    console.log('\n' + name);
    try {
      await test();
    } catch (e) {
      failures++;
      console.log('  FAIL stopped: ' + String(e && e.message || e).split('\n').slice(0, 3).join(' | '));
    }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (dispatch products; made-up data)`);
  process.exit(failures ? 1 : 0);
})();
