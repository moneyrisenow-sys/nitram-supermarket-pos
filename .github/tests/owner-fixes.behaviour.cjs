// Behaviour tests for the shop owner's fixes. They drive the patched app in a real browser,
// with a stand-in for the desktop database, in the Nairobi time zone.
//
//   node .github/tests/owner-fixes.behaviour.cjs path/to/dist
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
  await till.js(() => {
    S.products.unshift({ id: 'T1', barcode: 'T1', name: 'Audit Sugar', cat: 'Grocery', buy: 60, price: 100, stock: 100, reorder: 0 },
      { id: 'T2', barcode: 'T2', name: 'Audit Milk', cat: 'Dairy', buy: 30, price: 50, stock: 100, reorder: 0 },
      { id: 'T3', barcode: 'T3', name: 'Audit Bread', cat: 'Bakery', buy: 40, price: 70, stock: 100, reorder: 0 });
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
async function closeShift(till, mpesa, cash) {
  await till.tab('Shifts');
  await till.page.fill('#shiftMpesaCounted', String(mpesa));
  await till.page.fill('#shiftCounted', String(cash));
  await till.page.click('#page button:has-text("Close Shift")');
  await till.wait(400);
}
async function recordExpense(till, description, amount, method = 'Cash') {
  await till.tab('Expenses');
  await till.page.click('#page button:has-text("Record Expense")');
  await formReady(till);
  await till.page.fill('#expDescription', description);
  await till.page.fill('#expAmount', String(amount));
  await till.page.selectOption('#expPayment', method);
  await till.page.click('#modal button:has-text("Save Expense")');
  await till.wait();
}
async function recordUtility(till, description, amount, type) {
  await till.tab('Expenses');
  await till.page.locator('#page button:has-text("Record Utilities")').first().click();
  await formReady(till);
  if (type) await till.page.selectOption('#utlType', type);
  await till.page.fill('#utlDescription', description);
  await till.page.fill('#utlAmount', String(amount));
  await till.page.click('#modal button:has-text("Save Utilities")');
  await till.wait();
}
async function cashOut(till, description, amount) {
  await till.js(() => openCashOutflowForm());
  await till.page.fill('#outPayee', 'Driver');
  await till.page.fill('#outDescription', description);
  await till.page.selectOption('#outType', 'Transport');
  await till.page.fill('#outCashIn', '0');
  await till.page.fill('#outAmount', String(amount));
  await till.page.click('#modal button:has-text("Record Payment")');
  await till.wait();
}
const money = text => Number(String(text).split('\n')[0].replace(/[^0-9.-]/g, ''));
async function dayTable(till) {
  return till.js(() => [...document.querySelectorAll('#shiftDayTable tbody tr, #shiftDayTable tfoot tr')].map(tr => [...tr.cells].map(td => td.innerText.trim())));
}
async function historyRows(till) {
  return till.js(() => [...document.querySelectorAll('#shiftHistoryTable tbody tr')].map(tr => [...tr.cells].map(td => td.innerText.trim())));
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
// Make the newest stock record for a product look `minutes` old.
async function age(till, productId, minutes) {
  await till.js(([id, m]) => {
    const record = S.stockAdjustments.find(x => x.productId === id && !x.aged);
    record.id = Date.now() - m * 60000; record.aged = true; record.date = new Date(record.id).toLocaleString(); save();
  }, [productId, minutes]);
}
async function dispatchRows(till) {
  return till.js(() => [...document.querySelectorAll('[data-dispatch-select]')].map(box => {
    const cells = box.closest('tr').cells;
    return { product: cells[1].querySelector('b').innerText, received: Number(cells[3].innerText), send: Number(cells[4].innerText.split('\n')[0]), justReceived: cells[1].innerText.toLowerCase().includes('just received'), ticked: box.checked };
  }));
}
// The app moves the cursor to a form's first field 30 ms after the form opens. If the test starts typing
// into another field just before that happens, the text lands in the wrong box. Wait for it first.
const formReady = till => till.page.waitForFunction(() => { const m = document.getElementById('modal'); return !!m && m.contains(document.activeElement) && document.activeElement !== m; });
const tickLine = (till, product, quantity) => till.page.check(`[data-dispatch-select][aria-label="Select ${product}, quantity ${quantity}"]`);
// Edit a product the way the Owner does: open its form, change the boxes, save.
async function editProduct(till, id, fields) {
  await till.js(i => productForm(i), id);
  await formReady(till);
  if (fields.name !== undefined) await till.page.fill('#fn', fields.name);
  if (fields.buy !== undefined) await till.page.fill('#fb', String(fields.buy));
  if (fields.price !== undefined) await till.page.fill('#fs', String(fields.price));
  await till.js(i => saveProduct(i), id);
}
const changeRows = till => till.js(() => [...document.querySelectorAll('[data-dispatch-change]')].map(box => {
  const cells = box.closest('tr').cells;
  return { product: cells[1].innerText, what: cells[3].innerText.split('\n'), ticked: box.checked };
}).sort((a, b) => a.product.localeCompare(b.product)));
const changeCard = till => till.js(() => [...document.querySelectorAll('.card')].find(c => c.innerText.includes('Name and price changes'))?.querySelector('.metric').innerText);
const sendOffline = async till => { const [download] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#page button:has-text("Dispatch selected offline")')]); return JSON.parse(fs.readFileSync(await download.path(), 'utf8')); };
async function receiveOnTill(till, dispatch) {
  await till.tab('Dispatch');
  await till.page.setInputFiles('#page input[type=file]', { name: 'dispatch.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(dispatch)) });
  await till.page.waitForSelector('#modal button:has-text("Confirm receipt")');
}
const confirmReceipt = async till => { const [reply] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#modal button:has-text("Confirm receipt")')]); await till.wait(200); return reply; };
const showReply = async (office, reply) => { await office.tab('Dispatch'); await office.page.setInputFiles('#dispatchAckFile', { name: 'reply.json', mimeType: 'application/json', buffer: fs.readFileSync(await reply.path()) }); await office.wait(500); };

// ---------- tests ----------
const tests = {
  async 'Variance = M-Pesa received + expected cash + expenses - this shift\'s sales'(till) {
    await till.js(() => { const t = Date.now() - 86400000; S.sales.push({ id: t, timestamp: t, receipt: 'OLD-1', date: new Date(t).toLocaleString(), payment: 'Cash', total: 9999, items: [], shiftId: 'SH-OLD' }); save(); });
    // An earlier shift today: none of it may enter the next shift's sum.
    await openShift(till, 0);
    await sell(till, 'T2', 2);               // 100 cash
    await recordExpense(till, 'Soap', 15, 'Cash');
    await closeShift(till, 0, 85);
    same('first shift, exact money, variance 0', await till.js(() => S.shiftHistory[0].variance), 0);
    await cashOut(till, 'Paid from the closed shift money', 10);
    await openShift(till, 1000);             // the float must not enter the sum
    await sell(till, 'T1', 5);               // 500 cash
    await sell(till, 'T2', 6, 'M-Pesa');     // 300
    await sell(till, 'T2', 1, 'Card');       // 50, then returned
    await till.js(() => { S.sales[0].returnedValue = 50; save(); });
    await recordExpense(till, 'Lunch', 200, 'Cash');
    await recordExpense(till, 'Airtime paid by phone', 70, 'M-Pesa');
    await cashOut(till, 'Transport from the drawer', 40);
    await till.tab('Shifts');
    same('before typing, no made-up variance is shown', await till.page.inputValue('#shiftVarianceDisplay'), 'Enter M-Pesa received and expected cash');
    same("only this shift's expenses (200 lunch + 40 cash-out)", Number(await till.page.inputValue('#shiftExpenseDisplay')), 240);
    same("only this shift's sales (500 + 300)", Number(await till.page.inputValue('#shiftSalesBox')), 800);
    check("no today's sales anywhere on the Shifts tab", !/today's sales/i.test(await till.js(() => document.querySelector('#page').innerText)));
    const live = async (mpesa, cash) => {
      await till.page.fill('#shiftMpesaCounted', String(mpesa)); await till.page.fill('#shiftCounted', String(cash));
      return [money(await till.page.inputValue('#shiftVarianceDisplay')), await till.page.$eval('#shiftVarianceDisplay', e => getComputedStyle(e).color)];
    };
    const green = 'rgb(6, 118, 71)', red = 'rgb(180, 35, 24)';
    same('positive variance is green', await live(300, 460), [200, green]);
    same('negative variance is red', await live(300, 100), [-160, red]);
    const zero = await live(300, 260);
    check('zero is neither green nor red', zero[0] === 0 && zero[1] !== green && zero[1] !== red, zero);
    await live(300, 460);
    await till.page.click('#page button:has-text("Close Shift")');
    await till.wait(400);
    same('saved closed shift', await till.js(() => { const h = S.shiftHistory[0]; return [h.mpesaCounted, h.expectedCash, h.reconExpenses, h.reconSales, h.variance]; }), [300, 460, 240, 800, 200]);
    const head = await till.js(() => [...document.querySelectorAll('#shiftHistoryTable thead th')].map(th => th.innerText.trim().toLowerCase()));
    same('history columns follow the sum', head, ['cashier', 'opened', 'closed', 'm-pesa received', 'expected cash', 'expenses', 'utilities', 'shift sales', 'variance']);
    for (const row of await historyRows(till)) {
      const [m, c, e, u, sales, v] = row.slice(3).map(money);
      same(`history row adds up: ${m} + ${c} + ${e} + ${u} - ${sales} = ${v}`, m + c + e + u - sales, v);
    }
    same('history variance colours', await till.js(() => [...document.querySelectorAll('#shiftHistoryTable tbody tr')].map(tr => tr.cells[8].style.color)), [green, 'inherit']);
    const [download] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#page button:has-text("Export Shift Report")')]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    check('report file has the same columns and figures', /M-Pesa received.*Expected cash.*Expenses.*Utilities.*Shift sales.*Variance/.test(csv) && /"?300"?,"?460"?,"?240"?,"?0"?,"?800"?,"?200"?/.test(csv) && !/Today's sales/.test(csv), csv.slice(0, 400));
    await till.reload();
    await till.tab('Shifts');
    same('closed shift unchanged after restart', money((await historyRows(till))[0][8]), 200);
    await sell(till, 'T1', 1).catch(() => {});
    await till.tab('Shifts');
    same('later sales do not change a closed shift', money((await historyRows(till))[0][8]), 200);
  },

  async 'Variance: shortage, decimals, and shifts closed before this update'(till) {
    await openShift(till, 0);
    await till.js(() => { prod('T2').price = 33.35; });
    await sell(till, 'T2', 3);               // 100.05
    await closeShift(till, 0.1, 49.95);
    same('shortage with cents is exact', await till.js(() => S.shiftHistory[0].variance), -50);
    await till.js(() => {
      S.shiftHistory.push({ cashier: 'Earlier', opened: 'a', closed: 'b', netSales: 500, mpesaCounted: 100, expectedCash: 400, countedCash: 400, cashExpenses: 20, variance: 20 });
      // Closed while the variance used the whole day's sales (950): must now show the shift's own sales (850).
      S.shiftHistory.push({ id: 'SH-DAY', cashier: 'DayRule', opened: 'c', closed: 'd', netSales: 850, mpesaCounted: 300, expectedCash: 600, countedCash: 600, cashExpenses: 30, reconExpenses: 75, reconSales: 950, variance: 25, varianceFormula: 'mpesaReceived+expectedCash+expenses-todaysSales' });
      S.expenses.push({ id: 'E-D', date: '2026-01-01', payment: 'Cash', amount: 30, description: 'x', category: 'Other', shiftId: 'SH-DAY' });
      save();
    });
    await till.tab('Shifts');
    const rows = await historyRows(till);
    same('older shift keeps its saved figures', rows[1].slice(3).map(money), [100, 400, 20, 0, 500, 20]);
    same("day-rule shift is worked out again from its own sales and expenses", rows[2].slice(3).map(money), [300, 600, 30, 0, 850, 80]);
    check('and says so', /recalculated from shift sales/i.test(rows[2][8]), rows[2]);
    same('its saved record is not altered', await till.js(() => S.shiftHistory[2].variance), 25);
    same('colours: short red, over green', await till.js(() => [...document.querySelectorAll('#shiftHistoryTable tbody tr')].map(tr => tr.cells[8].style.color)), ['rgb(180, 35, 24)', 'rgb(6, 118, 71)', 'rgb(6, 118, 71)']);
    same('closed-shift cash available is calculated as before', await till.js(() => closedShiftCashAvailable()), 49.95 + 400 + 20 + 600 + 30);
  },

  async 'Each shift shows its own total and is checked against it'(till) {
    await openShift(till, 0);
    await sell(till, 'T2', 2);                // shift 1: 100 cash
    await closeShift(till, 0, 100);
    await openShift(till, 500);
    await sell(till, 'T1', 5);                // shift 2: 500 cash
    await sell(till, 'T2', 6, 'M-Pesa');      //          300 M-Pesa
    await sell(till, 'T2', 1, 'Card');        //          50 card
    await till.tab('Shifts');
    let rows = await dayTable(till);
    same('only the shifts are listed, no day total row', rows.map(r => [r[0], money(r[8])]), [['Shift 1', 100], ['Shift 2', 850]]);
    same("each shift's cash, M-Pesa and other", rows.map(r => [money(r[5]), money(r[6]), money(r[7])]), [[100, 0, 0], [500, 300, 50]]);
    same('the open shift is marked in progress', rows[1][3], 'In progress');
    same('the variance box uses shift 2 only', Number(await till.page.inputValue('#shiftSalesBox')), 850);
    await closeShift(till, 300, 600);
    same('saved against shift sales', await till.js(() => [S.shiftHistory[0].netSales, S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [850, 850, 50]);
    same('both history rows', (await historyRows(till)).map(r => r.slice(3).map(money)), [[300, 600, 0, 0, 850, 50], [0, 100, 0, 0, 100, 0]]);
    await openShift(till, 0);
    await sell(till, 'T1', 1);                // 100 cash
    await closeShift(till, 0, 60);
    same('third shift is checked against itself', await till.js(() => [S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [100, -40]);
    await till.reload();
    await till.tab('Shifts');
    same('same after restart', (await historyRows(till)).map(r => money(r[8])), [-40, 50, 0]);
  },

  async 'A sale outside any shift is not part of a shift'(till) {
    await till.js(() => { S.requireShift = false; });
    await sell(till, 'T1', 1);               // 100, before a shift was opened
    await openShift(till, 0);
    await sell(till, 'T2', 1);               // 50
    await closeShift(till, 0, 50);
    same('shift is checked against its own 50', await till.js(() => [S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [50, 0]);
    check('the loose sale is still shown', (await dayTable(till)).some(r => /not linked to any shift/i.test(r[0]) && money(r.at(-1)) === 100));
  },

  async 'Shift closed after midnight keeps its own sales and expenses'(till) {
    await till.js(() => {
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      const sale = (at, total, shiftId) => S.sales.push({ id: at, timestamp: at, receipt: 'R' + at, date: new Date(at).toLocaleString(), payment: 'Cash', total, items: [], shiftId });
      const m = midnight.getTime();
      sale(m - 14 * 3600000, 40, 'SH-EARLIER'); sale(m - 3600000, 100, 'SH-NIGHT'); sale(m + 60000, 200, 'SH-NIGHT'); sale(m + 120000, 7000, null);
      S.expenses.push({ id: 'E-N', date: '2026-01-01', payment: 'Cash', amount: 25, description: 'x', category: 'Other', shiftId: 'SH-NIGHT' });
      S.shift = { id: 'SH-NIGHT', open: true, cashier: 'Owner', opened: 'last night', openedAt: m - 2 * 3600000, openingFloat: 0 }; save();
    });
    await till.tab('Shifts');
    same('both sides of midnight', Number(await till.page.inputValue('#shiftSalesBox')), 300);
    same('its expense', Number(await till.page.inputValue('#shiftExpenseDisplay')), 25);
  },

  async "Today's sales is a Dashboard report"(till) {
    await sell(till, 'T1', 1).catch(() => {});
    await till.js(() => { S.requireShift = false; });
    await sell(till, 'T1', 2);
    const card = async range => till.js(r => { window.dashRange = r; const d = document.createElement('div'); d.innerHTML = dashboard(); const c = d.querySelector('.metric-card'); return [c.querySelector('.metric-label').textContent.replace(/^[^A-Za-z]+/, ''), Number(c.querySelector('.metric').textContent.replace(/[^0-9.-]/g, ''))]; }, range);
    const total = await till.js(() => S.sales.reduce((n, x) => n + x.total, 0));
    same("today's sales on the Dashboard", await card('today'), ["Today's Sales", total]);
    same('another period is not called today', (await card('yesterday'))[0], 'Sales in period');
  },

  async 'Stock is for the Owner only and Users & Roles matches'(till) {
    check('Owner has the Stock tab', (await till.menu()).includes('Stock'));
    await till.tab('Settings');
    await till.page.click('#page button:has-text("Users & Roles")');
    const table = await till.js(() => [...[...document.querySelectorAll('#page table')].find(t => /Tabs they see/i.test(t.tHead.innerText)).tBodies[0].rows].map(r => [r.cells[0].innerText.trim(), r.cells[1].innerText.trim()]));
    same('all ten roles are listed', table.map(r => r[0]), ['Owner', 'Admin', 'Manager', 'Supervisor', 'Cashier', 'Storekeeper', 'Shelf Attendant', 'Stock Controller', 'Accountant', 'Auditor']);
    same('only the Owner row has Stock', table.filter(r => r[1].split(', ').includes('Stock')).map(r => r[0]), ['Owner']);
    same('role choices offered for a new user', await till.js(() => [...document.querySelectorAll('#newUserRole option')].map(o => o.textContent)), table.map(r => r[0]));
    for (const [role] of table.slice(1)) {
      const seen = await till.js(r => {
        S.currentUser = { id: 'r', name: r, username: 'r', role: r }; S.activeRole = r; applyRoleNavigation(); render('stock');
        const before = document.getElementById('modal').style.display; openStockAdjustment();
        return { heading: document.querySelector('#page h1')?.innerText || '', opened: document.getElementById('modal').style.display !== before };
      }, role);
      check(role + ': no Stock tab, screen or adjustment', !(await till.menu()).includes('Stock') && seen.heading !== 'Stock' && !seen.opened, seen);
    }
  },

  async 'Shelf Attendant signs in to a clear message'(till) {
    await staffSignIn(till, 'Shelly', 'shelly', 'Shelf Attendant', '5555');
    same('no tabs', await till.menu(), []);
    same('says so', await till.heading(), 'No screens assigned');
    await till.reload();
    same('still the same after restart', [await till.heading(), await till.menu()], ['No screens assigned', []]);
  },

  async 'Expenses keep their shift and use the Nairobi date'(till) {
    await openShift(till, 0);
    await recordExpense(till, 'Soap', 90);
    const first = await till.js(() => ({ shiftId: S.expenses[0].shiftId, by: S.expenses[0].recordedBy, expected: S.shift.id }));
    same('new cash expense belongs to the open shift', first.shiftId, first.expected);
    await closeShift(till, 0, 0);
    await openShift(till, 0);
    await till.js(() => { S.currentUser = { id: 'x', name: 'Someone Else', username: 'else', role: 'Owner' }; openExpenseForm(S.expenses[0].id); });
    await formReady(till);
    await till.page.fill('#expAmount', '95');
    await till.page.click('#modal button:has-text("Save Expense")');
    await till.wait();
    same('editing keeps the original shift and recorder', await till.js(() => [S.expenses[0].amount, S.expenses[0].shiftId, S.expenses[0].recordedBy]), [95, first.shiftId, first.by]);
    await till.page.clock.setFixedTime(new Date('2027-03-02T01:30:00+03:00'));
    await till.js(() => openExpenseForm());
    same('expense date at 1:30 am is the new day', await till.page.inputValue('#expDate'), '2027-03-02');
    await till.js(() => { closeModal(); openCashOutflowForm(); });
    same('cash-out date at 1:30 am is the new day', await till.page.inputValue('#outDate'), '2027-03-02');
  },

  async 'Held Sales search while typing at normal speed'(till) {
    for (const [customer, item] of [['Alice Wanjiru', 'T1'], ['Brian Otieno', 'T2'], ['Carol Njeri', 'T3']]) {
      await till.js(([c, i]) => { go('sale', document.querySelector('.nav button')); add(i); holdSale(); S.held[0].customerName = c; save(); }, [customer, item]);
    }
    const shown = () => till.js(() => [...document.querySelectorAll('#page [data-held-search]')].filter(x => x.offsetParent !== null).map(x => (x.innerText.match(/Customer: (.*)/) || [])[1]).sort());
    const box = () => till.page.inputValue('#heldCustomerSearch');
    const type = async text => { await till.page.fill('#heldCustomerSearch', ''); await till.page.click('#heldCustomerSearch'); await till.page.keyboard.type(text, { delay: 260 }); await till.wait(300); };
    await till.tab('Held Sales');
    same('all three shown at the start', (await shown()).length, 3);
    await type('alice');
    same('the box keeps every letter typed', await box(), 'alice');
    same('search by customer name', await shown(), ['Alice Wanjiru']);
    await type('milk');
    same('search by item name', await shown(), ['Brian Otieno']);
    const reference = await till.js(() => String(S.held.find(h => h.customerName === 'Carol Njeri').receipt));
    await type(reference);
    same('search by reference number', await shown(), ['Carol Njeri']);
    await type('zzz');
    same('no match shows no cards', await shown(), []);
    check('and says so', await till.page.isVisible('#heldNoMatch'));
    for (let i = 0; i < 3; i++) await till.page.keyboard.press('Backspace', { delay: 200 });
    same('clearing brings all back', (await shown()).length, 3);
    check('message hidden again', !(await till.page.isVisible('#heldNoMatch')));
    await type('pay');
    same('button words are not search matches', await shown(), []);
    await till.js(() => { S.held.forEach(h => { if (h.customerName !== 'Carol Njeri') { h.payLater = true; h.status = 'awaiting-payment'; } }); save(); });
    await type('brian');
    await till.page.click('#page button:has-text("Pay Later")');
    await till.wait(300);
    same('search stays applied on the Pay Later list', await shown(), ['Brian Otieno']);
    await type('alice');
    same('search works on the Pay Later list', await shown(), ['Alice Wanjiru']);
    await till.tab('New Sale');
    await till.tab('Held Sales');
    same('opening the tab again starts with an empty search', [await box(), (await shown()).length > 0], ['', true]);
  },

  async 'Stock Controller can dispatch and only sees his own screens'(till) {
    await openShift(till, 0);
    const cashierBefore = await till.js(() => S.shift.cashier);
    await staffSignIn(till, 'Sam Stock', 'sam', 'Stock Controller', '2468');
    same('menu', await till.menu(), ['Products', 'Dispatch']);
    same('opens on Dispatch', await till.heading(), 'Dispatch');
    check('no sales checkout', !(await till.js(() => !!document.querySelector('.sale .complete'))));
    check('no sale scan box', !(await till.page.isVisible('#scan')));
    same('does not become the shift cashier', await till.js(() => S.shift.cashier), cashierBefore);
    await till.js(() => render('sale'));
    same('sale screen stays blocked', await till.heading(), 'Dispatch');
    await till.reload();
    same('after restart still on Dispatch', [await till.heading(), await till.menu()], ['Dispatch', ['Products', 'Dispatch']]);
    check('can send, cannot import acknowledgements', await till.page.isVisible('#page button:has-text("Dispatch selected offline")') && !(await till.js(() => !!document.getElementById('dispatchAckFile'))));
  },

  async 'Other roles still open on the right screen'(till) {
    await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
    same('cashier opens on New Sale', await till.heading().then(() => till.js(() => !!document.querySelector('.sale .complete'))), true);
    check('cashier has the scan box', await till.page.isVisible('#scan'));
    await till.js(() => { const o = S.users.find(u => u.role === 'Owner'); S.currentUser = { id: o.id, name: o.name, username: o.username, role: 'Owner' }; S.activeRole = 'Owner'; save(); render('sale'); });
    await staffSignIn(till, 'Peter', 'peter', 'Storekeeper', '3333');
    same('storekeeper opens on Products', await till.heading(), 'Products');
  },

  async 'New stock is listed by age and only ticked lines are sent'(till) {
    await adjustStock(till, 'T1', 7);  await age(till, 'T1', 25 * 60);   // too old
    await adjustStock(till, 'T1', 24); await age(till, 'T1', 10);
    await adjustStock(till, 'T2', 36); await age(till, 'T2', 45);
    await adjustStock(till, 'T3', 12); await age(till, 'T3', 90);
    await adjustStock(till, 'T2', 5);  await age(till, 'T2', 200);
    await adjustStock(till, 'T1', 9);  await age(till, 'T1', 600);
    await adjustStock(till, 'T3', 50, 'Stocktake correction');          // a correction is not new stock
    same('stock records name who made them', await till.js(() => S.stockAdjustments[0].by === S.currentUser.name), true);
    await staffSignIn(till, 'Sam Stock', 'sam', 'Stock Controller', '2468');
    await till.tab('Dispatch');
    const headings = await till.js(() => [...document.querySelectorAll('[data-dispatch-heading]')].map(r => r.innerText.trim()));
    same('age groups, newest first', headings.map(h => h.split(' · ')[0]), ['Received in the last 30 minutes', '30 minutes to 1 hour ago', '1 to 2 hours ago', '2 to 5 hours ago', '5 to 24 hours ago']);
    const rows = await dispatchRows(till);
    same('exact received product and quantity, nothing older than 24 hours', rows.map(r => [r.product, r.received, r.send]), [['Audit Sugar', 24, 24], ['Audit Milk', 36, 36], ['Audit Bread', 12, 12], ['Audit Milk', 5, 5], ['Audit Sugar', 9, 9]]);
    check('every line marked Just received', rows.every(r => r.justReceived));
    check('nothing ticked at the start', rows.every(r => !r.ticked));
    await till.page.check('#dispatchSelectAll');
    check('Select all ticks everything', (await dispatchRows(till)).every(r => r.ticked));
    same('count with all ticked', await till.page.innerText('#dispatchSelectedCount'), 'Selected: 5 line(s) · 86 unit(s)');
    await till.page.uncheck('#dispatchSelectAll');
    await till.page.check('[data-dispatch-group-all="1"]');
    same('a group box ticks only that group', (await dispatchRows(till)).filter(r => r.ticked).map(r => r.product + ' ' + r.send), ['Audit Milk 36']);
    check('Select all shows partly ticked', await till.js(() => document.getElementById('dispatchSelectAll').indeterminate));
    await till.page.uncheck('[data-dispatch-group-all="1"]');
    await till.toasts();
    await till.page.click('#page button:has-text("Dispatch selected offline")');
    check('nothing ticked sends nothing', (await till.toasts()).some(t => /select/i.test(t)) && (await till.js(() => (S.stockDispatches || []).length)) === 0);
    const before = await till.js(() => ['T1', 'T2', 'T3'].map(i => prod(i).stock));
    await tickLine(till, 'Audit Sugar', 24);
    await tickLine(till, 'Audit Bread', 12);
    same('count with two ticked', await till.page.innerText('#dispatchSelectedCount'), 'Selected: 2 line(s) · 36 unit(s)');
    const [download] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#page button:has-text("Dispatch selected offline")')]);
    const file = fs.readFileSync(await download.path(), 'utf8');
    same('file holds only the ticked lines', JSON.parse(file).items.map(i => [i.name, i.quantity]), [['Audit Sugar', 24], ['Audit Bread', 12]]);
    const after = await till.js(() => ['T1', 'T2', 'T3'].map(i => prod(i).stock));
    same('only the sent quantity leaves stock', before.map((v, i) => v - after[i]), [24, 0, 12]);
    same('sent lines leave the list, others stay', (await dispatchRows(till)).map(r => [r.product, r.send]), [['Audit Milk', 36], ['Audit Milk', 5], ['Audit Sugar', 9]]);
    check('history shows what was sent', (await till.js(() => document.querySelector('#page').innerText)).includes('Audit Sugar × 24'));
    // The list changes between ticking and sending: nothing may be sent.
    await tickLine(till, 'Audit Milk', 36);
    await tickLine(till, 'Audit Sugar', 9);
    await till.js(() => { const r = S.stockAdjustments.find(x => x.productId === 'T1' && x.delta === 9); r.id = Date.now() - 25 * 3600000; });
    await till.toasts();
    await till.page.click('#page button:has-text("Dispatch selected offline")');
    await till.wait();
    check('a changed list sends nothing and says so', (await till.toasts()).some(t => /nothing was sent/i.test(t)) && (await till.js(() => S.stockDispatches.length)) === 1);
  },

  async 'Stock added on the Products screen is new stock too'(till) {
    await till.js(() => productForm('T1'));
    await formReady(till);
    await till.page.fill('#fq', '15');
    await till.js(() => saveProduct('T1'));
    await till.js(() => productForm(''));
    await formReady(till);
    await till.page.fill('#fid', 'NEW-9'); await till.page.fill('#fn', 'Audit Juice'); await till.page.selectOption('#fc', 'Beverages');
    await till.page.fill('#fb', '10'); await till.page.fill('#fs', '20'); await till.page.fill('#fq', '8'); await till.page.fill('#fr', '0');
    await till.js(() => saveProduct(''));
    await till.js(() => productForm('T2'));
    await formReady(till);                     // an edit that adds no stock
    await till.js(() => saveProduct('T2'));
    await till.tab('Dispatch');
    same('both appear with the exact added quantity', (await dispatchRows(till)).map(r => [r.product, r.received, r.send]), [['Audit Juice', 8, 8], ['Audit Sugar', 15, 15]]);
    await till.js(() => productForm('T1'));
    await formReady(till);
    await till.page.fill('#fid', 'T1-NEWCODE');
    await till.js(() => saveProduct('T1'));
    await till.tab('Dispatch');
    check('changing a barcode does not lose its new stock', (await dispatchRows(till)).some(r => r.product === 'Audit Sugar' && r.send === 15));
  },

  async 'Cashier on the till receives it and the Owner imports the reply'(office) {
    const till = await openTill();
    try {
      await adjustStock(office, 'T1', 24);
      await adjustStock(office, 'T2', 10);
      await office.tab('Dispatch');
      await tickLine(office, 'Audit Sugar', 24);
      const [sent] = await Promise.all([office.page.waitForEvent('download'), office.page.click('#page button:has-text("Dispatch selected offline")')]);
      const file = fs.readFileSync(await sent.path());
      await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
      await till.tab('Dispatch');
      await till.page.setInputFiles('#page input[type=file]', { name: 'dispatch.json', mimeType: 'application/json', buffer: file });
      await till.page.waitForSelector('#modal [data-received-product]');
      const [reply] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#modal button:has-text("Confirm receipt")')]);
      same('till stock rises by exactly what was sent', await till.js(() => [prod('T1').stock, prod('T2').stock]), [124, 100]);
      await office.tab('Dispatch');
      await office.page.setInputFiles('#dispatchAckFile', { name: 'reply.json', mimeType: 'application/json', buffer: fs.readFileSync(await reply.path()) });
      await office.wait(500);
      same('Owner imports the reply from the Dispatch tab', [await office.js(() => S.stockDispatches[0].status), await office.heading()], ['received', 'Dispatch']);
      check('no errors on the till', till.errors.length === 0, till.errors);
    } finally { await till.close(); }
  },

  async 'A renamed product and a new price are sent with the stock'(office) {
    const till = await openTill();
    try {
      await editProduct(office, 'T1', { name: 'Audit Sugar 2kg', price: 130 });
      await editProduct(office, 'T2', { buy: 33 });
      await editProduct(office, 'T3', {});                       // saved without changing anything
      await office.tab('Dispatch');
      same('only real changes are listed', await changeRows(office), [
        { product: 'Audit Milk', what: ['Buying price: 30 → 33'], ticked: false },
        { product: 'Audit Sugar 2kg', what: ['Name: Audit Sugar → Audit Sugar 2kg', 'Selling price: 100 → 130'], ticked: false }]);
      same('the card counts them', await changeCard(office), '2');
      await office.reload();
      await office.tab('Dispatch');
      same('they are still waiting after a restart', (await changeRows(office)).length, 2);
      await adjustStock(office, 'T1', 24);
      await office.tab('Dispatch');
      await office.page.check('#dispatchSelectAll');
      same('Select all ticks stock and changes', [await office.page.innerText('#dispatchSelectedCount'), (await changeRows(office)).every(r => r.ticked)], ['Selected: 1 line(s) · 24 unit(s) · 2 product change(s)', true]);
      const file = await sendOffline(office);
      same('the file carries the stock and both changes', [file.items.map(x => [x.productId, x.quantity]), file.changes.map(x => [x.productId, x.name, x.buy, x.price]).sort()], [[['T1', 24]], [['T1', 'Audit Sugar 2kg', 60, 130], ['T2', 'Audit Milk', 33, 50]]]);
      await office.tab('Dispatch');
      same('what was sent is no longer waiting', [(await changeRows(office)).length, await changeCard(office)], [0, '0']);
      await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
      await till.tab('Dispatch');
      check('the Cashier is not shown the changes list', !(await till.js(() => !!document.querySelector('[data-dispatch-change]'))));
      await receiveOnTill(till, file);
      same('the till shows what will change', await till.js(() => [...document.querySelectorAll('#modal [data-product-change]')].map(d => d.dataset.productChange).sort()), ['T1', 'T2']);
      same('nothing changes before confirming', await till.js(() => [prod('T1').name, prod('T1').price, prod('T1').stock]), ['Audit Sugar', 100, 100]);
      const reply = await confirmReceipt(till);
      same('after confirming, the till has the new details', await till.js(() => [prod('T1').name, prod('T1').buy, prod('T1').price, prod('T1').stock, prod('T2').buy, prod('T2').name]), ['Audit Sugar 2kg', 60, 130, 124, 33, 'Audit Milk']);
      await showReply(office, reply);
      const record = await office.js(() => S.stockDispatches[0]);
      same('the Owner sees it received and updated', [record.status, record.acknowledgement.productChanges.applied], ['received', 2]);
      const history = await office.js(() => document.querySelector('#page').innerText);
      check('the history says what was sent', history.includes('Audit Sugar 2kg: Name Audit Sugar → Audit Sugar 2kg, Selling price 100 → 130') && history.includes('Product details: 2 updated'));
      check('no errors on the till', till.errors.length === 0, till.errors);
    } finally { await till.close(); }
  },

  async 'A price alone can be sent, an edit put back is not a change, and a missing product is reported'(office) {
    const till = await openTill();
    try {
      await editProduct(office, 'T1', { price: 110 });
      await editProduct(office, 'T1', { price: 100 });            // put back
      await office.tab('Dispatch');
      same('an edit put back is not listed', [(await changeRows(office)).length, await changeCard(office)], [0, '0']);
      await editProduct(office, 'T2', { name: 'Audit Milk 1L' });
      await editProduct(office, 'T3', { price: 75 });
      await editProduct(office, 'T3', { price: 80 });             // changed twice: one line, latest price
      await office.tab('Dispatch');
      same('one line per product', (await changeRows(office)).map(r => [r.product, r.what]), [['Audit Bread', ['Selling price: 70 → 80']], ['Audit Milk 1L', ['Name: Audit Milk → Audit Milk 1L']]]);
      await office.page.check('[data-dispatch-change]');
      await office.page.check('[data-dispatch-change] >> nth=1');
      const stockBefore = await office.js(() => [prod('T1').stock, prod('T2').stock, prod('T3').stock]);
      const file = await sendOffline(office);
      same('a dispatch of changes alone has no stock lines and takes no stock', [file.items.length, file.changes.length, await office.js(() => [prod('T1').stock, prod('T2').stock, prod('T3').stock])], [0, 2, stockBefore]);
      await till.js(() => { S.products = S.products.filter(p => p.id !== 'T2'); save(); });
      await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
      await receiveOnTill(till, file);
      check('the till warns about the missing product', await till.js(() => !!document.querySelector('#modal [data-product-change-missing]')));
      const reply = await confirmReceipt(till);
      same('the product it has is updated', await till.js(() => [prod('T3').price, prod('T3').name, !!prod('T2')]), [80, 'Audit Bread', false]);
      await showReply(office, reply);
      const record = await office.js(() => S.stockDispatches[0]);
      same('the Owner is told one was not found', [record.status, record.acknowledgement.productChanges.applied, record.acknowledgement.productChanges.notFound.map(x => x.productId)], ['received-with-discrepancy', 1, ['T2']]);
      check('the history says so', (await office.js(() => document.querySelector('#page').innerText)).includes('1 not found on the till'));
      check('no errors on the till', till.errors.length === 0, till.errors);
    } finally { await till.close(); }
  },

  async 'Send all product names and prices changes only what is different'(office) {
    const till = await openTill();
    try {
      await till.js(() => { prod('T1').price = 90; prod('T2').name = 'Old Milk'; save(); });
      await editProduct(office, 'T3', { price: 71 });             // waiting, and settled by the send-all
      await office.tab('Dispatch');
      const total = await office.js(() => S.products.length);
      const [download] = await Promise.all([office.page.waitForEvent('download'), office.page.click('#page button:has-text("Send all product names and prices")')]);
      const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      same('every product is in the file', [file.items.length, file.changes.length], [0, total]);
      same('the Owner has a short record and nothing is left waiting', await office.js(() => [S.stockDispatches[0].syncAll, S.stockDispatches[0].changes.length, S.stockDispatches[0].changeCount, S.productChanges.length]), [true, 0, total, 0]);
      await staffSignIn(till, 'Cathy', 'cathy', 'Cashier', '1111');
      await till.js(() => { prod('T3').price = 71; save(); });
      await receiveOnTill(till, file);
      same('only the products that differ are shown', await till.js(() => [...document.querySelectorAll('#modal [data-product-change]')].map(d => d.dataset.productChange).sort()), ['T1', 'T2']);
      const reply = await confirmReceipt(till);
      same('the till now matches', await till.js(() => [prod('T1').price, prod('T2').name]), [100, 'Audit Milk']);
      await showReply(office, reply);
      const record = await office.js(() => S.stockDispatches[0]);
      same('acknowledged with the count', [record.status, record.acknowledgement.productChanges.applied], ['received', 2]);
      check('no errors on the till', till.errors.length === 0, till.errors);
    } finally { await till.close(); }
  },

  async 'A product list imported from a file is still there after the app restarts'(till) {
    await till.js(() => { S.activeRole = 'Owner'; });
    const csv = 'barcode,name,category,buying_price,selling_price,stock\n111,Imported Sugar 1kg,Groceries,100,150,12\n222,Imported Milk 500ml,Dairy,45,60,30\n';
    await till.js(async text => { await importPortableBackup({ target: { files: [new File([text], 'old-pos-products.csv')], value: '' } }, 'products'); }, csv);
    await till.wait(600);
    const names = () => till.js(() => { const list = S.products.map(p => p.name + ':' + p.stock).sort(); return list.length > 5 ? ['the built-in list came back: ' + list.length + ' products'] : list; });
    same('the import replaced the list', await names(), ['Imported Milk 500ml:30', 'Imported Sugar 1kg:12']);
    await till.reload();
    same('after a restart the imported list is still there', await names(), ['Imported Milk 500ml:30', 'Imported Sugar 1kg:12']);
    await till.js(() => { for (const key of Object.keys(S)) if (/^productlist\d+ImportVersion$/.test(key)) S[key] = 2; save(); });
    await till.wait(600);
    await till.reload();
    same('a list imported by the earlier version of the app (marker saved as 2) also survives its first restart', await names(), ['Imported Milk 500ml:30', 'Imported Sugar 1kg:12']);
    await till.js(() => { S.sales = S.sales || []; save(); });
    await till.reload();
    same('and on later restarts too', await names(), ['Imported Milk 500ml:30', 'Imported Sugar 1kg:12']);
  },

  async 'Utilities balance the shift but are not an expense and never touch profit'(till) {
    await openShift(till, 0);
    await sell(till, 'T1', 5);                // 500 cash
    await sell(till, 'T2', 6, 'M-Pesa');      // 300
    await recordExpense(till, 'Lunch', 100, 'Cash');
    const figures = () => till.js(() => { render('dashboard'); return [...document.querySelectorAll('#page .metric')].map(m => m.innerText.trim()); });
    const before = await figures();
    check('the dashboard has figures to compare', before.length > 3, before);
    await recordUtility(till, 'KPLC tokens', 200, 'Electricity');
    same('profit and every other dashboard figure are exactly as before', await figures(), before);
    await till.tab('Expenses');
    same('the expense register still holds only the lunch', await till.js(() => [...document.querySelectorAll('#expenseRows tr')].map(tr => tr.innerText.includes('KPLC'))), [false]);
    same('the expense totals are still only the 100 lunch', money(await till.js(() => document.querySelector('#page .cards .metric').innerText)), 100);
    same('the Utilities panel has the 200 on its own', [money(await till.page.innerText('#utilitiesTotal')), await till.js(() => [...document.querySelectorAll('#utilitiesTable tbody tr')].map(tr => [tr.cells[1].innerText, tr.cells[2].innerText, tr.cells[4].innerText]))], [200, [['Electricity', 'KPLC tokens', 'This shift']]]);
    same('it is saved against the open shift and never as an expense', await till.js(() => [S.utilities[0].shiftId === S.shift.id, S.expenses.length, S.utilities[0].amount]), [true, 1, 200]);
    await till.tab('Shifts');
    same('the Shifts tab shows the Expenses and Utilities amounts', [Number(await till.page.inputValue('#shiftExpenseDisplay')), Number(await till.page.inputValue('#shiftUtilitiesDisplay'))], [100, 200]);
    check('the Utilities field sits right next to Expenses', await till.js(() => !!document.getElementById('shiftExpenseDisplay').closest('label').nextElementSibling.querySelector('#shiftUtilitiesDisplay')));
    const live = async (mpesa, cash) => { await till.page.fill('#shiftMpesaCounted', String(mpesa)); await till.page.fill('#shiftCounted', String(cash)); return money(await till.page.inputValue('#shiftVarianceDisplay')); };
    same('300 + 200 cash + 100 expenses + 200 utilities - 800 sales = 0', await live(300, 200), 0);
    same('without the utilities counted it would be 200 short', await live(300, 0), -200);
    await live(300, 200);
    await till.page.click('#page button:has-text("Close Shift")');
    await till.wait(400);
    same('the closed shift keeps the utilities and balances to zero', await till.js(() => { const h = S.shiftHistory[0]; return [h.reconUtilities, h.reconExpenses, h.reconSales, h.variance, /shiftUtilities/.test(h.varianceFormula)]; }), [200, 100, 800, 0, true]);
    same('the history row shows the utilities column', (await historyRows(till))[0].slice(3).map(money), [300, 200, 100, 200, 800, 0]);
    const [download] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#page button:has-text("Export Shift Report")')]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    check('the report file has a Utilities column with the 200', /Expenses.*Utilities.*Shift sales/.test(csv) && /"?300"?,"?200"?,"?100"?,"?200"?,"?800"?,"?0"?/.test(csv), csv.slice(0, 300));
    await till.reload();
    await till.tab('Shifts');
    same('after a restart the closed shift is unchanged', (await historyRows(till))[0].slice(3).map(money), [300, 200, 100, 200, 800, 0]);
    await till.js(() => { S.utilities[0].amount = 999; save(); });
    await till.tab('Shifts');
    same('changing the utility later does not rewrite the closed shift', (await historyRows(till))[0].slice(3).map(money), [300, 200, 100, 200, 800, 0]);
  },

  async 'Utilities belong to the shift they were recorded in, can be edited and deleted, and are checked'(till) {
    const toasts = () => till.toasts();
    await till.tab('Expenses');
    await till.js(() => openUtilityForm());
    await formReady(till);
    check('with no shift open the form says so', /No shift is open/.test(await till.page.innerText('[data-utility-note]')));
    await till.page.fill('#utlDescription', 'Water bill');
    await till.page.fill('#utlAmount', '0');
    await till.page.click('#modal button:has-text("Save Utilities")');
    same('an amount of zero is refused and nothing is saved', [(await toasts()).pop(), await till.js(() => S.utilities.length)], ['Amount must be greater than zero', 0]);
    await till.page.fill('#utlAmount', '-5');
    await till.page.click('#modal button:has-text("Save Utilities")');
    await till.page.fill('#utlDescription', '');
    await till.page.fill('#utlAmount', '40');
    await till.page.click('#modal button:has-text("Save Utilities")');
    same('a negative amount and an empty description are refused too', [(await toasts()).pop(), await till.js(() => S.utilities.length)], ['Enter date, type and description', 0]);
    await till.js(() => closeModal());
    await recordUtility(till, 'Water bill', 40);
    same('recorded with no shift open: kept, but it counts in no shift, and says so', [await till.js(() => [S.utilities[0].shiftId, S.utilities[0].amount]), (await toasts()).pop()], [['', 40], 'Utilities recorded. No shift was open, so it counts in no shift.']);
    await openShift(till, 0);
    same('a new shift starts without it', Number(await till.page.inputValue('#shiftUtilitiesDisplay')), 0);
    await recordUtility(till, 'Internet', 120);
    await till.tab('Shifts');
    same('this shift has only its own 120', Number(await till.page.inputValue('#shiftUtilitiesDisplay')), 120);
    await till.tab('Expenses');
    await till.js(() => openUtilityForm(S.utilities[0].id));
    await formReady(till);
    await till.page.fill('#utlAmount', '150');
    await till.page.click('#modal button:has-text("Save Utilities")');
    await till.wait();
    same('editing changes the amount and keeps the shift', await till.js(() => [S.utilities.length, S.utilities[0].amount, S.utilities[0].shiftId === S.shift.id]), [2, 150, true]);
    await till.tab('Shifts');
    same('the Shifts tab follows the edit', Number(await till.page.inputValue('#shiftUtilitiesDisplay')), 150);
    await till.tab('Expenses');
    await till.js(() => openUtilityForm(S.utilities[1].id));
    await formReady(till);
    await till.page.fill('#utlAmount', '45');
    await till.page.click('#modal button:has-text("Save Utilities")');
    await till.wait();
    same('editing the old no-shift utility does not pull it into the open shift', await till.js(() => [S.utilities[1].amount, S.utilities[1].shiftId]), [45, '']);
    await till.js(() => deleteUtility(S.utilities[1].id));
    await till.wait();
    same('deleting removes it, and only that one', await till.js(() => S.utilities.map(u => u.description)), ['Internet']);
    await closeShift(till, 0, 0);
    await openShift(till, 0);
    same('the next shift starts with none of the last shift\'s utilities', Number(await till.page.inputValue('#shiftUtilitiesDisplay')), 0);
    await till.reload();
    await till.tab('Expenses');
    same('they are still there after a restart', await till.js(() => S.utilities.map(u => [u.description, u.amount])), [['Internet', 150]]);
    await till.js(() => { S.activeRole = 'Cashier'; render('shifts'); });
    same('a cashier sees the Utilities field but not the variance', [await till.js(() => !!document.getElementById('shiftUtilitiesDisplay')), await till.js(() => !!document.getElementById('shiftVarianceDisplay'))], [true, false]);
    await till.js(() => render('expenses'));
    check('a cashier can record utilities on the Expenses tab', await till.js(() => !!document.getElementById('utilitiesPanel') && [...document.querySelectorAll('#page button')].some(b => /Record Utilities/.test(b.innerText))));
  },

  async 'Everyday selling still works'(till) {
    await openShift(till, 0);
    await sell(till, 'T1', 2); await sell(till, 'T2', 1, 'M-Pesa');
    same('two sales saved and stock reduced', await till.js(() => [S.sales.length, prod('T1').stock, prod('T2').stock]), [2, 98, 99]);
    await till.js(() => { add('T3'); holdSale(); });
    await till.tab('Held Sales');
    await till.page.click('#page button:has-text("Resume sale")');
    await till.page.click('#modal button:has-text("Yes, resume sale")');
    await till.wait();
    same('held sale returns to Current Sale', await till.js(() => [S.held.length, S.cart.length]), [0, 1]);
    await till.js(() => completeSale());
    await till.tab('Sales History');
    same('sales history lists today', await till.js(() => document.querySelectorAll('#salesRows tr').length), 3);
    for (const title of ['New Sale', 'Held Sales', 'Sales History', 'Products', 'Stock', 'Dispatch', 'Supplier', 'Expenses', 'Shifts', 'Settings']) {
      await till.tab(title);
      check('screen loads: ' + title, !(await till.js(() => document.querySelector('#page').innerText.includes('This section could not load'))));
    }
    await till.reload();
    same('data still there after restart', await till.js(() => [S.sales.length, S.shift.open]), [3, true]);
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
