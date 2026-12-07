// Lets a dispatch carry product name and price changes, and makes the till apply them.
// The sending side is in owner-fixes/dispatch.js. This file adds the receiving side, after the
// till-receipt patch has created the functions it replaces. Every step must find its target
// exactly once, otherwise the build stops.
//
//   node .github/patches/apply-product-changes.mjs path/to/dist/app.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appPath = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT/dist/app.js');
const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'product-changes/receiving.js'), 'utf8').replace(/\r\n/g, '\n');
let app = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');

if (app.includes('function nitramReceivedChanges(')) throw new Error('Product changes are already applied to this app.js.');
if (!app.includes('function nitramPendingProductChanges(')) throw new Error('The sending side (owner fixes) has not been applied yet.');

const parses = text => { try { new vm.Script('(' + text + ')'); return true; } catch { return false; } };
function functionRange(text, start, name) {
  for (let close = text.indexOf('}', start); close !== -1; close = text.indexOf('}', close + 1)) if (parses(text.slice(start, close + 1))) return [start, close + 1];
  throw new Error('Could not find the end of function ' + name);
}
function declarations(text, name) {
  const found = [], pattern = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) found.push(match.index);
  return found;
}
function readFunctions(text) {
  const out = new Map(), pattern = /^(?:async )?function ([A-Za-z_$][\w$]*)\(/gm;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const [from, to] = functionRange(text, match.index, match[1]);
    out.set(match[1], text.slice(from, to));
    pattern.lastIndex = to;
  }
  return out;
}
function replaceOnce(label, before, after) {
  const count = app.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  app = app.replace(before, () => after);
}

// Functions that already exist once, and the text they must still contain.
const replacements = {
  _nitramShowReceiptCheck: 'Verify stock received',
  confirmStockDispatchReceipt: 'Receipt confirmed. Send acknowledgement to Owner.',
};
const helpers = [];
for (const [name, text] of readFunctions(source)) {
  if (!(name in replacements)) { helpers.push(text); continue; }
  const found = declarations(app, name);
  if (found.length !== 1) throw new Error(`Expected one declaration of ${name}, found ${found.length}.`);
  const [from, to] = functionRange(app, found[0], name);
  if (!app.slice(from, to).includes(replacements[name])) throw new Error(`${name} has changed since this fix was written (missing: ${replacements[name]}).`);
  app = app.slice(0, from) + text + app.slice(to);
}
for (const name of Object.keys(replacements)) if (!readFunctions(source).has(name)) throw new Error('No replacement supplied for ' + name);

replaceOnce('Add receiving helpers', 'function receiveLocalDispatch(id){', helpers.join('\n') + '\nfunction receiveLocalDispatch(id){');
replaceOnce('A dispatch of product changes only is valid',
  "||!Array.isArray(data.items)||!data.items.length)throw new Error('This is not a valid NITRAM dispatch file.');",
  "||!Array.isArray(data.items)||(!data.items.length&&!(Array.isArray(data.changes)&&data.changes.length)))throw new Error('This is not a valid NITRAM dispatch file.');");
replaceOnce('A product not found on the till is shown to the Owner',
  "record.status=data.discrepancies?.length?'received-with-discrepancy':'received';",
  "record.status=(data.discrepancies?.length||data.productChanges?.notFound?.length)?'received-with-discrepancy':'received';");

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log(`Product changes in dispatch applied: ${helpers.length} helper(s) added, ${Object.keys(replacements).length} functions replaced.`);
