// ---- Protected storage for the Safaricom, KRA and relay keys ----
// The keys are written to one file, encrypted by Windows for the signed-in Windows user (DPAPI).
// The file lives in the app's local folder, away from the business database and its backups, and
// it only opens for the same Windows user on the same computer. There is deliberately no command
// that gives a key back to the web part: it can save a key, delete one and ask which are saved.
#[cfg(windows)]
mod dpapi_ffi{
 use std::ffi::c_void;
 #[repr(C)] pub struct DataBlob{pub cb_data:u32,pub pb_data:*mut u8}
 #[link(name="crypt32")] extern "system" {
  pub fn CryptProtectData(p_data_in:*const DataBlob,sz_data_descr:*const u16,p_optional_entropy:*const DataBlob,pv_reserved:*mut c_void,p_prompt_struct:*mut c_void,dw_flags:u32,p_data_out:*mut DataBlob)->i32;
  pub fn CryptUnprotectData(p_data_in:*const DataBlob,ppsz_data_descr:*mut *mut u16,p_optional_entropy:*const DataBlob,pv_reserved:*mut c_void,p_prompt_struct:*mut c_void,dw_flags:u32,p_data_out:*mut DataBlob)->i32;
 }
 #[link(name="kernel32")] extern "system" { pub fn LocalFree(h:*mut c_void)->*mut c_void; }
}
const SECRETS_ENTROPY:&[u8]=b"nitram-pos-keys-v1";

#[cfg(windows)]
fn secrets_protect(plain:&[u8])->Result<Vec<u8>,String>{
 use std::ptr::{null,null_mut};
 let input=dpapi_ffi::DataBlob{cb_data:plain.len() as u32,pb_data:plain.as_ptr() as *mut u8};
 let entropy=dpapi_ffi::DataBlob{cb_data:SECRETS_ENTROPY.len() as u32,pb_data:SECRETS_ENTROPY.as_ptr() as *mut u8};
 let mut out=dpapi_ffi::DataBlob{cb_data:0,pb_data:null_mut()};
 // 1 = CRYPTPROTECT_UI_FORBIDDEN: never pop up a window.
 let ok=unsafe{dpapi_ffi::CryptProtectData(&input,null(),&entropy,null_mut(),null_mut(),1,&mut out)};
 if ok==0||out.pb_data.is_null(){return Err("io|Windows could not protect the keys.".into())}
 let bytes=unsafe{std::slice::from_raw_parts(out.pb_data,out.cb_data as usize)}.to_vec();
 unsafe{dpapi_ffi::LocalFree(out.pb_data as *mut std::ffi::c_void);}
 Ok(bytes)
}
#[cfg(windows)]
fn secrets_unprotect(sealed:&[u8])->Result<Vec<u8>,String>{
 use std::ptr::{null_mut};
 let input=dpapi_ffi::DataBlob{cb_data:sealed.len() as u32,pb_data:sealed.as_ptr() as *mut u8};
 let entropy=dpapi_ffi::DataBlob{cb_data:SECRETS_ENTROPY.len() as u32,pb_data:SECRETS_ENTROPY.as_ptr() as *mut u8};
 let mut out=dpapi_ffi::DataBlob{cb_data:0,pb_data:null_mut()};
 let ok=unsafe{dpapi_ffi::CryptUnprotectData(&input,null_mut(),&entropy,null_mut(),null_mut(),1,&mut out)};
 if ok==0||out.pb_data.is_null(){return Err("unreadable|The saved keys cannot be opened on this computer. Enter them again.".into())}
 let bytes=unsafe{std::slice::from_raw_parts(out.pb_data,out.cb_data as usize)}.to_vec();
 unsafe{dpapi_ffi::LocalFree(out.pb_data as *mut std::ffi::c_void);}
 Ok(bytes)
}
// Off Windows there is no protected storage, so nothing is ever written. The plain stand-in below
// exists only inside the tests, to check the file layout.
#[cfg(all(not(windows),not(test)))]
fn secrets_protect(_plain:&[u8])->Result<Vec<u8>,String>{Err("io|Protected key storage is available in the Windows app only.".into())}
#[cfg(all(not(windows),not(test)))]
fn secrets_unprotect(_sealed:&[u8])->Result<Vec<u8>,String>{Err("io|Protected key storage is available in the Windows app only.".into())}
#[cfg(all(not(windows),test))]
fn secrets_protect(plain:&[u8])->Result<Vec<u8>,String>{let mut v=b"TESTONLY".to_vec();v.extend_from_slice(plain);Ok(v)}
#[cfg(all(not(windows),test))]
fn secrets_unprotect(sealed:&[u8])->Result<Vec<u8>,String>{sealed.strip_prefix(b"TESTONLY").map(|b|b.to_vec()).ok_or_else(||"unreadable|The saved keys cannot be opened on this computer. Enter them again.".to_string())}

fn secrets_hex(bytes:&[u8])->String{bytes.iter().map(|b|format!("{:02x}",b)).collect()}
fn secrets_unhex(text:&str)->Option<Vec<u8>>{
 if text.len()%2!=0{return None}
 (0..text.len()).step_by(2).map(|i|u8::from_str_radix(text.get(i..i+2)?,16).ok()).collect()
}
// One "name=hex(value)" line per key.
fn secrets_encode(map:&std::collections::BTreeMap<String,String>)->Vec<u8>{
 let mut out=String::new();
 for (k,v) in map{out.push_str(k);out.push('=');out.push_str(&secrets_hex(v.as_bytes()));out.push('\n');}
 out.into_bytes()
}
fn secrets_decode(bytes:&[u8])->Result<std::collections::BTreeMap<String,String>,String>{
 let bad=||"unreadable|The saved keys are damaged. Enter them again.".to_string();
 let text=std::str::from_utf8(bytes).map_err(|_|bad())?;
 let mut map=std::collections::BTreeMap::new();
 for line in text.lines(){
  if line.is_empty(){continue}
  let (k,v)=line.split_once('=').ok_or_else(bad)?;
  if !gate_secret_name_ok(k){return Err(bad())}
  let value=String::from_utf8(secrets_unhex(v).ok_or_else(bad)?).map_err(|_|bad())?;
  map.insert(k.to_string(),value);
 }
 Ok(map)
}
// A missing file simply means no keys are saved yet.
fn secrets_load(path:&std::path::Path)->Result<std::collections::BTreeMap<String,String>,String>{
 match std::fs::read(path){
  Ok(sealed)=>secrets_decode(&secrets_unprotect(&sealed)?),
  Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(std::collections::BTreeMap::new()),
  Err(e)=>Err(format!("io|The saved keys could not be read ({}).",e))
 }
}
fn secrets_save(path:&std::path::Path,map:&std::collections::BTreeMap<String,String>)->Result<(),String>{
 if map.is_empty(){
  return match std::fs::remove_file(path){Ok(_)=>Ok(()),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(()),Err(e)=>Err(format!("io|The saved keys could not be removed ({}).",e))};
 }
 let sealed=secrets_protect(&secrets_encode(map))?;
 if let Some(dir)=path.parent(){std::fs::create_dir_all(dir).map_err(|e|format!("io|The keys folder could not be created ({}).",e))?;}
 let tmp=path.with_extension("tmp");
 std::fs::write(&tmp,&sealed).map_err(|e|format!("io|The keys could not be saved ({}).",e))?;
 std::fs::rename(&tmp,path).map_err(|e|format!("io|The keys could not be saved ({}).",e))
}
// Save, change or remove one key. Everything else in the file is kept.
fn secrets_set(path:&std::path::Path,name:&str,value:Option<&str>)->Result<(),String>{
 if !gate_secret_name_ok(name){return Err(gate_err("refused","That key name is not allowed."))}
 if let Some(v)=value{gate_secret_value_ok(name,v)?}
 // A file that can no longer be opened cannot be rescued, so saving a new key starts a fresh one.
 let mut map=match secrets_load(path){Ok(m)=>m,Err(e) if e.starts_with("unreadable|")=>std::collections::BTreeMap::new(),Err(e)=>return Err(e)};
 match value{Some(v)=>{map.insert(name.to_string(),v.to_string());}None=>{map.remove(name);}}
 secrets_save(path,&map)
}

#[cfg(test)]
mod secrets_tests{
 use super::*;
 fn temp(name:&str)->std::path::PathBuf{
  let mut p=std::env::temp_dir();p.push(format!("nitram-secrets-test-{}-{}",std::process::id(),name));
  let _=std::fs::remove_file(&p);let _=std::fs::remove_file(p.with_extension("tmp"));p
 }
 #[test] fn hex_round_trips_any_text(){
  for s in ["","a","KEY123abc","pass\u{e9}word","bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919"]{assert_eq!(String::from_utf8(secrets_unhex(&secrets_hex(s.as_bytes())).unwrap()).unwrap(),s)}
  assert!(secrets_unhex("abc").is_none()&&secrets_unhex("zz").is_none());
 }
 #[test] fn a_missing_file_means_no_keys(){
  let p=temp("missing");assert!(secrets_load(&p).unwrap().is_empty());
 }
 #[test] fn keys_survive_a_save_and_a_load(){
  let p=temp("roundtrip");
  secrets_set(&p,"mpesa.consumerKey",Some("KEY123abc")).unwrap();
  secrets_set(&p,"mpesa.consumerSecret",Some("SECRET456def")).unwrap();
  secrets_set(&p,"mpesa.consumerKey",Some("KEY789")).unwrap();
  let m=secrets_load(&p).unwrap();
  assert_eq!(m.get("mpesa.consumerKey").unwrap(),"KEY789");
  assert_eq!(m.get("mpesa.consumerSecret").unwrap(),"SECRET456def");
  assert_eq!(m.len(),2);
  let _=std::fs::remove_file(&p);
 }
 #[test] fn a_key_can_be_removed_and_the_last_removal_deletes_the_file(){
  let p=temp("remove");
  secrets_set(&p,"mpesa.passkey",Some("abcdef0123")).unwrap();
  secrets_set(&p,"kra.cmcKey",Some("CMC12345")).unwrap();
  secrets_set(&p,"mpesa.passkey",None).unwrap();
  assert_eq!(secrets_load(&p).unwrap().keys().cloned().collect::<Vec<_>>(),vec!["kra.cmcKey".to_string()]);
  secrets_set(&p,"kra.cmcKey",None).unwrap();
  assert!(!p.exists());
  secrets_set(&p,"kra.cmcKey",None).unwrap();
 }
 #[test] fn the_file_layout_does_not_show_a_key_as_text(){
  let p=temp("plain");
  secrets_set(&p,"mpesa.consumerSecret",Some("SECRET456def")).unwrap();
  let text=String::from_utf8_lossy(&std::fs::read(&p).unwrap()).to_string();
  assert!(!text.contains("SECRET456def"),"the secret must not appear as text");
  let _=std::fs::remove_file(&p);
 }
 #[test] fn bad_names_and_values_are_refused(){
  let p=temp("bad");
  assert!(secrets_set(&p,"anything.else",Some("abc")).is_err());
  assert!(secrets_set(&p,"mpesa.passkey",Some("has space")).is_err());
  assert!(!p.exists(),"nothing is written for a refused key");
 }
 #[test] fn a_damaged_file_is_reported_and_a_new_key_starts_fresh(){
  let p=temp("damaged");
  std::fs::write(&p,b"this is not a saved key file").unwrap();
  assert!(secrets_load(&p).unwrap_err().starts_with("unreadable|"));
  secrets_set(&p,"kra.cmcKey",Some("CMC12345")).unwrap();
  assert_eq!(secrets_load(&p).unwrap().get("kra.cmcKey").unwrap(),"CMC12345");
  let _=std::fs::remove_file(&p);
 }
 #[test] fn no_half_written_file_is_left_behind(){
  let p=temp("tmpfile");
  secrets_set(&p,"kra.cmcKey",Some("CMC12345")).unwrap();
  assert!(!p.with_extension("tmp").exists());
  let _=std::fs::remove_file(&p);
 }
 // Only on Windows: the real thing.
 #[cfg(windows)]
 #[test] fn windows_really_protects_the_file(){
  let p=temp("dpapi");
  secrets_set(&p,"mpesa.consumerSecret",Some("SECRET456def")).unwrap();
  let raw=std::fs::read(&p).unwrap();
  assert!(!String::from_utf8_lossy(&raw).contains("SECRET456def")&&!String::from_utf8_lossy(&raw).contains("mpesa.consumerSecret"),"the file must be unreadable");
  assert!(!String::from_utf8_lossy(&raw).contains(&secrets_hex(b"SECRET456def")),"and not even as hex");
  assert_eq!(secrets_load(&p).unwrap().get("mpesa.consumerSecret").unwrap(),"SECRET456def");
  let mut tampered=raw.clone();let mid=tampered.len()/2;tampered[mid]^=0xff;
  std::fs::write(&p,&tampered).unwrap();
  assert!(secrets_load(&p).unwrap_err().starts_with("unreadable|"),"a changed file must not open");
  let _=std::fs::remove_file(&p);
 }
}
