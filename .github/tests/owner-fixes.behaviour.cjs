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

// ---------- tests ----------
const tests = {
  async 'Variance = M-Pesa received + expected cash + expenses - today\'s sales'(till) {
    // A sale from yesterday must never be part of today's sales.
    await till.js(() => { const t = Date.now() - 86400000; S.sales.push({ id: t, timestamp: t, receipt: 'OLD-1', date: new Date(t).toLocaleString(), payment: 'Cash', total: 9999, items: [], shiftId: 'SH-OLD' }); save(); });
    // An earlier shift today: its sales are added into today's sales.
    await openShift(till, 0);
    await sell(till, 'T2', 2);               // 100 cash
    await closeShift(till, 0, 100);
    same('first shift of the day, exact money, variance 0', await till.js(() => S.shiftHistory[0].variance), 0);
    await cashOut(till, 'Paid from the closed shift money', 10); // not an expense of today's drawer
    await openShift(till, 1000);             // the float must not enter the sum
    await sell(till, 'T1', 5);               // 500 cash
    await sell(till, 'T2', 6, 'M-Pesa');     // 300
    await sell(till, 'T2', 1, 'Card');       // 50, then returned
    await till.js(() => { S.sales[0].returnedValue = 50; save(); });
    await recordExpense(till, 'Lunch', 200, 'Cash');
    await recordExpense(till, 'Airtime paid by phone', 70, 'M-Pesa'); // not cash
    await cashOut(till, 'Transport from the drawer', 40);
    await till.tab('Shifts');
    same('before typing, no made-up variance is shown', await till.page.inputValue('#shiftVarianceDisplay'), 'Enter M-Pesa received and expected cash');
    same('expenses filled in (200 lunch + 40 cash-out)', Number(await till.page.inputValue('#shiftExpenseDisplay')), 240);
    same("today's sales filled in (100 + 500 + 300)", Number(await till.page.inputValue('#shiftTodaySales')), 900);
    await till.page.fill('#shiftMpesaCounted', '300');
    same('one box typed: still waiting for the other', await till.page.inputValue('#shiftVarianceDisplay'), 'Enter M-Pesa received and expected cash');
    await till.page.fill('#shiftCounted', '460');
    same('live variance 300 + 460 + 240 - 900', money(await till.page.inputValue('#shiftVarianceDisplay')), 100);
    same('only one variance box on screen', await till.js(() => !!document.getElementById('shiftMpesaVarianceDisplay')), false);
    await till.page.click('#page button:has-text("Close Shift")');
    await till.wait(400);
    const saved = await till.js(() => { const h = S.shiftHistory[0]; return [h.mpesaCounted, h.expectedCash, h.reconExpenses, h.reconSales, h.variance]; });
    same('saved closed shift', saved, [300, 460, 240, 900, 100]);
    const head = await till.js(() => [...document.querySelectorAll('#shiftHistoryTable thead th')].map(th => th.innerText.trim().toLowerCase()));
    same('history columns follow the sum', head, ['cashier', 'opened', 'closed', "this shift's sales", 'm-pesa received', 'expected cash', 'expenses', "today's sales", 'variance']);
    for (const row of await historyRows(till)) {
      const [m, c, e, s, v] = row.slice(4).map(money);
      same(`history row adds up: ${m} + ${c} + ${e} - ${s} = ${v}`, m + c + e - s, v);
    }
    const [download] = await Promise.all([till.page.waitForEvent('download'), till.page.click('#page button:has-text("Export Shift Report")')]);
    const csv = fs.readFileSync(await download.path(), 'utf8');
    check('report file has the same columns and figures', /M-Pesa received.*Expected cash.*Expenses.*Today's sales.*Variance/.test(csv) && /"?300"?,"?460"?,"?240"?,"?900"?,"?100"?/.test(csv), csv.slice(0, 400));
    await till.reload();
    await till.tab('Shifts');
    same('closed shift unchanged after restart', money((await historyRows(till))[0][8]), 100);
    await sell(till, 'T1', 1).catch(() => {});
    await till.tab('Shifts');
    same('later sales do not change a closed shift', money((await historyRows(till))[0][8]), 100);
  },

  async 'Variance: shortage, decimals, and a shift closed before this update'(till) {
    await openShift(till, 0);
    await till.js(() => { prod('T2').price = 33.35; });
    await sell(till, 'T2', 3);               // 100.05
    await closeShift(till, 0.1, 49.95);
    same('shortage with cents is exact', await till.js(() => S.shiftHistory[0].variance), -50);
    await till.js(() => { S.shiftHistory.push({ cashier: 'Earlier', opened: 'a', closed: 'b', netSales: 500, mpesaCounted: 100, expectedCash: 400, countedCash: 400, cashExpenses: 20, variance: 20 }); save(); });
    await till.tab('Shifts');
    const old = (await historyRows(till))[1];
    check('older closed shift is labelled and its saved figure is kept', /shift sales only/i.test(old[7]) && money(old[8]) === 20, old);
    same('closed-shift cash available is calculated as before', await till.js(() => closedShiftCashAvailable()), 49.95 + 400 + 20);
  },

  async 'Today\'s sales adds up every shift of the day and each shift shows its own total'(till) {
    // A shift from yesterday must not be part of today.
    await till.js(() => { const t = Date.now() - 86400000; S.shiftHistory.push({ id: 'SH-Y', open: false, cashier: 'Yesterday', opened: 'y', closed: 'y', openedAt: t, closedAt: t + 3600000, netSales: 9999, cashSales: 9999, mpesaSales: 0, transactionCount: 4, mpesaCounted: 0, expectedCash: 0, countedCash: 0, reconExpenses: 0, reconSales: 9999, variance: -9999 }); save(); });
    await openShift(till, 0);
    await sell(till, 'T2', 2);                // shift 1: 100 cash
    await closeShift(till, 0, 100);
    await openShift(till, 500);
    await sell(till, 'T1', 5);                // shift 2: 500 cash
    await sell(till, 'T2', 6, 'M-Pesa');      //          300 M-Pesa
    await sell(till, 'T2', 1, 'Card');        //          50 card
    await till.tab('Shifts');
    let rows = await dayTable(till);
    same('both shifts listed in order, each with its own total', rows.slice(0, 2).map(r => [r[0], money(r[8])]), [['Shift 1', 100], ['Shift 2', 850]]);
    same("each shift's cash, M-Pesa and other", rows.slice(0, 2).map(r => [money(r[5]), money(r[6]), money(r[7])]), [[100, 0, 0], [500, 300, 50]]);
    same('transactions per shift', rows.slice(0, 2).map(r => Number(r[4])), [1, 3]);
    same('the open shift is marked in progress', rows[1][3], 'In progress');
    check("last row is today's sales, the two shifts added together (yesterday left out)", /today's sales/i.test(rows.at(-1)[0]) && money(rows.at(-1).at(-1)) === 950, rows.at(-1));
    same("the variance box uses that same figure", Number(await till.page.inputValue('#shiftTodaySales')), 950);
    await till.page.fill('#shiftMpesaCounted', '300');
    await till.page.fill('#shiftCounted', '600');
    same('live variance 300 + 600 + 0 - 950', money(await till.page.inputValue('#shiftVarianceDisplay')), -50);
    await till.page.click('#page button:has-text("Close Shift")');
    await till.wait(400);
    same('saved: shift total and day total', await till.js(() => [S.shiftHistory[0].netSales, S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [850, 950, -50]);
    same('history row shows both totals', (await historyRows(till))[0].slice(3).map(money), [850, 300, 600, 0, 950, -50]);
    for (const row of await historyRows(till)) {
      const [m, c, e, s, v] = row.slice(4).map(money);
      same(`history row adds up: ${m} + ${c} + ${e} - ${s} = ${v}`, m + c + e - s, v);
    }
    // A third shift joins the same day.
    await openShift(till, 0);
    await sell(till, 'T1', 1);                // 100 cash
    await till.tab('Shifts');
    rows = await dayTable(till);
    same('three shifts, the closed ones keep their totals', rows.slice(0, 3).map(r => [r[0], money(r[8])]), [['Shift 1', 100], ['Shift 2', 850], ['Shift 3', 100]]);
    same('day total now 1,050', [money(rows.at(-1).at(-1)), Number(await till.page.inputValue('#shiftTodaySales'))], [1050, 1050]);
    await closeShift(till, 0, 100);
    same('third shift is checked against the whole day', await till.js(() => [S.shiftHistory[0].netSales, S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [100, 1050, -950]);
    // No shift open, and a sale that belongs to no shift.
    await till.js(() => { S.requireShift = false; save(); });
    await sell(till, 'T2', 1);                // 50
    await till.tab('Shifts');
    rows = await dayTable(till);
    check('sales in no shift get their own row so the list still adds up', rows.some(r => /not linked to any shift/i.test(r[0]) && money(r.at(-1)) === 50), rows);
    same('and the day total includes them', money(rows.at(-1).at(-1)), 1100);
    same('table rows add up to the day total', rows.slice(0, -1).reduce((n, r) => n + money(r.at(-1)), 0), 1100);
    await till.reload();
    await till.tab('Shifts');
    same('same table after restart', money((await dayTable(till)).at(-1).at(-1)), 1100);
  },

  async 'Variance counts a sale made today outside any shift'(till) {
    await till.js(() => { S.requireShift = false; });
    await sell(till, 'T1', 1);               // 100, sold before a shift was opened
    await openShift(till, 0);
    await sell(till, 'T2', 1);               // 50
    await closeShift(till, 0, 150);
    same("today's sales includes it", await till.js(() => [S.shiftHistory[0].reconSales, S.shiftHistory[0].variance]), [150, 0]);
  },

  async 'Variance for a shift that is closed after midnight'(till) {
    await till.js(() => {
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      const sale = (at, total, shiftId) => S.sales.push({ id: at, timestamp: at, receipt: 'R' + at, date: new Date(at).toLocaleString(), payment: 'Cash', total, items: [], shiftId });
      const m = midnight.getTime();
      sale(m - 14 * 3600000, 40, 'SH-EARLIER'); sale(m - 3600000, 100, 'SH-NIGHT'); sale(m + 60000, 200, 'SH-NIGHT'); sale(m + 120000, 7000, null);
      const y = new Date(m - 3600000), key = y.getFullYear() + '-' + String(y.getMonth() + 1).padStart(2, '0') + '-' + String(y.getDate()).padStart(2, '0');
      S.expenses.push({ id: 'E-N', date: key, payment: 'Cash', amount: 30, description: 'x', category: 'Other', shiftId: '' });
      S.shift = { id: 'SH-NIGHT', open: true, cashier: 'Owner', opened: 'last night', openedAt: m - 2 * 3600000, openingFloat: 0 }; save();
    });
    await till.tab('Shifts');
    same('opening day sales plus this shift after midnight', Number(await till.page.inputValue('#shiftTodaySales')), 340);
    same('opening day expense kept', Number(await till.page.inputValue('#shiftExpenseDisplay')), 30);
    same('by-shift table agrees with the variance box', money((await dayTable(till)).at(-1).at(-1)), 340);
    check('screen explains which day is used', (await till.js(() => document.querySelector('#page').innerText)).includes('This shift was opened on'));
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
    same('menu', await till.menu(), ['Products', 'Stock', 'Dispatch']);
    same('opens on Dispatch', await till.heading(), 'Dispatch');
    check('no sales checkout', !(await till.js(() => !!document.querySelector('.sale .complete'))));
    check('no sale scan box', !(await till.page.isVisible('#scan')));
    same('does not become the shift cashier', await till.js(() => S.shift.cashier), cashierBefore);
    await till.js(() => render('sale'));
    same('sale screen stays blocked', await till.heading(), 'Dispatch');
    await till.reload();
    same('after restart still on Dispatch', [await till.heading(), await till.menu()], ['Dispatch', ['Products', 'Stock', 'Dispatch']]);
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
    await staffSignIn(till, 'Sam Stock', 'sam', 'Stock Controller', '2468');
    await adjustStock(till, 'T1', 7);  await age(till, 'T1', 25 * 60);   // too old
    await adjustStock(till, 'T1', 24); await age(till, 'T1', 10);
    await adjustStock(till, 'T2', 36); await age(till, 'T2', 45);
    await adjustStock(till, 'T3', 12); await age(till, 'T3', 90);
    await adjustStock(till, 'T2', 5);  await age(till, 'T2', 200);
    await adjustStock(till, 'T1', 9);  await age(till, 'T1', 600);
    await adjustStock(till, 'T3', 50, 'Stocktake correction');          // a correction is not new stock
    same('stock records name who made them', await till.js(() => S.stockAdjustments[0].by), 'Sam Stock');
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
