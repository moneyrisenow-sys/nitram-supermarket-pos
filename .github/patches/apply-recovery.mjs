// Adds the Owner's recovery backup of the payment and KRA records, and makes Restore Backup and Reset Demo Data
// unable to remove a sale that KRA or Safaricom already know about. Every step must find its target exactly once,
// otherwise the build stops, so a part of this change can never be skipped silently.
//
//   node .github/patches/apply-recovery.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// It must run after apply-foundation.mjs (the ledger) and apply-etims.mjs. The database side is in
// foundation/ledger.sql (the rec_* operations); this file only adds the screens and the file handling.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let app = read(appPath);
if (app.includes('function nitramRecoveryPanel(')) throw new Error('The recovery backup is already applied to this app.js.');
if (!app.includes('async function nitramLedger(')) throw new Error('apply-foundation.mjs and apply-mpesa.mjs must run before apply-recovery.mjs.');
if (!app.includes('function nitramEtimsConfig(')) throw new Error('apply-etims.mjs must run before apply-recovery.mjs.');

function replaceOnce(text, label, before, after) {
  const count = text.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.replace(before, () => after);
}
const step = (label, before, after) => { app = replaceOnce(app, label, before, after); };

// Settings, Data: the recovery backup panel, and a Reset that is refused when KRA or payment records exist.
step('Data tab shows the recovery backup and a guarded reset',
  "</p>${owner?`<button class=\"btn red\" onclick=\"if(confirm('Reset demo data? Export a backup first. This cannot be undone.')){window.NITRAM_STORAGE.reset();location.reload()}\">Reset Demo Data</button>`:''}</section>`;",
  "</p>${owner?nitramRecoveryPanel():''}${owner?`<button class=\"btn red\" onclick=\"nitramResetDemo()\">Reset Demo Data</button>`:''}</section>`;");

// Restore Backup: keeps every sale that KRA or Safaricom know about, and never lets the receipt number go back.
step('Restore Backup waits for the protection check', 'reader.onload=()=>{try{const data=JSON.parse(reader.result);if(!data||!Array.isArray(data.products)', 'reader.onload=async()=>{try{const data=JSON.parse(reader.result);if(!data||!Array.isArray(data.products)');
step('Restore Backup asks through the protection check', "if(!confirm('Replace current POS data with this backup? Export your current data first if needed.'))return;nitramKeepMpesaKeys(data);", 'if(!(await nitramRestoreConfirm(data)))return;nitramKeepMpesaKeys(data);');

// The new code goes in last, so that every step above looks only at the original app and not at this code.
step('Add the recovery backup code', 'function selectPayment(method){', read(path.join(here, 'recovery/recovery.js')) + '\nfunction selectPayment(method){');

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log('Recovery backup applied.');
