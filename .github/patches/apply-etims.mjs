// Adds KRA eTIMS (OSCU, Sandbox only) to the app. Every step must find its target exactly once,
// otherwise the build stops, so a part of this change can never be skipped silently.
//
//   node .github/patches/apply-etims.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// It must run after apply-foundation.mjs (network gate, key store, ledger) and apply-mpesa.mjs (the helpers it shares).
// With eTIMS switched off in Settings, the app behaves exactly as before.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let app = read(appPath);
if (app.includes('function nitramEtimsConfig(')) throw new Error('KRA eTIMS is already applied to this app.js.');
if (!app.includes('async function nitramGate(')) throw new Error('apply-foundation.mjs and apply-mpesa.mjs must run before apply-etims.mjs.');

function replaceOnce(text, label, before, after) {
  const count = text.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.replace(before, () => after);
}
const step = (label, before, after) => { app = replaceOnce(app, label, before, after); };

// The three functions the new code wraps keep their old behaviour under new names.
step('Complete Sale keeps its own checks, and can stop after them', 'function completeSale(){\n if(S._completing)return;', 'function nitramCompleteSaleLocal(dry){\n if(S._completing)return;');
step('Complete Sale can be asked only to check', ' S._completing=true;\n let before=null;', ' if(dry)return true;\n S._completing=true;\n let before=null;');
step('The sale keeps what KRA answered', "etims:'DEMO ONLY — NOT CONNECTED'};", 'etims:nitramEtimsSaleRecord()};');
step('Stock return of several items keeps its old behaviour', 'function processReturn(id){', 'function nitramReturnLocal(id){');
step('Stock return of one item keeps its old behaviour', 'function processReturnItem(id,productId){', 'function nitramReturnItemLocal(id,productId){');

// The Current Sale screen: the customer PIN (only when eTIMS is on).
step('Current Sale shows the customer PIN control', '<span class=muted>Payment: ${S.payment}</span></div></aside></div>`', '<span class=muted>Payment: ${S.payment}</span></div>${nitramEtimsSaleBox()}</aside></div>`');

// Receipts: KRA data when KRA accepted the invoice, the old line otherwise.
step('Receipt shows the KRA data', '<div class="receipt-small">eTIMS: DEMO ONLY — NOT A KRA INVOICE</div>', '${nitramEtimsReceiptHtml(s)}');
step('Printed receipt carries the KRA data', "'[L]------------------------------------------','[C][B]'+(S.receiptFooter||", "'[L]------------------------------------------',...nitramEtimsPlainLines(s),'[C][B]'+(S.receiptFooter||");
step('A credit note can be printed with the same printer code', 'function receiptPlainText(s){\n const rows=[', 'function receiptPlainText(s){\n if(s&&s.__plain)return s.__plain;\n const rows=[');

// Settings: a new Owner-only tab.
step('Settings tab', "['mpesa','M-Pesa Prompt']];", "['mpesa','M-Pesa Prompt'],['etims','KRA eTIMS']];");
step('Settings tab content', " if(tab==='mpesa')content=nitramMpesaSettingsPanel();\n", " if(tab==='mpesa')content=nitramMpesaSettingsPanel();\n if(tab==='etims')content=nitramEtimsSettingsPanel();\n");
step('KRA settings tab is Owner only', "||tab==='mpesa'){if(S.activeRole!=='Owner')", "||tab==='mpesa'||tab==='etims'){if(S.activeRole!=='Owner')");

// The new code goes in last, so that every step above looks only at the original app and not at this code.
const core = read(path.join(here, 'etims/etims.js')), ui = read(path.join(here, 'etims/etims_ui.js'));
step('Add the KRA eTIMS code', 'function selectPayment(method){', core + '\n' + ui + '\nfunction selectPayment(method){');

// Nothing may be declared twice: the wrappers are the only completeSale, processReturn and processReturnItem.
for (const name of ['completeSale(){', 'processReturn(id){', 'processReturnItem(id,productId){']) {
  const n = app.split('function ' + name).length - 1;
  if (n !== 1) throw new Error(`function ${name} is declared ${n} times after the patch; expected exactly once.`);
}
new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log('KRA eTIMS (Sandbox) applied.');
