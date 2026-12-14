// Behaviour tests for the motion layer (page, card, dialog, message and cart animations). They drive the patched app in a
// real browser and check that the animations play when something really changed, never replay when the same page is only
// drawn again, never leave anything hidden or moved, and stay off for people who asked for reduced motion and when printing.
//
//   node .github/tests/motion.behaviour.cjs path/to/dist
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
  { id: 'M1', barcode: 'M1', name: 'Motion Sugar', cat: 'Grocery', buy: 60, price: 100, stock: 100, reorder: 0 },
  { id: 'M2', barcode: 'M2', name: 'Motion Rice', cat: 'Grocery', buy: 80, price: 150, stock: 100, reorder: 0 },
];
async function setup(till) {
  await till.js(p => { S.products.unshift(...p); S.cart = []; S.cartReference = null; S.sales = []; save(); render('sale'); }, PRODUCTS);
  await till.wait(1500);
}
const risingCount = till => till.js(() => [...document.getElementById('page').children].filter(el => el.getAnimations().some(a => a.effect && a.effect.getKeyframes().some(k => String(k.transform || '').includes('translateY')))).length);
const settled = till => till.js(() => [...document.getElementById('page').querySelectorAll(':scope > *, :scope > .cards > *, :scope > .dash-metrics > *')].map(el => { const c = getComputedStyle(el); return [c.opacity, c.transform]; }).filter(([o, t]) => o !== '1' || t !== 'none'));
const flashedRows = till => till.js(() => [...document.querySelectorAll('.sale-table tbody tr')].map(tr => [...tr.querySelectorAll('td')].some(td => td.getAnimations().some(a => a.effect.getKeyframes().some(k => k.backgroundColor)))));
const bumping = till => till.js(() => document.querySelector('.totalbox .big').getAnimations().some(a => a.effect.getKeyframes().some(k => String(k.transform || '').includes('scale(1.09)'))));

const tests = {
  async 'Moving to another page plays the entrance once; drawing the same page again does not'(till) {
    await setup(till);
    const start = await till.js(() => { render('products'); const first = document.getElementById('page').children[0], c = getComputedStyle(first); return { blocks: document.getElementById('page').children.length, opacity: c.opacity }; });
    check('a new page starts hidden and its blocks are all animated', start.opacity === '0' && (await risingCount(till)) === start.blocks, start);
    await till.wait(1500);
    same('after a moment nothing is left hidden or moved', await settled(till), []);
    same('drawing the same page again does not replay it', await till.js(() => { render('products'); return [...document.getElementById('page').children].filter(el => el.getAnimations().some(a => a.effect && a.effect.getKeyframes().some(k => String(k.transform || '').includes('translateY')))).length; }), 0);
    await till.js(() => { render('stock'); render('held'); render('sales'); render('settings'); render('products'); render('sale'); });
    await till.wait(1500);
    same('even after switching pages very quickly, the final page ends fully visible and in place', await settled(till), []);
    check('the page still works: the sale screen has its search field and Complete Sale button', await till.js(() => !!document.querySelector('.complete') && !!document.getElementById('received')));
  },

  async 'Dashboard cards pop in one after another'(till) {
    await setup(till);
    const delays = await till.js(() => { render('dashboard'); return [...document.querySelectorAll('.dash-metrics > *')].map(el => { const a = el.getAnimations().find(x => x.effect.getKeyframes().some(k => String(k.transform || '').includes('scale'))); return a ? a.effect.getTiming().delay : null; }); });
    check('every card has its own pop-in, each a little later than the one before', delays.length >= 4 && delays.every((d, i) => d !== null && (i === 0 || d > delays[i - 1])), delays);
    await till.wait(1600);
    same('and all of them end fully visible and in place', await settled(till), []);
    check('the Sales Trend card is still there with its period dropdown and chart', await till.js(() => !!document.querySelector('#dashTrend') && !!document.querySelector('#dashTrendChart svg')));
  },

  async 'Adding to the cart highlights only the line that changed and bumps the total'(till) {
    await setup(till);
    same('nothing is highlighted before anything happens (an empty cart shows one placeholder row)', [await till.js(() => S.cart.length), await flashedRows(till)], [0, [false]]);
    await till.js(() => add('M1'));
    same('the first item added is highlighted', await flashedRows(till), [true]);
    check('and the total bumps', await bumping(till));
    await till.wait(1300);
    await till.js(() => add('M2'));
    same('a second item: the new line (shown first) is highlighted and the first line is left alone', await flashedRows(till), [true, false]);
    await till.wait(1300);
    await till.js(() => changeQty('M1', 1));
    same('changing a quantity highlights just that line', await flashedRows(till), [false, true]);
    check('and the total bumps again', await bumping(till));
    await till.wait(1300);
    await till.js(() => render('sale'));
    same('drawing the cart again with nothing changed highlights nothing and does not bump', [await flashedRows(till), await bumping(till)], [[false, false], false]);
    same('the cart itself is exactly as it was (two lines, quantities 1 and 2, total 350)', await till.js(() => [S.cart.map(x => x.id + ':' + x.qty).join(','), total()]), ['M1:2,M2:1', 350]);
    await till.js(() => { render('products'); render('sale'); });
    same('coming back to the sale screen with items in the cart does not highlight them', await flashedRows(till), [false, false]);
  },

  async 'Dialogs and messages spring in, buttons respond, and fields glow when you type in them'(till) {
    await setup(till);
    const m = await till.js(() => { openStockAdjustment(); const modal = document.getElementById('modal'), box = modal.querySelector('.modalbox'); return [getComputedStyle(modal).animationName, getComputedStyle(box).animationName, getComputedStyle(box).animationDuration]; });
    same('a dialog fades its backdrop in and its box springs up', m, ['nmBackdrop', 'nmModal', '0.3s']);
    await till.js(() => closeModal());
    same('a message slides in', await till.js(() => { toast('Hello'); return getComputedStyle(document.getElementById('toast')).animationName; }), 'nmToast');
    const nav = await till.js(() => { const b = document.querySelector('.nav button'); return getComputedStyle(b).transitionProperty; });
    check('menu items change smoothly', /transform/.test(nav) && /background-color/.test(nav), nav);
    await till.page.focus('#received');
    await till.wait(300);
    check('a field you are typing in glows green', await till.js(() => getComputedStyle(document.getElementById('received')).boxShadow.includes('rgba(7, 148, 85, 0.16)')));
    await till.page.hover('.complete');
    await till.wait(300);
    check('the Complete Sale button lifts when pointed at', await till.js(() => getComputedStyle(document.querySelector('.complete')).transform !== 'none'));
    check('and the button is still the same button: green, full width, same label', await till.js(() => { const b = document.querySelector('.complete'); return b.innerText.includes('Complete Sale') && getComputedStyle(b).backgroundColor === 'rgb(7, 148, 85)'; }));
  },

  async 'For people whose computer asks for reduced motion, nothing animates'(till) {
    await setup(till);
    await till.page.emulateMedia({ reducedMotion: 'reduce' });
    await till.js(() => { render('products'); });
    same('a new page just appears', await risingCount(till), 0);
    await till.js(() => { render('sale'); add('M1'); });
    same('an added item is not highlighted and the total does not bump', [await flashedRows(till), await bumping(till)], [[false], false]);
    same('dialogs and messages do not animate', await till.js(() => { openStockAdjustment(); toast('Hi'); return [getComputedStyle(document.querySelector('#modal .modalbox')).animationName, getComputedStyle(document.getElementById('toast')).animationName]; }), ['none', 'none']);
    await till.js(() => closeModal());
    same('and everything is fully visible straight away', await settled(till), []);
    await till.page.emulateMedia({ reducedMotion: 'no-preference' });
  },

  async 'Printing a receipt is not animated or changed'(till) {
    await setup(till);
    await till.js(() => openStockAdjustment());
    await till.page.emulateMedia({ media: 'print' });
    const printed = await till.js(() => { const box = document.querySelector('#modal .modalbox'), c = getComputedStyle(box); return { animation: c.animationName, transition: getComputedStyle(document.querySelector('.complete') || box).transitionDuration }; });
    check('when printing there is no animation and no transition', printed.animation === 'none' && /^0s(, 0s)*$/.test(printed.transition), printed);
    await till.page.emulateMedia({ media: 'screen' });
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
  console.log(`\n${passes} checks passed, ${failures} failed.  (motion layer; made-up data)`);
  process.exit(failures ? 1 : 0);
})();
