// Lets a stock dispatch carry the details of every product in it (name, barcode, category, buying and selling price, unit,
// tax class, reorder level), so a cashier computer that has never seen a new product adds it by itself when the stock is
// confirmed instead of someone typing it in at every desk. The receiving side is product-changes/receiving.js.
// Every step must find its target exactly once, otherwise the build stops.
//
//   node .github/patches/apply-dispatch-products.mjs path/to/dist/app.js
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appPath = process.argv[2] || path.join(process.env.GITHUB_WORKSPACE || '.', 'NITRAM_TAURI_SQLITE_PROJECT/dist/app.js');
const helpers = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'dispatch-products/sending.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
let app = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n');

if (app.includes('function nitramDispatchProductSnapshot(')) throw new Error('Dispatch products are already applied to this app.js.');
if (!app.includes('function nitramDispatchProblems(')) throw new Error('The receiving side (apply-product-changes) has not been applied yet.');

function replaceOnce(label, before, after) {
  const count = app.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected the target exactly once, found ${count}.`);
  app = app.replace(before, () => after);
}

replaceOnce('Add the product helpers', 'function createStockDispatch(){', helpers + '\nfunction createStockDispatch(){');
// Sending: every line carries the product it is about.
replaceOnce('Dispatch tab lines (file and online)',
  'receiptKey:x.key,receivedAt:new Date(x.receivedAt).toISOString()}))}',
  'receiptKey:x.key,receivedAt:new Date(x.receivedAt).toISOString(),product:nitramDispatchProductSnapshot(x.productId)}))}');
replaceOnce('Stock page dispatch lines',
  'items.push({productId:p.id,name:p.name,barcode:p.barcode||p.id,quantity:qty})',
  'items.push({productId:p.id,name:p.name,barcode:p.barcode||p.id,quantity:qty,product:nitramDispatchProductSnapshot(p)})');
// Excel and CSV files: extra columns at the end, so files still open in older versions of the app.
replaceOnce('Excel export',
  'dispatch.items.map(x=>({productId:x.productId,name:x.name,barcode:x.barcode,quantity:x.quantity}))',
  'dispatch.items.map(x=>({productId:x.productId,name:x.name,barcode:x.barcode,quantity:x.quantity,...nitramDispatchProductCells(x.product,\'sheet\')}))');
replaceOnce('CSV header',
  "['dispatch_id','sender','receiver','created_at','status','product_id','name','barcode','quantity']",
  "['dispatch_id','sender','receiver','created_at','status','product_id','name','barcode','quantity','category','buying_price','selling_price','unit','vat_type','reorder_level']");
replaceOnce('CSV rows',
  'x.productId,x.name,x.barcode,x.quantity])]',
  'x.productId,x.name,x.barcode,x.quantity,...nitramDispatchProductCells(x.product,\'csv\')])]');
// Reading them back.
replaceOnce('Excel import',
  'items:items.map(x=>({productId:String(x.productId),name:x.name,barcode:x.barcode,quantity:Number(x.quantity)}))',
  'items:items.map(x=>({productId:String(x.productId),name:x.name,barcode:x.barcode,quantity:Number(x.quantity),...nitramDispatchRowProduct(x,String(x.productId))}))');
replaceOnce('CSV import',
  'items:list.map(x=>({productId:String(x.product_id),name:x.name,barcode:x.barcode,quantity:Number(x.quantity)}))',
  'items:list.map(x=>({productId:String(x.product_id),name:x.name,barcode:x.barcode,quantity:Number(x.quantity),...nitramDispatchRowProduct(x,String(x.product_id))}))');

new vm.Script(app, { filename: appPath }); // Throws on a syntax error.
fs.writeFileSync(appPath, app);
console.log('Dispatch products applied: helpers added, 7 targets changed.');
