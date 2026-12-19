// Replaces the Dashboard's "Sales Trend (Last 7 Days)" line (which looked empty when there were no sales) with a real
// line graph (animated, with a scale, labels, an average line, tooltips) and a dropdown for the period: today or yesterday by
// hour, the last 7, 14 or 30 days, this month, the last 12 weeks, this year or the last 12 months. It only reads sales
// the Dashboard already has. Every step must find its target exactly once, otherwise the build stops.
//
//   node .github/patches/apply-dashboard.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// It does not depend on the payment or KRA work; it can run in any position after the owner fixes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let app = read(appPath);
if (app.includes('function nitramTrendData(')) throw new Error('The dashboard trend chart is already applied to this app.js.');

function once(text, label, needle) {
  const count = text.split(needle).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.indexOf(needle);
}

// 1. The old card body, from its heading to the end of its footer line, becomes one call.
const startMark = '<div class=dash-panel-head><h3>Sales Trend (Last 7 Days)</h3>';
const endMark = '<b>${money(last7.reduce((n,x)=>n+x.value,0))}</b></div>';
const from = once(app, 'Sales Trend card start', startMark);
const to = once(app, 'Sales Trend card end', endMark) + endMark.length;
if (to <= from) throw new Error('Sales Trend card: the end comes before the start.');
const oldBody = app.slice(from, to);
if (oldBody.includes('</section>')) throw new Error('Sales Trend card: the old body unexpectedly contains a section end, so it is not the card body.');
app = app.slice(0, from) + '${nitramTrendCardBody(allSales,saleDate,saleValue)}' + app.slice(to);

// 2. The chart code goes in just before the Dashboard function.
const fn = 'function dashboard(){';
const at = once(app, 'dashboard function', fn);
const code = read(path.join(here, 'dashboard/trend.js'));
app = app.slice(0, at) + code + '\n' + app.slice(at);

// 3. The chart's styles and animation go into the page's own stylesheet, just before the print rules.
const htmlPath = path.join(path.dirname(appPath), 'index.html');
let html = read(htmlPath);
const cssAnchor = '\n@media print{\n @page{size:80mm auto;margin:3mm}';
if (html.includes('.trend-line{')) throw new Error('The trend chart styles are already in index.html.');
const cssAt = once(html, 'stylesheet print rules', cssAnchor);
html = html.slice(0, cssAt) + read(path.join(here, 'dashboard/trend.css')) + html.slice(cssAt);

fs.writeFileSync(appPath, app);
fs.writeFileSync(htmlPath, html);
console.log('Dashboard sales trend chart applied.');
