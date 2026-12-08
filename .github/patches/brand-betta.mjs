// Turns the finished NITRAM build into the separate "Betta Supermarket" app.
// It runs after every NITRAM patch, so NITRAM fixes can keep being merged into this branch.
// It stops the build if a target is missing or a visible NITRAM name is left behind.
//
//   node .github/patches/brand-betta.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// Code names the shop never sees (nitramShiftSales, window.NITRAM_STORAGE and so on) are left alone.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'NITRAM_TAURI_SQLITE_PROJECT');
const fail = message => { throw new Error('Betta Supermarket build: ' + message); };

function edit(file, change) {
  const full = path.join(root, file);
  const before = fs.readFileSync(full, 'utf8').replace(/^﻿/, '');
  fs.writeFileSync(full, change(before));
}
// Replace every copy of a piece of text; it must be there at least once.
function swap(text, find, put) {
  if (!text.includes(find)) fail('could not find ' + JSON.stringify(find));
  return text.split(find).join(put);
}
// Replace one block that must appear exactly once.
function swapOnce(text, pattern, put, label) {
  const found = text.match(new RegExp(pattern.source, pattern.flags + 'g')) || [];
  if (found.length !== 1) fail(`expected one ${label}, found ${found.length}`);
  return text.replace(pattern, () => put);
}
// A NITRAM / Nitram left standing as a word of its own (not part of a code name).
const plainName = /(?<![A-Za-z0-9_.\-])(?:NITRAM|Nitram)(?![A-Za-z0-9_\-])/g;
const codeNames = /_?nitram[A-Z][A-Za-z]*|NITRAM_STORAGE|nitram_pos_complete_demo_v2|brand-nitram|nitram-db-status|data-nitram-[a-z-]+/g;
function noNameLeft(file) {
  const text = fs.readFileSync(path.join(root, file), 'utf8').replace(codeNames, '');
  const at = text.search(/nitram/i);
  if (at >= 0) fail(`NITRAM is still written in ${file}: ...${text.slice(Math.max(0, at - 60), at + 60)}...`);
}

edit('dist/app.js', app => {
  // 1. Betta starts with no products at all.
  app = swapOnce(app, /const ROBIPOS_PRODUCTS=\[[\s\S]*?\];(?=\s*const seed=)/, 'const ROBIPOS_PRODUCTS=[];', 'built-in product list');
  // 2. Remove the one-time "load the built-in catalogue" step. Product import changes the version number
  //    this step looks at, so with an empty list it would erase imported products on the next start.
  app = swapOnce(app,
    /if\(S\.productlist\d+ImportVersion(?:!==1|==null)\)\s*\{\s*S\.products=JSON\.parse\(JSON\.stringify\(ROBIPOS_PRODUCTS\)\);\s*S\.productlist\d+ImportVersion=1;\s*S\.productlist\d+ImportedAt='[^']*';\s*\}/,
    '', 'catalogue loading step');
  // 3. Names, file names and file formats.
  for (const [find, put] of [
    ['NITRAM SUPERMARKET', 'BETTA SUPERMARKET'],
    ['NITRAM-STOCK-DISPATCH', 'BETTA-STOCK-DISPATCH'],
    ['NITRAM-STOCK-ACK', 'BETTA-STOCK-ACK'],
    ['NITRAM_PRODUCTS', 'BETTA_PRODUCTS'],
    ['NITRAM_SALES', 'BETTA_SALES'],
    ['NITRAM_Products_', 'Betta_Supermarket_Products_'],
    ['NITRAM_Sales_History_', 'Betta_Supermarket_Sales_History_'],
    ['Nitram_', 'Betta_Supermarket_'],
    ['.nitram-dispatch.', '.betta-dispatch.'],
    ['.ack.nitram.json', '.ack.betta.json'],
  ]) app = swap(app, find, put);
  return app.replace(plainName, 'Betta Supermarket');
});

edit('dist/index.html', html => {
  html = swap(html, 'NITRAM SUPERMARKET', 'BETTA SUPERMARKET');
  html = swap(html, '<span class="brand-nitram">NITRAM</span>', '<span class="brand-nitram">BETTA</span>');
  html = swap(html, "content:'N'", "content:'B'"); // the letter shown when the side menu is narrow
  return html.replace(plainName, 'Betta Supermarket');
});

// A different identifier, program name and database file, so the two apps never share data.
edit('src-tauri/tauri.conf.json', text => {
  const config = JSON.parse(text);
  if (config.identifier !== 'ke.nitram.supermarket.pos') fail('unexpected app identifier ' + config.identifier);
  config.identifier = 'ke.betta.supermarket.pos';
  config.productName = 'BETTA SUPERMARKET POS';
  if (!config.app?.windows?.length) fail('no window settings');
  for (const window of config.app.windows) window.title = 'BETTA SUPERMARKET POS';
  return JSON.stringify(config, null, 2) + '\n';
});

edit('src-tauri/Cargo.toml', toml => {
  toml = swap(toml, 'name = "nitram-pos"', 'name = "betta-pos"');
  return swap(toml, 'NITRAM SUPERMARKET', 'BETTA SUPERMARKET');
});

edit('src-tauri/src/main.rs', source => {
  source = swap(source, 'nitram-pos.sqlite3', 'betta-pos.sqlite3');
  source = swap(source, 'NITRAM Sales Receipt', 'Betta Supermarket Sales Receipt');
  return swap(source, 'running NITRAM POS', 'running Betta Supermarket POS');
});

for (const file of ['dist/app.js', 'dist/index.html', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/src/main.rs']) noNameLeft(file);
console.log('Betta Supermarket: renamed, product list empty, separate database.');
