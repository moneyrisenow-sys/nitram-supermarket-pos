// Checks for the finished "Betta Supermarket" app (after brand-betta.mjs): it starts with no products,
// keeps what the shop adds, and shows no NITRAM name anywhere.
//
//   node .github/tests/betta.behaviour.cjs path/to/dist
const fs = require('fs');
const http = require('http');
const path = require('path');
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('playwright-core'); }

const dist = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT/dist');
const TOKEN = 'test-token';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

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
  const context = await browser.newContext({ timezoneId: 'Africa/Nairobi', acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  await context.addInitScript(([p, t]) => { window.__TAURI__ = { core: { invoke: async c => (c === 'storage_info' ? { port: p, token: t } : 'ok') } }; }, [port, TOKEN]);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e.message || e)));
  page.on('dialog', d => d.accept());
  const till = {
    page, db, errors,
    ready: async () => { await page.waitForFunction(() => typeof completeSale === 'function' && document.querySelector('#page').innerHTML.length > 0, null, { timeout: 60000 }); await page.waitForTimeout(400); },
    js: (fn, arg) => page.evaluate(fn, arg),
    wait: (ms = 250) => page.waitForTimeout(ms),
    tab: async title => { await page.click(`.nav button[title="${title}"]`); await page.waitForTimeout(250); },
    heading: () => page.evaluate(() => document.querySelector('#page h1')?.innerText || ''),
    menu: () => page.evaluate(() => [...document.querySelectorAll('.nav button')].filter(b => b.offsetParent !== null).map(b => b.title)),
    toasts: () => page.evaluate(() => window.__toasts.splice(0)),
    close: async () => { await context.close(); server.close(); },
  };
  const spy = () => page.evaluate(() => { window.__toasts = []; const original = toast; toast = m => { window.__toasts.push(String(m)); original(m); }; });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await till.ready();
  await spy();
  till.reload = async () => { await page.reload(); await till.ready(); await spy(); };
  return till;
}

let failures = 0, passes = 0;
function check(label, ok, detail) {
  if (ok) { passes++; console.log('  PASS ' + label); } else { failures++; console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail))); }
}
const same = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

// ---------- helpers that use the real screens ----------
async function sell(till, productId, quantity, method = 'Cash') {
  await till.js(([id, q, m]) => {
    go('sale', document.querySelector('.nav button'));
    for (let i = 0; i < q; i++) add(id);
    S.payment = m;
    if (m !== 'Cash') S.paymentDetails = { method: m, status: 'demo-confirmed', reference: '' };
    render('sale');
    completeSale();
  }, [productId, quantity, method]);
  await till.wait(20);
}
async function openShift(till, float) {
  await till.tab('Shifts');
  await till.page.fill('#shiftFloat', String(float));
  await till.page.click('#page button:has-text("Open New Shift")');
  await till.wait();
}
async function staffSignIn(till, name, username, role, pin) {
  await till.tab('Settings');
  await till.page.click('#page button:has-text("Users & Roles")');
  await till.page.fill('#newUserName', name);
  await till.page.fill('#newUsername', username);
  await till.page.selectOption('#newUserRole', role);
  await till.page.fill('#newUserPin', pin);
  await till.page.click('#page button:has-text("Add User")');
  await till.wait();
  await signIn(till, username, pin);
}
async function signIn(till, username, pin) {
  await till.page.click('.top-account-switch');
  const id = await till.js(u => S.users.find(x => x.username === u).id, username);
  await till.page.selectOption('#switchUserSelect', id);
  await till.page.fill('#switchUserPin', pin);
  await till.page.click('#modal button:has-text("Sign In")');
  await till.wait(500);
}
async function adjustStock(till, productId, quantity, reason = 'Delivery received') {
  await till.tab('Stock');
  await till.page.click('#page button:has-text("Adjust Stock")');
  await till.page.selectOption('#adjProduct', productId);
  await till.page.selectOption('#adjType', 'add');
  await till.page.fill('#adjQty', String(quantity));
  await till.page.selectOption('#adjReason', reason);
  await till.page.click('#modal button:has-text("Save Adjustment")');
  await till.wait(60);
}

const TABS = ['Dashboard', 'New Sale', 'Held Sales', 'Sales History', 'Products', 'Stock', 'Dispatch', 'Supplier', 'Expenses', 'Shifts', 'Settings'];
const seen = till => till.js(() => document.title + '\n' + document.body.innerText + '\n' + [...document.querySelectorAll('input,textarea')].map(i => i.value + ' ' + i.placeholder).join('\n'));
const oldName = async (till, where) => check('no NITRAM on ' + where, !/nitram/i.test(await seen(till)), (await seen(till)).match(/.{0,40}nitram.{0,40}/i)?.[0]);
const products = till => till.js(() => S.products.map(p => [p.id, p.name, p.cat, p.buy, p.price, p.stock]));
async function importProducts(till, name, text) {
  await till.tab('Products');
  const [chooser] = await Promise.all([till.page.waitForEvent('filechooser'), till.page.click(`#page button[onclick="chooseBackupImport('products')"]`)]);
  await chooser.setFiles({ name, mimeType: name.endsWith('.json') ? 'application/json' : 'text/csv', buffer: Buffer.from(text) });
  await till.wait(600);
}
async function addProduct(till, barcode, name, quantity) {
  await till.tab('Products');
  await till.page.click('#page button:has-text("+ Add Product")');
  await till.page.waitForFunction(() => document.activeElement?.id === 'fid'); // the form moves the cursor there shortly after opening
  await till.page.fill('#fid', barcode);
  await till.page.fill('#fn', name);
  await till.page.selectOption('#fc', 'Grocery');
  await till.page.fill('#fb', '80');
  await till.page.fill('#fs', '120');
  await till.page.fill('#fq', String(quantity));
  await till.page.fill('#fr', '2');
  await till.page.click(`#modal button[onclick^="saveProduct("]`);
  await till.wait(400);
}
const CSV = 'barcode,name,category,buying_price,selling_price,stock\n501,Betta Rice 2kg,Grocery,200,260,15\n502,Betta Soap,Household,40,55,40\n';

const tests = {
  async 'A new Betta Supermarket starts completely empty'(till) {
    same('no products, sales, held sales or dispatches', await till.js(() => [S.products.length, S.sales.length, S.held.length, (S.stockDispatches || []).length, S.shift.open]), [0, 0, 0, 0, false]);
    same('only the Owner account', await till.js(() => S.users.map(u => u.role)), ['Owner']);
    check('window title says Betta', (await till.page.title()).startsWith('BETTA SUPERMARKET'), await till.page.title());
    same('side menu name', await till.js(() => [...document.querySelectorAll('.brand span')].map(s => s.textContent)), ['BETTA', 'SUPERMARKET']);
    for (const title of TABS) {
      if (!(await till.menu()).includes(title)) continue;
      await till.tab(title);
      check('empty screen loads: ' + title, !(await till.js(() => document.querySelector('#page').innerText.includes('This section could not load'))));
      await oldName(till, title);
    }
    await till.tab('Settings');
    await till.page.click('#page button:has-text("Users & Roles")');
    await oldName(till, 'Users & Roles');
    await till.tab('Stock');
    await till.page.click('#page button:has-text("Adjust Stock")');
    same('Adjust Stock has no products to pick', await till.js(() => document.querySelectorAll('#adjProduct option').length), 1);
    await till.reload();
    same('still empty after restart', await products(till), []);
  },

  async 'Products the shop adds or imports stay after restart'(till) {
    await addProduct(till, '900', 'Betta Sugar 1kg', 10);
    same('product added by hand', await products(till), [['900', 'Betta Sugar 1kg', 'Grocery', 80, 120, 10]]);
    await till.reload();
    same('still there after restart', await products(till), [['900', 'Betta Sugar 1kg', 'Grocery', 80, 120, 10]]);
    await importProducts(till, 'list.csv', CSV);
    const wanted = [['501', 'Betta Rice 2kg', 'Grocery', 200, 260, 15], ['502', 'Betta Soap', 'Household', 40, 55, 40]];
    same('CSV import loads the list', await products(till), wanted);
    await till.reload();
    await till.reload();
    same('imported list survives two restarts', await products(till), wanted);
  },

  async 'A product list exported from the other shop can be loaded'(till) {
    await importProducts(till, 'other-shop.json', JSON.stringify({ format: 'NITRAM_PRODUCTS', version: 1, products: [{ id: '777', barcode: '777', name: 'Flour 2kg', cat: 'Grocery', buy: 130, price: 170, stock: 0, reorder: 3 }] }));
    await till.reload();
    same('loaded with prices and zero stock', await products(till), [['777', 'Flour 2kg', 'Grocery', 130, 170, 0]]);
  },

  async 'Selling, receipts and exports carry the Betta name'(till) {
    await importProducts(till, 'list.csv', CSV);
    await openShift(till, 0);
    await sell(till, '501', 2);
    same('sale saved and stock reduced', await till.js(() => [S.sales.length, prod('501').stock]), [1, 13]);
    same('printed receipt heading', await till.js(() => receiptPlainText(S.sales[0]).split('\n')[0]), '[C][B]BETTA SUPERMARKET');
    await till.tab('Sales History');
    await oldName(till, 'Sales History with a sale');
    await till.tab('Dashboard');
    await oldName(till, 'Dashboard with a sale');
    for (const [call, start, format] of [['exportProductsBackup', 'Betta_Supermarket_Products_', 'BETTA_PRODUCTS'], ['exportSalesBackup', 'Betta_Supermarket_Sales_History_', 'BETTA_SALES']]) {
      const [file] = await Promise.all([till.page.waitForEvent('download'), till.js(c => window[c]('json'), call)]);
      same(start + 'file', [file.suggestedFilename().startsWith(start), JSON.parse(fs.readFileSync(await file.path(), 'utf8')).format], [true, format]);
    }
    const [backup] = await Promise.all([till.page.waitForEvent('download'), till.js(() => exportPosData())]);
    check('full backup file name', backup.suggestedFilename().startsWith('Betta_Supermarket_POS_Backup_'), backup.suggestedFilename());
  },

  async 'Dispatch between Betta computers, and the other shop is refused'(office) {
    const till = await openTill();
    try {
      await importProducts(office, 'list.csv', CSV);
      await importProducts(till, 'list.csv', CSV.replace(',15\n', ',0\n').replace(',40\n', ',0\n'));
      await adjustStock(office, '501', 24);
      await office.tab('Dispatch');
      await office.page.check('#dispatchSelectAll');
      const [sent] = await Promise.all([office.page.waitForEvent('download'), office.page.click('#page button:has-text("Dispatch selected offline")')]);
      const file = fs.readFileSync(await sent.path());
      same('dispatch file is a Betta file', [sent.suggestedFilename().endsWith('.betta-dispatch.json'), JSON.parse(file).schema], [true, 'BETTA-STOCK-DISPATCH']);
      await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
      await till.tab('Dispatch');
      const other = JSON.stringify({ ...JSON.parse(file), schema: 'NITRAM-STOCK-DISPATCH', dispatchId: 'DSP-OTHER-SHOP' });
      await till.page.setInputFiles('#page input[type=file]', { name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(other) });
      await till.wait(500);
      same("the other shop's dispatch file adds nothing", await till.js(() => [prod('501').stock, (S.stockDispatches || []).length]), [0, 0]);
      await till.page.setInputFiles('#page input[type=file]', { name: 'dispatch.json', mimeType: 'application/json', buffer: file });
      await till.page.waitForSelector('#modal [data-received-product]');
      const [reply] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#modal button:has-text("Confirm receipt")')]);
      same('till receives the stock', await till.js(() => prod('501').stock), 24);
      await office.tab('Dispatch');
      await office.page.setInputFiles('#dispatchAckFile', { name: 'reply.json', mimeType: 'application/json', buffer: fs.readFileSync(await reply.path()) });
      await office.wait(500);
      same('Owner sees it received', await office.js(() => S.stockDispatches[0].status), 'received');
      await oldName(till, 'the till Dispatch screen');
      check('no errors on the till', till.errors.length === 0, till.errors);
    } finally { await till.close(); }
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
