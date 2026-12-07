// Fixes requested by the shop owner (variance, dispatch, Stock Controller, Held Sales search).
// Runs after the PowerShell patches. Unlike a plain string replace, every step must find its
// target exactly, otherwise the build stops: a fix can never be skipped without anyone noticing.
//
//   node .github/patches/apply-owner-fixes.mjs path/to/dist/app.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appPath = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT/dist/app.js');
const fixesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'owner-fixes');
const unix = text => text.replace(/\r\n/g, '\n');
let app = unix(fs.readFileSync(appPath, 'utf8'));

if (app.includes('function nitramShiftRecon(')) throw new Error('Owner fixes are already applied to this app.js.');

const parses = source => { try { new vm.Script('(' + source + ')'); return true; } catch { return false; } };

// Returns [start, end] of the function that begins at `start`: the first closing brace at which it parses.
function functionRange(source, start, name) {
  for (let close = source.indexOf('}', start); close !== -1; close = source.indexOf('}', close + 1)) {
    if (parses(source.slice(start, close + 1))) return [start, close + 1];
  }
  throw new Error('Could not find the end of function ' + name);
}

function declarations(source, name) {
  const found = [];
  const pattern = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(', 'g');
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) found.push(match.index);
  return found;
}

function readFunctions(file) {
  const source = unix(fs.readFileSync(path.join(fixesDir, file), 'utf8'));
  const out = new Map();
  const pattern = /^(?:async )?function ([A-Za-z_$][\w$]*)\(/gm;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const [from, to] = functionRange(source, match.index, match[1]);
    out.set(match[1], source.slice(from, to));
    pattern.lastIndex = to;
  }
  return out;
}

// Functions that replace an existing one. `copies` is how many times the app declares it (the last
// one is the one that runs). `expects` is text the old version must contain, so that if somebody
// else changes that function the build stops instead of silently overwriting their work.
const replacements = {
  shifts: { copies: 1, expects: 'Recent closed shifts' },
  updateShiftExpenseBalance: { copies: 1, expects: 'variance=mpesa+counted+expense-total' },
  closeCashierShift: { copies: 1, expects: "varianceFormula:'mpesaReceived+expectedCash+expenses-todaysSales'" },
  exportShiftReport: { copies: 1, expects: 'M-Pesa variance' },
  filterHeldSalesDom: { copies: 1, expects: 'x.hidden=!!q' },
  searchHeldSales: { copies: 1, expects: 'heldSearchTimer=setTimeout' },
  _nitramDispatchAge: { copies: 1, expects: 'Just received' },
  dispatchNewlyReceivedStock: { copies: 2, expects: "source:'selected-received-stock'" },
  dispatch: { copies: 1, expects: 'data-dispatch-select' },
  _nitramCommitDispatch: { copies: 1, expects: 'Newly received stock dispatched' },
  dispatchSelectedOnline: { copies: 1, expects: 'selected-received-stock-online' },
  applyRoleNavigation: { copies: 1, expects: 'btn.style.display=allowed.includes(p)' },
};

const added = [];
const replaced = new Set();
for (const file of ['variance.js', 'held-search.js', 'dispatch.js', 'roles.js']) {
  for (const [name, source] of readFunctions(file)) {
    const rule = replacements[name];
    const found = declarations(app, name);
    if (!rule) {
      if (found.length) throw new Error('New helper ' + name + ' already exists in app.js.');
      added.push(source);
      continue;
    }
    if (found.length !== rule.copies) throw new Error(`Expected ${rule.copies} declaration(s) of ${name}, found ${found.length}.`);
    const [from, to] = functionRange(app, found[found.length - 1], name);
    if (!app.slice(from, to).includes(rule.expects)) throw new Error(`${name} has changed since this fix was written (missing: ${rule.expects}).`);
    app = app.slice(0, from) + source + app.slice(to);
    replaced.add(name);
  }
}
for (const name of Object.keys(replacements)) if (!replaced.has(name)) throw new Error('No replacement supplied for ' + name);

function replaceOnce(label, before, after) {
  const count = app.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  app = app.replace(before, () => after);
}

// New helper functions go just before shifts(), at the top level of the script.
replaceOnce('Add helper functions', 'function shifts(){', added.join('\n') + '\nfunction shifts(){');

// --- Expenses: used by the variance, so their shift and date must stay correct ---
replaceOnce('Editing an expense keeps its shift and who recorded it',
  "recordedBy:S.currentUser?.name||'Unknown',shiftId:(document.getElementById('expPayment')?.value||'Cash')==='Cash'&&S.shift?.open?S.shift.id:'',cashExpense:(document.getElementById('expPayment')?.value||'Cash')==='Cash'&&!!S.shift?.open};",
  "recordedBy:existing?.recordedBy||S.currentUser?.name||'Unknown',updatedBy:S.currentUser?.name||'Unknown',shiftId:nitramExpenseShiftId(existing,document.getElementById('expPayment')?.value||'Cash')};entry.cashExpense=!!entry.shiftId;");
replaceOnce('Expense form starts on the local date',
  '${e?.date||new Date().toISOString().slice(0,10)}', '${e?.date||nitramTodayKey()}');
replaceOnce('Cash-out form starts on the local date',
  '<input id="outDate" type="date" value="${new Date().toISOString().slice(0,10)}">',
  '<input id="outDate" type="date" value="${nitramTodayKey()}">');

replaceOnce('Cash-out form no longer calls a function that does not exist',
  '<select id="outType" onchange="toggleOutSupplier()">', '<select id="outType">');

// --- Held Sales search ---
replaceOnce('Searchable text for each held sale card',
  "const refs=records.map(h=>h.receipt||h.reference||('H-'+String(h.id).slice(-6)));",
  "const refs=records.map(h=>h.receipt||h.reference||('H-'+String(h.id).slice(-6)));const searchText=[...records.map(h=>h.customerName||''),...refs,...items.flatMap(x=>{const p=prod(x.id)||{};return [p.name||x.name||'',p.barcode||x.id||'']})].join(' | ').toLowerCase();const matches=!customerQuery||searchText.includes(customerQuery);if(matches)heldShown++;");
replaceOnce('Count matching held sales', 'const cards=displayGroups.map((g,i)=>{', 'let heldShown=0;const cards=displayGroups.map((g,i)=>{');
replaceOnce('Mark held sale cards for search',
  'return `<section class=panel><div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap"><div><b>${title}</b>',
  'return `<section class=panel data-held-search="${escapeScanHtml(searchText)}" style="${matches?\'\':\'display:none\'}"><div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;flex-wrap:wrap"><div><b>${title}</b>');
replaceOnce('Message when nothing matches',
  '${displayGroups.length?`<div style="display:grid;gap:12px">${cards}</div>`:empty}',
  '${displayGroups.length?`<div style="display:grid;gap:12px">${cards}</div><p id="heldNoMatch" class="muted" style="text-align:center;padding:24px;${heldShown?\'display:none\':\'\'}">No held sales match your search. Clear the search box to see them all.</p>`:empty}');
replaceOnce('Search box hint', 'placeholder="Filter by customer or reference…"', 'placeholder="Search customer, reference or item…"');
replaceOnce('Opening Held Sales from the menu starts with an empty search',
  "document.querySelectorAll('.nav button').forEach(x=>x.classList.remove('active'));b?.classList.add('active');render(p)",
  "if(p==='held')window.heldCustomerQuery='';document.querySelectorAll('.nav button').forEach(x=>x.classList.remove('active'));b?.classList.add('active');render(p)");

// --- New stock for dispatch: also record stock added on the Products screen ---
replaceOnce('Record Add Stock on an existing product', 'S.products[index]=p;',
  "S.products[index]=p;if(idValue!==old)(S.stockAdjustments||[]).forEach(m=>{if(m.productId===old)m.productId=idValue});if(addStockValue>0)nitramRecordStockReceipt(p,before,addStockValue,'Delivery received — Add Stock in Products');");
replaceOnce('Record opening stock of a new product', "logActivity('Product created',",
  "if(addStockValue>0)nitramRecordStockReceipt(p,0,addStockValue,'Delivery received — opening stock of a new product');logActivity('Product created',");
// Product changes for dispatch: remember when a name or price is edited (after the step above has written this text).
replaceOnce('Remember edits to a product name or price', 'S.products[index]=p;if(idValue!==old)',
  'nitramRecordProductEdit(existing,p);S.products[index]=p;if(idValue!==old)');

replaceOnce('Stock adjustments show who made them',
  "reason:reason+(notes?' — '+notes:''),by:S.activeRole==='Owner'?'Owner/Admin':(S.shift?.cashier||'Cashier')});",
  "reason:reason+(notes?' — '+notes:''),by:S.currentUser?.name||S.activeRole});");
replaceOnce('Stay on Dispatch after importing an acknowledgement',
  "logActivity('Cashier dispatch acknowledged',data.dispatchId+' · '+record.status);save();render('stock')",
  "logActivity('Cashier dispatch acknowledged',data.dispatchId+' · '+record.status);save();render('dispatch')");

// --- Roles: each role opens on a screen it is allowed to use ---
replaceOnce('Block screens the role may not use',
  "if(p==='dashboard'&&S.activeRole!=='Owner'){toast('Dashboard access is reserved for the Owner');p='sale'}",
  "if(p==='dashboard'&&S.activeRole!=='Owner'){toast('Dashboard access is reserved for the Owner');p='sale'}\n  if(!nitramAllowedPages().includes(p)){p=nitramHomePage();nitramMarkActiveTab(p)}");
replaceOnce('Open the right screen after sign-in',
  "render('sale');document.querySelectorAll('.nav button').forEach((b)=>b.classList.toggle('active',b.title==='New Sale'));toast('Signed in as '+u.name)",
  "render(nitramHomePage());nitramMarkActiveTab(nitramHomePage());toast('Signed in as '+u.name)");
replaceOnce('Only a checkout role can become the shift cashier',
  "if(S.shift?.open&&(!S.shift.cashier||['Store Owner','Owner']",
  "if(ROLE_PAGES[u.role]?.includes('sale')&&S.shift?.open&&(!S.shift.cashier||['Store Owner','Owner']");

// --- Stock is an Owner-only screen ---
replaceOnce('Role permissions', "const ROLE_PAGES={Owner:['sale','held','sales','products','stock','dispatch','supplier','expenses','dashboard','shifts','settings'],Admin:['sale','held','sales','products','stock','expenses','shifts','settings'],Manager:['sale','held','sales','products','stock','expenses','shifts'],Supervisor:['sale','held','sales','stock','shifts'],Cashier:['sale','held','sales','stock','dispatch','expenses','shifts'],Storekeeper:['products','stock'], 'Shelf Attendant':['stock'], 'Stock Controller':['products','stock','dispatch'],Accountant:['sales','expenses','shifts'],Auditor:['sales','products','stock','expenses','shifts']};", "const ROLE_PAGES={Owner:['sale','held','sales','products','stock','dispatch','supplier','expenses','dashboard','shifts','settings'],Admin:['sale','held','sales','products','expenses','shifts','settings'],Manager:['sale','held','sales','products','expenses','shifts'],Supervisor:['sale','held','sales','shifts'],Cashier:['sale','held','sales','dispatch','expenses','shifts'],Storekeeper:['products'], 'Shelf Attendant':[], 'Stock Controller':['products','dispatch'],Accountant:['sales','expenses','shifts'],Auditor:['sales','products','expenses','shifts']};");
{
  const from = app.indexOf("['Owner','Full access to all POS sections"), tail = "].map(([r,d])=>`<tr><td><b>${r}</b></td><td>${d}</td></tr>`)";
  const to = app.indexOf(tail, from);
  if (from === -1 || to === -1 || app.indexOf(tail, to + 1) !== -1) throw new Error('Users & Roles table not found.');
  app = app.slice(0, from) + "['Owner','Full access to all POS sections, users and roles, security, backups and reports. Only the Owner has the Stock and Supplier tabs.'],['Admin','Daily POS administration: sales, products, expenses, shifts and settings. No Stock or Supplier tab and no Owner-only security controls.'],['Manager','Checkout, held sales, sales history, products, expenses and shifts. No Stock tab or settings.'],['Supervisor','Checkout, held sales, sales history and shifts. No Stock tab or financial settings.'],['Cashier','Sells, receives dispatched stock, records expenses during the shift and closes shifts. No Stock tab.'],['Storekeeper','Product tasks only. No Stock tab, checkout, expenses or financial reports.'],['Shelf Attendant','No screens, because the Stock tab is Owner-only. Choose another role for staff who need access.'],['Stock Controller','Records deliveries with Add Stock on a product, then dispatches them. No Stock tab, checkout or expenses.'],['Accountant','Sales history, expenses and shifts for reconciliation; no user management.'],['Auditor','Reviews sales history, products, expenses and shifts; no Stock tab or user/settings controls.']" + "].map(([r,d])=>`<tr><td><b>${r}</b></td><td>${nitramRoleTabs(r)}</td><td>${d}</td></tr>`)" + app.slice(to + tail.length);
}
replaceOnce('Users & Roles table heading', '<th>Role</th><th>Typical POS access</th>', '<th>Role</th><th>Tabs they see</th><th>Typical POS access</th>');
replaceOnce('Screen for a role with no tabs', 'settings:()=>settings()}', 'settings:()=>settings(),noaccess:()=>nitramNoAccess()}');
for (const name of ['openStockAdjustment', 'saveStockAdjustment'])
  replaceOnce('Only the Owner adjusts stock: ' + name, 'function ' + name + '(){', 'function ' + name + "(){if(S.activeRole!=='Owner')return toast('Only the Owner can adjust stock');");

// --- Dashboard: only call the figure today's sales when today is the period shown ---
replaceOnce('Dashboard sales card label', "Today's Sales</div><div class=metric>${money(revenue)}", "${range==='today'?\"Today's Sales\":'Sales in period'}</div><div class=metric>${money(revenue)}");

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log(`Owner fixes applied: ${replaced.size} functions replaced, ${added.length} helpers added.`);
