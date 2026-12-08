// Adds the M-Pesa prompt (Safaricom Daraja STK push) to the app. Every step must find its target
// exactly once, otherwise the build stops, so a part of this fix can never be skipped silently.
//
//   node .github/patches/apply-mpesa.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// The web part goes into dist/app.js. The Rust part (src-tauri/src/main.rs) gives the app the one
// command it needs to reach Safaricom. If the Rust file is not there (a test copy), only the web
// part is applied.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const mainPath = path.join(path.dirname(path.dirname(appPath)), 'src-tauri/src/main.rs');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

let app = read(appPath);
if (app.includes('function nitramMpesaConfig(')) throw new Error('The M-Pesa prompt is already applied to this app.js.');

function replaceOnce(text, label, before, after) {
  const count = text.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.replace(before, () => after);
}
const step = (label, before, after) => { app = replaceOnce(app, label, before, after); };

// The new code, placed where the payment functions are.
step('Add the M-Pesa prompt code', 'function selectPayment(method){', read(path.join(here, 'mpesa/mpesa.js')) + '\nfunction selectPayment(method){');

// The M-Pesa window: use the real prompt when it is set up; otherwise the old window stays as it was.
step('M-Pesa window uses the real prompt', ";if(method==='M-Pesa'){document.getElementById('modal').innerHTML=",
  ";if(method==='M-Pesa'&&nitramMpesaReady()&&!window._nitramMpesaLegacy){nitramMpesaOpen();return}if(method==='M-Pesa'){window._nitramMpesaLegacy=false;document.getElementById('modal').innerHTML=");
// The old window's \"STK Push / Continue\" never contacted Safaricom, so it goes once the real prompt is on.
step('Old pretend STK button goes when the real prompt is on', '<button class=btn onclick="prepareMpesa()">STK Push / Continue</button>',
  "${nitramMpesaReady()?'':'<button class=btn onclick=\"prepareMpesa()\">STK Push / Continue</button>'}");

// Complete Sale accepts a payment Safaricom confirmed, and refuses a manual one when the Owner requires confirmation.
step('Complete Sale accepts a confirmed payment', "S.paymentDetails.status!=='demo-confirmed'",
  "!['demo-confirmed','confirmed'].includes(S.paymentDetails.status)||nitramMpesaBlocks()");
step('The sale keeps how the M-Pesa payment was confirmed', "reference:S.paymentDetails.reference||''}:null,etims:",
  "reference:S.paymentDetails.reference||'',mode:S.paymentDetails.mode||'',verified:!!S.paymentDetails.verified,checkoutRequestId:S.paymentDetails.checkoutRequestId||''}:null,etims:");
step('Receipt says when Safaricom confirmed the payment', '<div class="rrow"><span>Amount received</span>',
  "${s.paymentDetails&&s.paymentDetails.verified?'<div class=\"rrow\"><span>M-Pesa</span><b>Confirmed by Safaricom</b></div>':''}<div class=\"rrow\"><span>Amount received</span>");

// Settings: a new Owner-only tab.
step('Settings tab', "['data','Backup & Data']];", "['data','Backup & Data'],['mpesa','M-Pesa Prompt']];");
step('Settings tab content', ' return `<div class="title"><div><h1>Settings</h1>', " if(tab==='mpesa')content=nitramMpesaSettingsPanel();\n return `<div class=\"title\"><div><h1>Settings</h1>");
step('Settings tab is Owner only', "if(tab==='users'||tab==='security'||tab==='data'){if(S.activeRole!=='Owner')", "if(tab==='users'||tab==='security'||tab==='data'||tab==='mpesa'){if(S.activeRole!=='Owner')");

// Backups never carry the Safaricom keys, and a restore keeps the ones saved on this computer.
step('Backup file leaves out the keys', "new Blob([JSON.stringify(S,null,2)],{type:'application/json'})", "new Blob([JSON.stringify(nitramBackupState(),null,2)],{type:'application/json'})");
step('Restore keeps the keys', 'window.NITRAM_STORAGE.save(JSON.stringify(data));location.reload()', 'nitramKeepMpesaKeys(data);window.NITRAM_STORAGE.save(JSON.stringify(data));location.reload()');

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.

let rustNote = 'Rust file not found, web part only';
if (fs.existsSync(mainPath)) {
  let main = read(mainPath);
  if (main.includes('fn mpesa_http(')) throw new Error('The M-Pesa command is already in main.rs.');
  if (!main.includes('use serde::Serialize;')) throw new Error('main.rs no longer imports serde::Serialize.');
  main = replaceOnce(main, 'Add the M-Pesa command', 'fn main(){', read(path.join(here, 'mpesa/mpesa_http.rs')) + '\nfn main(){');
  main = replaceOnce(main, 'Register the M-Pesa command', 'tauri::generate_handler![storage_info,print_receipt]', 'tauri::generate_handler![storage_info,print_receipt,mpesa_http]');
  fs.writeFileSync(mainPath, main);
  rustNote = 'Rust command added';
}
fs.writeFileSync(appPath, app);
console.log(`M-Pesa prompt applied (${rustNote}).`);
