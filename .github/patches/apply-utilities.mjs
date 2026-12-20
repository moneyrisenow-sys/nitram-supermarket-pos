// Adds Utilities to the Expenses tab. A utility is taken off the shift's sales when the shift is closed (the shift screen is in
// owner-fixes/variance.js), but it is kept in its own list and is never an expense, so profit is not reduced by it.
// Every step must find its target exactly once, otherwise the build stops.
//
//   node .github/patches/apply-utilities.mjs path/to/dist/app.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appPath = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT/dist/app.js');
const helpers = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'utilities/utilities.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
let app = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');

if (app.includes('function nitramUtilitiesPanel(')) throw new Error('Utilities are already applied to this app.js.');
if (!app.includes('function nitramShiftUtilities(')) throw new Error('The shift reconciliation (owner fixes) has not been applied yet.');

function replaceOnce(label, before, after) {
  const count = app.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  app = app.replace(before, () => after);
}

replaceOnce('Add the utilities functions', 'function openExpenseForm(id){', helpers + '\nfunction openExpenseForm(id){');
replaceOnce('Record Utilities button next to Record Expense',
  '<button class="btn" onclick="openExpenseForm()">＋ Record Expense</button></div><div class="cards">',
  '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" onclick="openExpenseForm()">＋ Record Expense</button><button class="ghost" onclick="openUtilityForm()">＋ Record Utilities</button></div></div><div class="cards">');
replaceOnce('Utilities panel under the expense register',
  "Export a backup regularly.</p></section>`\n}",
  "Export a backup regularly.</p></section>${nitramUtilitiesPanel()}`\n}");

// The list always exists after the saved data is loaded, so backups and every screen can rely on it.
replaceOnce('Saved data always has a utilities list',
  'S.shiftHistory=Array.isArray(S.shiftHistory)?S.shiftHistory:[];',
  'S.utilities=Array.isArray(S.utilities)?S.utilities:[];\nS.shiftHistory=Array.isArray(S.shiftHistory)?S.shiftHistory:[];');

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log('Utilities applied: functions added, 4 targets changed.');
