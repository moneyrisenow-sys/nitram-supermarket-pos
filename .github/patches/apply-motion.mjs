// Adds modern, quiet motion across the POS without redesigning anything: pages rise in when you move to them, cards pop in,
// dialogs and messages spring in, buttons and menu items respond to the pointer, inputs glow when focused, the cart line you
// just added or changed is highlighted, and the total gives a small bump when it changes. It only adds styles and a small
// script that runs after a page is drawn; it changes no data, no payment step and no receipt. Every step must find its
// target exactly once, otherwise the build stops.
//
//   node .github/patches/apply-motion.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT/dist/app.js
//
// Runs after the dashboard step (it adds its styles after the trend chart's).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const htmlPath = path.join(path.dirname(appPath), 'index.html');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let app = read(appPath), html = read(htmlPath);
if (app.includes('function nitramMotionAfterRender(')) throw new Error('The motion layer is already applied to this app.js.');

function once(text, label, needle) {
  const count = text.split(needle).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.indexOf(needle);
}

// 1. render() calls the motion hook right after it has put the page on screen.
const draw = 'page.innerHTML=views[p]();';
app = app.slice(0, once(app, 'render() page draw', draw)) + draw + 'nitramMotionAfterRender(page,p);' + app.slice(once(app, 'render() page draw', draw) + draw.length);

// 2. The hook's code goes in just before render().
const fn = "function render(p='sale'){";
const at = once(app, 'render function', fn);
app = app.slice(0, at) + read(path.join(here, 'motion/motion.js')) + '\n' + app.slice(at);

// 3. The styles go into the page's own stylesheet, just before the print rules.
const cssAnchor = '\n@media print{\n @page{size:80mm auto;margin:3mm}';
if (html.includes('@keyframes nmModal')) throw new Error('The motion styles are already in index.html.');
const cssAt = once(html, 'stylesheet print rules', cssAnchor);
html = html.slice(0, cssAt) + read(path.join(here, 'motion/motion.css')) + html.slice(cssAt);

fs.writeFileSync(appPath, app);
fs.writeFileSync(htmlPath, html);
console.log('Motion layer applied.');
