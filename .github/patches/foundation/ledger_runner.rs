// ---- Payment and KRA ledger: runs the operations written in ledger.sql ----
// All the rules (no duplicates, nothing deleted, the log only grows) are in the SQL, so they are
// enforced by the database itself. This code only finds an operation, runs its statements as one
// transaction and returns the answer. The tests run the same file through the same rules.
const LEDGER_SQL:&str=include_str!("ledger.sql");
const LEDGER_NOW:&str="strftime('%Y-%m-%dT%H:%M:%fZ','now')";

fn ledger_lines(name:&str)->Option<Vec<&'static str>>{
 let mut found=false;
 let mut out:Vec<&'static str>=Vec::new();
 for line in LEDGER_SQL.lines(){
  let t=line.trim();
  if t.starts_with("-- op: ")||t=="-- schema"{
   if found{break}
   let this=if t=="-- schema"{"schema"}else{&t[7..]};
   if this==name{found=true}
   continue;
  }
  if found{out.push(line)}
 }
 if found{Some(out)}else{None}
}
fn ledger_statements(name:&str)->Option<Vec<String>>{
 let lines=ledger_lines(name)?;
 let mut stmts:Vec<String>=Vec::new();
 let mut cur=String::new();
 for line in lines{
  let t=line.trim();
  if t==";;"{
   if !cur.trim().is_empty(){stmts.push(cur.trim().to_string())}
   cur.clear();
  }else if !t.starts_with("--"){
   cur.push_str(line);cur.push('\n');
  }
 }
 if !cur.trim().is_empty(){stmts.push(cur.trim().to_string())}
 Some(stmts)
}
fn ledger_migrate(conn:&Connection)->Result<(),String>{
 let schema=ledger_lines("schema").ok_or("The ledger schema is missing.")?.join("\n");
 conn.execute_batch(&schema).map_err(|e|e.to_string())?;
 conn.execute(&format!("INSERT OR IGNORE INTO ledger_schema(version,applied_at) VALUES(1,{})",LEDGER_NOW),[]).map_err(|e|e.to_string())?;
 Ok(())
}
// Run one operation. It is all or nothing: if any step fails, nothing is kept.
fn ledger_run(conn:&mut Connection,op:&str,args:&str)->Result<String,String>{
 if args.len()>200_000{return Err("The request is too large.".to_string())}
 let stmts=ledger_statements(op).ok_or("Unknown ledger operation.")?;
 let (last,rest)=stmts.split_last().ok_or("Empty ledger operation.")?;
 let tx=conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
 for s in rest{
  let sql=s.replace("{NOW}",LEDGER_NOW);
  let done=if sql.contains("?1"){tx.execute(&sql,rusqlite::params![args])}else{tx.execute(&sql,[])};
  done.map_err(|e|e.to_string())?;
 }
 let sql=last.replace("{NOW}",LEDGER_NOW);
 let answer=if sql.contains("?1"){tx.query_row(&sql,rusqlite::params![args],|r|r.get::<_,String>(0))}else{tx.query_row(&sql,[],|r|r.get::<_,String>(0))};
 let answer=answer.map_err(|e|e.to_string())?;
 tx.commit().map_err(|e|e.to_string())?;
 Ok(answer)
}
// At start-up: the first time only, keep a copy of the database as it was, then add the new tables.
// Adding tables does not touch the sales, products or stock. The copy is a bonus: if it cannot be
// made, the new tables are still added.
fn ledger_prepare(path:&std::path::Path)->Result<(),String>{
 let conn=Connection::open(path).map_err(|e|e.to_string())?;
 let has=conn.query_row("SELECT count(*) FROM sqlite_master WHERE name='ledger_schema'",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?;
 if has==0{
  let mut name=path.as_os_str().to_owned();name.push(".before-ledger.bak");
  let copy=std::path::PathBuf::from(name);
  if !copy.exists(){
   let target=copy.to_string_lossy().replace('\'',"''");
   if conn.execute_batch(&format!("VACUUM INTO '{}'",target)).is_ok(){
    // Older versions kept the Safaricom keys inside the saved data. The copy must not carry them.
    if let Ok(c)=Connection::open(&copy){
     // secure_delete wipes what is removed, and VACUUM rebuilds the file so no old text is left behind.
     let _=c.execute_batch("PRAGMA secure_delete=ON; UPDATE pos_state SET state_json=json_remove(state_json,'$.mpesa.key','$.mpesa.secret','$.mpesa.passkey') WHERE json_valid(state_json); VACUUM;");
    }
   }
  }
 }
 ledger_migrate(&conn)
}

// True when this computer holds KRA invoice or M-Pesa payment records. Those can never be deleted, and the sales
// they belong to must not be wiped either, so "reset" of the business data is refused while any exist.
fn ledger_holds_records(c:&Connection)->bool{
 c.query_row("SELECT (SELECT count(*) FROM fiscal_docs)+(SELECT count(*) FROM payment_attempts)",[],|r|r.get::<_,i64>(0)).map(|n|n>0).unwrap_or(false)
}
#[cfg(test)]
mod ledger_runner_tests{
 use super::*;
 fn fresh()->Connection{let c=Connection::open_in_memory().unwrap();ledger_migrate(&c).unwrap();c}
 #[test] fn every_operation_in_the_file_can_be_found(){
  for op in ["pay_create","pay_update","pay_event","pay_get","pay_list","pay_events","cb_put","cb_pending","cb_handled","fiscal_create","fiscal_update","fiscal_event","fiscal_get","fiscal_list","fiscal_counts","fiscal_events","kv_set","kv_get","kv_list","fiscal_family","rec_summary","rec_export_docs","rec_export_fevents","rec_export_pay","rec_export_pevents","rec_export_cb","rec_export_kv","rec_export_counters","rec_import_docs","rec_import_fevents","rec_import_pay","rec_import_pevents","rec_import_cb","rec_import_kv","rec_import_counters","rec_import_finish","kra_counter_raise"]{
   assert!(ledger_statements(op).map(|s|s.len()>=1).unwrap_or(false),"{} is missing",op);
  }
  assert!(ledger_statements("nonsense").is_none());
 }
 #[test] fn a_payment_attempt_is_created_once(){
  let mut c=fresh();
  let args="{\"id\":\"pa1\",\"idem\":\"k1\",\"sale_ref\":\"000123\",\"data\":{\"amount\":500}}";
  let a=ledger_run(&mut c,"pay_create",args).unwrap();
  assert!(a.contains("\"changed\":1")&&a.contains("\"status\":\"initiating\""),"{}",a);
  let b=ledger_run(&mut c,"pay_create","{\"id\":\"pa9\",\"idem\":\"k1\",\"sale_ref\":\"000123\",\"data\":{\"amount\":500}}").unwrap();
  assert!(b.contains("\"changed\":0")&&b.contains("\"id\":\"pa1\""),"{}",b);
 }
 #[test] fn a_late_answer_cannot_overwrite_a_final_state(){
  let mut c=fresh();
  ledger_run(&mut c,"pay_create","{\"id\":\"pa1\",\"idem\":\"k1\",\"sale_ref\":\"1\",\"data\":{\"amount\":5}}").unwrap();
  let u=ledger_run(&mut c,"pay_update","{\"id\":\"pa1\",\"from\":[\"initiating\"],\"to\":\"confirmed\",\"patch\":{}}").unwrap();
  assert!(u.contains("\"changed\":1"),"{}",u);
  let late=ledger_run(&mut c,"pay_update","{\"id\":\"pa1\",\"from\":[\"initiating\"],\"to\":\"failed\",\"patch\":{}}").unwrap();
  assert!(late.contains("\"changed\":0")&&late.contains("\"status\":\"confirmed\""),"{}",late);
 }
 #[test] fn invoice_numbers_count_up_and_a_repeat_uses_none(){
  let mut c=fresh();
  let make=|c:&mut Connection,id:&str,r:&str|ledger_run(c,"fiscal_create",&format!("{{\"id\":\"{}\",\"local_ref\":\"{}\",\"doc_type\":\"sale\",\"env\":\"sandbox\",\"bhf\":\"00\",\"data\":{{\"request\":{{\"totAmt\":1}}}}}}",id,r)).unwrap();
  assert!(make(&mut c,"a","000001").contains("\"invc_no\":1"));
  assert!(make(&mut c,"b","000002").contains("\"invc_no\":2"));
  assert!(make(&mut c,"c","000001").contains("\"changed\":0"));
  assert!(make(&mut c,"d","000003").contains("\"invc_no\":3"));
 }
 #[test] fn the_log_cannot_be_changed_and_a_failed_step_leaves_nothing(){
  let mut c=fresh();
  ledger_run(&mut c,"pay_create","{\"id\":\"pa1\",\"idem\":\"k1\",\"sale_ref\":\"1\",\"data\":{\"amount\":5}}").unwrap();
  assert!(c.execute("DELETE FROM payment_events",[]).is_err());
  assert!(c.execute("UPDATE payment_events SET name='x'",[]).is_err());
  assert!(c.execute("DELETE FROM payment_attempts",[]).is_err());
  ledger_run(&mut c,"fiscal_create","{\"id\":\"a\",\"local_ref\":\"1\",\"doc_type\":\"sale\",\"env\":\"sandbox\",\"bhf\":\"00\",\"data\":{\"request\":{\"x\":1}}}").unwrap();
  let bad=ledger_run(&mut c,"fiscal_update","{\"id\":\"a\",\"from\":[\"awaiting\"],\"to\":\"submitted\",\"patch\":{\"request\":{\"x\":2}}}");
  assert!(bad.is_err());
  let still=ledger_run(&mut c,"fiscal_get","{\"id\":\"a\"}").unwrap();
  assert!(still.contains("\"status\":\"awaiting\""),"{}",still);
  let n=c.query_row("SELECT count(*) FROM fiscal_events",[],|r|r.get::<_,i64>(0)).unwrap();
  assert_eq!(n,1,"only the creation event");
 }
 #[test] fn the_first_start_keeps_a_copy_without_the_old_keys(){
  let dir=std::env::temp_dir().join(format!("nitram-ledger-{}",std::process::id()));
  let _=std::fs::remove_dir_all(&dir);std::fs::create_dir_all(&dir).unwrap();
  let db=dir.join("nitram-pos.sqlite3");
  {
   let c=Connection::open(&db).unwrap();
   c.execute_batch("CREATE TABLE pos_state(id INTEGER PRIMARY KEY, state_json TEXT NOT NULL)").unwrap();
   c.execute("INSERT INTO pos_state(id,state_json) VALUES(1,?1)",[r#"{"products":[1,2,3],"mpesa":{"till":"5551234","key":"KEYVALUE111","secret":"SECRETVALUE222","passkey":"PASSKEYVALUE333"}}"#]).unwrap();
  }
  ledger_prepare(&db).unwrap();
  let copy=dir.join("nitram-pos.sqlite3.before-ledger.bak");
  assert!(copy.exists(),"a copy of the database as it was is kept");
  let bytes=std::fs::read(&copy).unwrap();
  let text=String::from_utf8_lossy(&bytes);
  assert!(!text.contains("SECRETVALUE222")&&!text.contains("KEYVALUE111")&&!text.contains("PASSKEYVALUE333"),"the copy has no keys");
  let c=Connection::open(&copy).unwrap();
  let kept:String=c.query_row("SELECT state_json FROM pos_state WHERE id=1",[],|r|r.get(0)).unwrap();
  assert!(kept.contains("5551234")&&kept.contains("[1,2,3]"),"everything else is in the copy: {}",kept);
  // the real database still has its data, and now has the ledger as well
  let live=Connection::open(&db).unwrap();
  let n:i64=live.query_row("SELECT count(*) FROM pos_state",[],|r|r.get(0)).unwrap();
  assert_eq!(n,1);
  assert!(live.query_row("SELECT count(*) FROM sqlite_master WHERE name='payment_attempts'",[],|r|r.get::<_,i64>(0)).unwrap()==1);
  // starting again changes nothing and does not overwrite the copy
  ledger_prepare(&db).unwrap();
  let _=std::fs::remove_dir_all(&dir);
 }
 #[test] fn the_business_data_cannot_be_wiped_while_records_exist(){
  let mut c=fresh();
  assert!(!ledger_holds_records(&c),"a new computer holds nothing");
  ledger_run(&mut c,"pay_create","{\"id\":\"pa1\",\"idem\":\"k1\",\"sale_ref\":\"1\",\"data\":{\"amount\":5}}").unwrap();
  assert!(ledger_holds_records(&c),"a payment record is held");
  let mut d=fresh();
  ledger_run(&mut d,"fiscal_create","{\"id\":\"a\",\"local_ref\":\"1\",\"doc_type\":\"sale\",\"env\":\"sandbox\",\"bhf\":\"00\",\"data\":{\"request\":{\"x\":1}}}").unwrap();
  assert!(ledger_holds_records(&d),"an invoice record is held");
 }
 #[test] fn a_recovery_merge_adds_moves_forward_and_never_lowers(){
  let mut c=fresh();
  let doc="{\"rows\":[{\"id\":\"fd-1\",\"local_ref\":\"000201\",\"doc_type\":\"sale\",\"env\":\"sandbox\",\"bhf\":\"00\",\"invc_no\":7,\"status\":\"unknown\",\"created_at\":\"2026-12-01T10:00:00.000Z\",\"updated_at\":\"2026-12-01T10:00:00.000Z\",\"data\":{\"request\":{\"totAmt\":1}}}]}";
  let r=ledger_run(&mut c,"rec_import_docs",doc).unwrap();
  assert!(r.contains("\"conflicts\":[]"),"{}",r);
  let newer=doc.replace("\"unknown\"","\"accepted\"").replace("\"updated_at\":\"2026-12-01T10:00:00.000Z\"","\"updated_at\":\"2026-12-02T10:00:00.000Z\"");
  ledger_run(&mut c,"rec_import_docs",&newer).unwrap();
  let st:String=c.query_row("SELECT status FROM fiscal_docs WHERE id='fd-1'",[],|r|r.get(0)).unwrap();
  assert_eq!(st,"accepted","a newer copy moves the invoice forward");
  ledger_run(&mut c,"rec_import_docs",doc).unwrap();
  let st:String=c.query_row("SELECT status FROM fiscal_docs WHERE id='fd-1'",[],|r|r.get(0)).unwrap();
  assert_eq!(st,"accepted","an older copy cannot move it back");
  ledger_run(&mut c,"rec_import_finish","{}").unwrap();
  let next:i64=c.query_row("SELECT next FROM kra_counters WHERE env='sandbox' AND bhf='00'",[],|r|r.get(0)).unwrap();
  assert_eq!(next,8,"the counter is above the highest invoice number");
  ledger_run(&mut c,"rec_import_counters","{\"rows\":[{\"env\":\"sandbox\",\"bhf\":\"00\",\"next\":2}]}").unwrap();
  let next:i64=c.query_row("SELECT next FROM kra_counters WHERE env='sandbox' AND bhf='00'",[],|r|r.get(0)).unwrap();
  assert_eq!(next,8,"a file cannot lower the counter");
  let r=ledger_run(&mut c,"kra_counter_raise","{\"env\":\"sandbox\",\"bhf\":\"00\",\"to\":3}").unwrap();
  assert!(r.contains("\"next\":8"),"{}",r);
  let r=ledger_run(&mut c,"kra_counter_raise","{\"env\":\"sandbox\",\"bhf\":\"00\",\"to\":50}").unwrap();
  assert!(r.contains("\"next\":50"),"{}",r);
  let r=ledger_run(&mut c,"kra_counter_raise","{\"env\":\"sandbox\",\"bhf\":\"00\",\"to\":99999999}").unwrap();
  assert!(r.contains("\"next\":50"),"a typing mistake of more than a million is refused: {}",r);
 }
 #[test] fn an_unknown_operation_is_refused(){
  let mut c=fresh();
  assert!(ledger_run(&mut c,"drop_everything","{}").is_err());
 }
}
