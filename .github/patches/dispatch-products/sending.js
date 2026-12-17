// Sending side of "a dispatch carries the details of the products in it", so that a computer which has never seen a product
// can add it by itself when the cashier confirms the receipt. The receiving side is in product-changes/receiving.js.
// The same details are written to the JSON, the CSV and the Excel file, and read back from them, by these three functions.
function nitramDispatchProductSnapshot(p){
 const product=typeof p==='object'&&p?p:prod(String(p));if(!product)return undefined;
 const n=v=>{const z=Number(v);return Number.isFinite(z)?z:0};
 return {id:String(product.id),barcode:String(product.barcode||product.id),name:String(product.name||''),cat:String(product.cat||''),buy:n(product.buy),price:n(product.price),reorder:n(product.reorder),unit:String(product.unit||'pcs'),vatType:String(product.vatType||'')};
}
// The same details as the extra columns of a CSV row (kind 'csv', in this order) or of an Excel row (kind 'sheet').
function nitramDispatchProductCells(product,kind){
 const d=product||{};
 if(kind==='csv')return [d.cat??'',d.buy??'',d.price??'',d.unit??'',d.vatType??'',d.reorder??''];
 return {category:d.cat??'',buyingPrice:d.buy??'',sellingPrice:d.price??'',unit:d.unit??'',vatType:d.vatType??'',reorderLevel:d.reorder??''};
}
// Reads those columns back from one imported row. Returns {product} or {} when the row has none of the columns filled in.
function nitramDispatchRowProduct(row,productId){
 const pick=(...names)=>{for(const k of names)if(row&&row[k]!==undefined&&row[k]!==null&&String(row[k]).trim()!=='')return row[k];return ''};
 const cat=pick('category'),buy=pick('buying_price','buyingPrice'),price=pick('selling_price','sellingPrice'),unit=pick('unit'),vatType=pick('vat_type','vatType'),reorder=pick('reorder_level','reorderLevel');
 if([cat,buy,price,unit,vatType,reorder].every(v=>v===''))return {};
 return {product:{id:String(productId),barcode:String(row.barcode===undefined||row.barcode===null?productId:row.barcode),name:String(row.name||''),cat:String(cat),buy,price,unit:String(unit),vatType:String(vatType),reorder}};
}
