// Keeps an imported product list after the app restarts.
//
// The app carries a built-in product list and loads it once, the first time it runs, then writes
// a marker (S.productlistNNImportVersion = 1). "Import products" wrote a different value (2) to that
// marker, so the next start saw "not 1", thought the built-in list had never been loaded, and put
// it back over the imported list.
//
// The built-in list is now loaded only when the marker is missing altogether. Any value, 1 from
// the first load or 2 from an import (including one made by an earlier version of the app and
// not yet restarted), means the list is already settled and is left alone.
//
//   node .github/patches/apply-import-persist.mjs path/to/dist/app.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const appPath = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT/dist/app.js');
let app = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');

const pattern = /if\(S\.(productlist\d+ImportVersion)!==1\)\s*\{/g;
const found = app.match(pattern) || [];
if (found.length !== 1) throw new Error(`Expected one built-in product list loading step, found ${found.length}.`);
app = app.replace(pattern, (_, marker) => `if(S.${marker}==null){`);

// The same marker must still be written by the first load, or the list would load on every start.
if (!/S\.productlist\d+ImportVersion=1;/.test(app)) throw new Error('The first load no longer writes its marker.');

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log('Imported product lists now survive a restart.');
