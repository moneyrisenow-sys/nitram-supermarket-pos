// Behaviour tests for the Dashboard Sales Trend chart. They drive the patched app in a real browser, in the Nairobi
// time zone, with the clock fixed at Wednesday 9 December 2026, 14:30, and made-up sales spread over a year.
//
//   node .github/tests/dashboard.behaviour.cjs path/to/dist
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

// Made-up sales. Values are what the Dashboard counts: the total minus anything returned.
const sale = (receipt, when, total, extra = {}) => Object.assign({ receipt, timestamp: at(when), date: when, items: [{ id: 'T1', name: 'Test item', qty: 1, price: total }], payment: 'Cash', total }, extra);
const SALES = [
  sale('S01', '2026-12-09T09:15:00+03:00', 1000),
  sale('S02', '2026-12-09T09:45:00+03:00', 500, { returnedValue: 100 }),   // counts 400
  sale('S03', '2026-12-09T13:05:00+03:00', 250),
  sale('S04', '2026-12-08T10:00:00+03:00', 800),
  sale('S05', '2026-12-06T18:00:00+03:00', 300),
  sale('S06', '2026-12-06T20:00:00+03:00', 200),
  sale('S07', '2026-11-30T12:00:00+03:00', 700),
  sale('S08', '2026-11-20T12:00:00+03:00', 900),
  sale('S09', '2026-10-25T12:00:00+03:00', 1200),
  sale('S10', '2026-07-15T12:00:00+03:00', 5000),
  sale('S11', '2025-12-20T12:00:00+03:00', 2000),
  // damaged records: neither may turn anything into NaN or break the screen
  Object.assign(sale('BAD1', '2026-12-09T10:00:00+03:00', 0), { total: 'abc' }),
  { receipt: 'BAD2', date: 'not a date', total: 100, items: [], payment: 'Cash' },
];

async function showDashboard(till, sales, mode) {
  await till.js(([list, m]) => { S.sales = list; window.dashRange = 'today'; window.dashTrend = m; save(); render('dashboard'); }, [sales, mode || null]);
  await till.page.waitForSelector('#dashTrendChart svg');
}
const bars = till => till.js(() => [...document.querySelectorAll('#dashTrendChart .trend-pt')].map(r => [Number(r.dataset.v), Number(r.dataset.n)]));
const figures = till => till.js(() => ({ total: document.getElementById('trendTotal').innerText, avg: document.getElementById('trendAvg').innerText, best: document.getElementById('trendBest').innerText, change: document.getElementById('trendChange').innerText }));
const money = (till, v) => till.js(x => money(x), v);
const pick = async (till, mode) => { await till.page.selectOption('#dashTrend', mode); await till.page.waitForFunction(m => document.getElementById('dashTrend').value === m, mode); await till.page.waitForSelector('#dashTrendChart svg'); };

const tests = {
  async 'The card has a real chart and a dropdown with every period'(till) {
    await showDashboard(till, SALES);
    const options = await till.js(() => [...document.querySelectorAll('#dashTrend option')].map(o => [o.value, o.textContent]));
    same('the dropdown offers today, yesterday, 7, 14 and 30 days, this month, 12 weeks, this year and 12 months', options.map(o => o[0]), ['today', 'yesterday', '7d', '14d', '30d', 'month', '12w', 'year', '12m']);
    same('and starts on the last 7 days', await till.js(() => document.getElementById('dashTrend').value), '7d');
    check('the old fixed "Last 7 Days" line is gone', !(await till.js(() => document.querySelector('#page').innerText)).includes('Sales Trend (Last 7 Days)'));
    const drawing = await till.js(() => { const svg = document.querySelector('#dashTrendChart svg'); return { points: svg.querySelectorAll('.trend-pt').length, line: svg.querySelectorAll('path.trend-line').length, area: svg.querySelectorAll('path.trend-area').length, bars: svg.querySelectorAll('.trend-bar, rect.bar').length, ticks: svg.querySelectorAll('line').length, label: svg.getAttribute('aria-label'), role: svg.getAttribute('role') }; });
    check('it draws a line with seven points, the area under it, a scale and an accessible description (no bars)', drawing.points === 7 && drawing.line === 1 && drawing.area === 1 && drawing.bars === 0 && drawing.ticks >= 5 && drawing.role === 'img' && /Sales trend, Last 7 days \(daily\): total KES/.test(drawing.label), drawing);
    const page = await till.js(() => document.querySelector('#page').innerText);
    check('the other Dashboard cards are still there', ['Report period', 'Top Selling Products', 'Payment Methods', 'Recent Sales', 'Low Stock Products', 'Quick Actions'].every(h => page.includes(h)), page.slice(0, 300));
  },

  async 'Last 7 days: each day is a point on the line, the heights are in proportion, and the figures add up'(till) {
    await showDashboard(till, SALES);
    same('seven days ending today, with the sales on the right days (the return is taken off)', await bars(till), [[0, 0], [0, 0], [0, 0], [500, 2], [0, 0], [800, 1], [1650, 3]]);
    // height above the baseline (y = 206) is read from each point's own position, so the animation cannot disturb it
    const heights = await till.js(() => [...document.querySelectorAll('#dashTrendChart .trend-pt')].map(r => 206 - Number(r.getAttribute('cy'))));
    close('the highest point is 1650 of a 2000 scale', heights[6], 1650 / 2000 * 188, 0.05);
    close('the 800 point is in proportion to the 1650 one', heights[5] / heights[6], 800 / 1650, 0.01);
    close('a day with no sales sits on the baseline', heights[0], 0, 0.01);
    const f = await figures(till);
    same('total, average, best day and the comparison', [f.total, f.avg, f.best.includes('9 Dec') && f.best.includes(await money(till, 1650)), f.change], [await money(till, 2950), await money(till, 421.43), true, '+321.4% vs the previous 7 days']);
    const tip = await till.js(() => [...document.querySelectorAll('#dashTrendChart g title')].map(t => t.textContent));
    check('every point has a tooltip with the day, the amount and the number of sales', tip.length === 7 && tip[6].includes('9 Dec') && tip[6].includes(`${'KES'}`) && tip[6].endsWith('· 3 sales') && tip[5].endsWith('· 1 sale') && tip[0].endsWith('· 0 sales'), tip);
    const labels = await till.js(() => [...document.querySelectorAll('#dashTrendChart svg text')].map(t => t.textContent));
    check('values sit above the points (1650 shown as 1.7K) and dates under them', labels.includes('1.7K') && labels.includes('800') && labels.includes('500') && labels.includes('3 Dec') && labels.includes('9 Dec'), labels);
    check('an average line is drawn', labels.some(t => t.startsWith('average ')));
  },

  async 'Every period gives the right points, total and comparison'(till) {
    await showDashboard(till, SALES);
    const expect = async (mode, columns, nonZero, total, change, label) => {
      await pick(till, mode);
      const b = await bars(till), f = await figures(till);
      same(label + ': number of points', b.length, columns);
      same(label + ': the points that hold sales', b.map(([v], i) => [i, v]).filter(([, v]) => v > 0), nonZero);
      same(label + ': total and comparison', [f.total, f.change], [await money(till, total), change]);
    };
    await expect('today', 24, [[9, 1400], [13, 250]], 1650, '+106.3% vs yesterday so far', 'today by hour');
    await expect('yesterday', 24, [[10, 800]], 800, 'No earlier sales to compare with', 'yesterday by hour');
    await expect('7d', 7, [[3, 500], [5, 800], [6, 1650]], 2950, '+321.4% vs the previous 7 days', '7 days');
    await expect('14d', 14, [[4, 700], [10, 500], [12, 800], [13, 1650]], 3650, '+305.6% vs the previous 14 days', '14 days');
    await expect('30d', 30, [[10, 900], [20, 700], [26, 500], [28, 800], [29, 1650]], 4550, '+279.2% vs the previous 30 days', '30 days');
    await expect('month', 9, [[5, 500], [7, 800], [8, 1650]], 2950, 'No earlier sales to compare with', 'this month (1 to 9 December)');
    await expect('12w', 12, [[4, 1200], [8, 900], [10, 1200], [11, 2450]], 5750, '+15.0% vs the 12 weeks before', '12 weeks');
    await expect('year', 12, [[6, 5000], [9, 1200], [10, 1600], [11, 2950]], 10750, 'No earlier sales to compare with', 'this year by month');
    await expect('12m', 12, [[6, 5000], [9, 1200], [10, 1600], [11, 2950]], 10750, '+437.5% vs the 12 months before', 'last 12 months');
    const f = await figures(till);
    same('the monthly average counts the months so far, and the best month is named', [f.avg, f.best.includes('July 2026')], [await money(till, 895.83), true]);
    await pick(till, 'today');
    const g = await figures(till);
    same('today by hour: the average counts only the hours so far (15), and the best hour is named', [g.avg, g.best.startsWith('09:00 to 10:00')], [await money(till, 110), true]);
    await pick(till, '12w');
    check('weekly points are named by the Monday they start on', (await till.js(() => [...document.querySelectorAll('#dashTrendChart g title')].map(t => t.textContent)))[11].startsWith('Week of 7 Dec'));
  },

  async 'With no sales the chart still shows its scale and says so, and damaged records never make NaN'(till) {
    await showDashboard(till, [], '30d');
    same('thirty empty points on the baseline', (await bars(till)).every(([v, n]) => v === 0 && n === 0) && (await bars(till)).length === 30, true);
    const text = await till.js(() => document.getElementById('dashTrendChart').innerText + document.getElementById('dashTrendChart').innerHTML);
    check('it says there are no sales in this period', text.includes('No sales in this period'));
    check('the scale and dates are still drawn', text.includes('250') && text.includes('1K'));
    same('the figures are zero, not blank', [(await figures(till)).total, (await figures(till)).best], [await money(till, 0), '—']);
    await showDashboard(till, SALES, '7d');
    const html = await till.js(() => document.getElementById('dashTrendChart').innerHTML + document.querySelector('.trend-foot').innerText);
    check('the damaged records (a total of "abc", a date that is not a date) leave no NaN, undefined or Infinity', !/NaN|undefined|Infinity/.test(html), html.match(/.{0,40}(NaN|undefined|Infinity).{0,40}/));
    same('and the totals are the same as without them', (await figures(till)).total, await money(till, 2950));
  },

  async 'The choice is remembered, and the Report period at the top is independent'(till) {
    await showDashboard(till, SALES);
    const metrics = () => till.js(() => document.querySelector('.dash-metrics').innerText);
    const before = await metrics();
    await pick(till, '30d');
    same('choosing a period for the chart leaves the Report period and the cards unchanged', [await till.js(() => document.getElementById('dashRange').value), await metrics()], ['today', before]);
    await till.tab('Products');
    // Opening the Dashboard from the menu asks for the Owner PIN (existing behaviour, not part of the chart), so it is reopened directly here.
    await till.js(() => render('dashboard'));
    await till.page.waitForSelector('#dashTrend');
    same('the choice is still 30 days after visiting another page', [await till.js(() => document.getElementById('dashTrend').value), (await bars(till)).length], ['30d', 30]);
    await till.page.selectOption('#dashRange', '7days');
    await till.page.waitForFunction(() => document.getElementById('dashRange').value === '7days');
    same('changing the Report period keeps the chart on 30 days', await till.js(() => document.getElementById('dashTrend').value), '30d');
    check('and the cards follow the Report period as before', (await metrics()) !== before);
    await till.js(() => { window.dashTrend = 'nonsense'; render('dashboard'); });
    same('an unknown saved choice falls back to the last 7 days', [await till.js(() => document.getElementById('dashTrend').value), (await bars(till)).length], ['7d', 7]);
  },

  async 'The graph is one line that draws itself, and stays still for people who asked for less motion'(till) {
    await showDashboard(till, SALES);
    const g = await till.js(() => {
      const svg = document.querySelector('#dashTrendChart svg'), line = svg.querySelector('path.trend-line'), pts = [...svg.querySelectorAll('.trend-pt')], cs = el => getComputedStyle(el);
      return { d: line.getAttribute('d'), xs: pts.map(p => Number(p.getAttribute('cx'))), ys: pts.map(p => Number(p.getAttribute('cy'))), delays: pts.map(p => parseFloat(cs(p).animationDelay)),
        line: { name: cs(line).animationName, dur: cs(line).animationDuration, stroke: cs(line).stroke, fill: cs(line).fill }, area: cs(svg.querySelector('path.trend-area')).animationName, pop: cs(pts[6]).animationName };
    });
    const nums = (g.d.match(/-?\d+(\.\d+)?/g) || []).map(Number), vertices = [];
    for (let i = 0; i < nums.length; i += 2) vertices.push([nums[i], nums[i + 1]]);
    check('the line is a single path of seven straight segments joined end to end', /^M[^M]*$/.test(g.d) && (g.d.match(/L/g) || []).length === 6 && vertices.length === 7, g.d);
    check('the line passes through every point', vertices.every(([x, y], i) => Math.abs(x - g.xs[i]) < 0.02 && Math.abs(y - g.ys[i]) < 0.02), [vertices, g.xs, g.ys]);
    const gaps = g.xs.slice(1).map((x, i) => x - g.xs[i]);
    check('the points are evenly spaced from left to right', gaps.every(d => d > 0 && Math.abs(d - gaps[0]) < 0.05), gaps);
    check('every point is inside the plot, never above the top or below the baseline', g.ys.every(y => y >= 18 && y <= 206.01), g.ys);
    check('the line is green and unfilled, drawn in over one second', g.line.stroke === 'rgb(7, 148, 85)' && g.line.fill === 'none' && g.line.name === 'trendDraw' && g.line.dur === '1s', g.line);
    check('the area is revealed with it and the dots pop in', g.area === 'trendWipe' && g.pop === 'trendPop', [g.area, g.pop]);
    check('the dots appear in order along the line', g.delays.every((d, i) => i === 0 || d > g.delays[i - 1]), g.delays);
    await till.wait(1700);
    const done = await till.js(() => { const svg = document.querySelector('#dashTrendChart svg'); return { offset: getComputedStyle(svg.querySelector('path.trend-line')).strokeDashoffset, last: getComputedStyle(svg.querySelectorAll('.trend-pt')[6]).opacity, area: getComputedStyle(svg.querySelector('path.trend-area')).clipPath }; });
    check('when the animation has finished the whole line, every dot and the whole area are showing', parseFloat(done.offset) === 0 && done.last === '1' && (done.area === 'inset(0px)' || done.area === 'inset(0px 0px 0px 0px)' || done.area === 'none'), done);
    await till.page.hover('#dashTrendChart .trend-g >> nth=6');
    await till.wait(400);
    const hover = await till.js(() => ({ t: getComputedStyle(document.querySelectorAll('#dashTrendChart .trend-pt')[6]).transform, guide: getComputedStyle(document.querySelectorAll('#dashTrendChart .trend-guide')[6]).opacity }));
    check('pointing at a day enlarges its dot and shows a guide line', /matrix\(1\.4/.test(hover.t) && Number(hover.guide) > 0.9, hover);
    const chartMotion = () => till.js(() => { render('dashboard'); const svg = document.querySelector('#dashTrendChart svg'); return [getComputedStyle(svg.querySelector('path.trend-line')).animationName, getComputedStyle(svg.querySelector('path.trend-area')).animationName, getComputedStyle(svg.querySelectorAll('.trend-pt')[3]).animationName]; });
    await till.page.emulateMedia({ reducedMotion: 'reduce' });
    same('Windows animation effects switched off, animations On (the default): the chart still draws itself', await chartMotion(), ['trendDraw', 'trendWipe', 'trendPop']);
    await till.js(() => { S.animations = 'follow'; });
    same('Settings says follow Windows and Windows asks for reduced motion: nothing animates and the chart is simply there', await chartMotion(), ['none', 'none', 'none']);
    same('and the numbers are the same', (await bars(till)).map(b => b[0]), [0, 0, 0, 500, 0, 800, 1650]);
    await till.page.emulateMedia({ reducedMotion: 'no-preference' });
    same('Follow Windows on a computer with animations on: the chart draws itself', await chartMotion(), ['trendDraw', 'trendWipe', 'trendPop']);
    await till.js(() => { S.animations = 'off'; });
    same('Settings says Off: nothing animates', await chartMotion(), ['none', 'none', 'none']);
    await till.js(() => { S.animations = 'on'; });
    await till.page.emulateMedia({ reducedMotion: 'no-preference' });
  },

  async 'The chart fits a narrow window and shows no script errors'(till) {
    await showDashboard(till, SALES, '30d');
    await till.page.setViewportSize({ width: 800, height: 900 });
    await till.wait(300);
    const fit = await till.js(() => { const c = document.getElementById('dashTrendChart').getBoundingClientRect(), s = document.querySelector('#dashTrendChart svg').getBoundingClientRect(); return { cardWide: c.width, svgWide: s.width, windowWide: window.innerWidth }; });
    check('the chart is scaled to its card and the card fits the window', fit.svgWide <= fit.cardWide + 1 && fit.cardWide <= fit.windowWide, fit);
    const xLabels = await till.js(() => [...document.querySelectorAll('#dashTrendChart svg text')].filter(t => t.getAttribute('y') === '226').length);
    check('long periods label only some columns, so dates do not pile up', xLabels <= 8, xLabels);
    check('no script errors', till.errors.length === 0, till.errors);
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
      if (name.indexOf('narrow') < 0) check('no script errors', till.errors.length === 0, till.errors);
    } catch (e) {
      failures++;
      console.log('  FAIL stopped: ' + String(e && e.message || e).split('\n').slice(0, 3).join(' | '));
    } finally {
      if (till) await till.close().catch(() => {});
    }
  }
  await browser.close();
  console.log(`\n${passes} checks passed, ${failures} failed.  (all use made-up sales and a fixed clock)`);
  process.exit(failures ? 1 : 0);
})();
