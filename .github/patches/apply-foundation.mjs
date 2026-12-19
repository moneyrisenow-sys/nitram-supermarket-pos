// Adds the safe foundation under both the M-Pesa prompt and the KRA eTIMS work: the one gate to the
// internet, the protected store for keys, and the payment and KRA ledger. Every step must find its
// target exactly once, otherwise the build stops.
//
//   node .github/patches/apply-foundation.mjs path/to/NITRAM_TAURI_SQLITE_PROJECT
//
// This changes only the Rust side (src-tauri/src/main.rs plus one SQL file next to it). If the Rust
// file is not there (a test copy that only has the web part) nothing is changed and that is said.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'foundation');
const project = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT');
const appPath = project.endsWith('.js') ? project : path.join(project, 'dist/app.js');
const srcDir = path.join(path.dirname(path.dirname(appPath)), 'src-tauri/src');
const mainPath = path.join(srcDir, 'main.rs');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function replaceOnce(text, label, before, after) {
  const count = text.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  return text.replace(before, () => after);
}

if (!fs.existsSync(mainPath)) {
  console.log('Foundation: Rust file not found, nothing to do (web-only test copy).');
  process.exit(0);
}

let main = read(mainPath);
if (main.includes('fn gate_http(')) throw new Error('The foundation is already in main.rs.');
for (const need of ['use serde::Serialize;', 'use rusqlite::{params, Connection, OptionalExtension};', 'use tauri::Manager;', 'use std::{io::Read, net::{TcpListener,TcpStream}, path::PathBuf, thread, time::Duration};']) {
  if (!main.includes(need)) throw new Error(`main.rs no longer contains "${need}", so the foundation cannot be fitted safely.`);
}

const parts = ['gate_core.rs', 'secrets.rs', 'ledger_runner.rs', 'commands.rs'].map(f => read(path.join(dir, f)));
main = replaceOnce(main, 'Add the foundation code', 'fn main(){', parts.join('\n') + '\nfn main(){');
main = replaceOnce(main, 'Register the foundation commands', 'tauri::generate_handler![storage_info,print_receipt]',
  'tauri::generate_handler![storage_info,print_receipt,gate_http,secret_set,secret_delete,secret_status,ledger_call]');
// The ledger tables are added to the existing database file when the app starts. If it cannot be
// done the POS still opens (sales and stock do not depend on it) and says why on the console.
// The business data (sales, products) can never be wiped from this computer while it holds KRA invoice or M-Pesa payment records.
main = replaceOnce(main, 'Refuse to wipe the business data while fiscal records exist',
  'let result=open_db(&cfg.path).and_then(|c|c.execute("DELETE FROM pos_state WHERE id=1",[]).map_err(|e|e.to_string()));',
  'let result=open_db(&cfg.path).and_then(|c|{if ledger_holds_records(&c){return Err("This computer holds KRA invoice or M-Pesa payment records, so the sales cannot be erased.".to_string())}c.execute("DELETE FROM pos_state WHERE id=1",[]).map_err(|e|e.to_string())});');
main = replaceOnce(main, 'Prepare the ledger at start', 'open_db(&path).map_err(std::io::Error::other)?;',
  'open_db(&path).map_err(std::io::Error::other)?;\n  if let Err(e)=ledger_prepare(&path){eprintln!("ledger: {}",e);}');

fs.mkdirSync(srcDir, { recursive: true });
fs.writeFileSync(path.join(srcDir, 'ledger.sql'), read(path.join(dir, 'ledger.sql')));
fs.writeFileSync(mainPath, main);
console.log('Foundation applied: network gate, protected key store and payment/KRA ledger added to the Rust side.');
