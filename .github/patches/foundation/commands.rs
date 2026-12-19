// ---- Commands the web part of the app may call ----
// gate_http      : the only way out to the internet (see gate_core.rs for the rules).
// secret_*       : save, remove or list the keys. A key can never be read back.
// ledger_call    : the payment and KRA ledger (see ledger.sql).
#[derive(Serialize)]
struct GateReply{status:u16,body:String}
#[derive(Serialize)]
struct GateFailure{kind:String,message:String}
#[derive(Serialize)]
struct SecretStatus{names:Vec<String>,relay_host:Option<String>}

fn gate_failure(e:String)->GateFailure{
 match e.split_once('|'){
  Some((k,m))=>GateFailure{kind:k.to_string(),message:m.to_string()},
  None=>GateFailure{kind:"io".to_string(),message:e}
 }
}
fn secrets_file(app:&tauri::AppHandle)->Result<PathBuf,String>{
 let mut p=app.path().app_local_data_dir().map_err(|e|gate_err("io",&e.to_string()))?;
 p.push("keys.dat");
 Ok(p)
}
fn curl_program()->String{
 #[cfg(windows)] {
  if let Ok(root)=std::env::var("SystemRoot"){
   let path=format!("{}\\System32\\curl.exe",root);
   if std::path::Path::new(&path).exists(){return path}
  }
  "curl.exe".to_string()
 }
 #[cfg(not(windows))] {"curl".to_string()}
}
// Runs curl with the request on its standard input and says clearly what happened.
fn gate_fetch(program:&str,config:&str,method:&str)->Result<(String,u16),String>{
 use std::io::Write;
 use std::process::{Command,Stdio};
 let mut command=Command::new(program);
 command.arg("--config").arg("-").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
 #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
 let mut child=command.spawn().map_err(|e|gate_err("setup",&format!("Could not start the internet helper ({}). This needs Windows 10 or newer.",e)))?;
 {
  let mut stdin=child.stdin.take().ok_or_else(||gate_err("io","Could not talk to the internet helper."))?;
  stdin.write_all(config.as_bytes()).map_err(|e|gate_err("io",&e.to_string()))?;
 }
 let stdout=child.stdout.take().ok_or_else(||gate_err("io","No output from the internet helper."))?;
 let (raw,cut)=gate_read_capped(stdout,GATE_MAX_REPLY+64);
 if cut{let _=child.kill();}
 let mut err_text=String::new();
 if let Some(mut e)=child.stderr.take(){let (b,_)=gate_read_capped(&mut e,4096);err_text=String::from_utf8_lossy(&b).to_string();}
 let exit=child.wait().map_err(|e|gate_err("io",&e.to_string()))?;
 let text=String::from_utf8_lossy(&raw).to_string();
 let (body,code,sent)=gate_split_output(&text);
 if cut||body.len()>GATE_MAX_REPLY{return Err(gate_err("unknown","The answer was too large to accept, so it is not known whether the request worked."))}
 match gate_outcome(method,code,sent,exit.code()){
  "answered"=>Ok((body,code)),
  "not_sent"=>{
   let detail=err_text.lines().next().unwrap_or("").trim().trim_start_matches("curl:").trim().to_string();
   Err(gate_err("not_sent",&if detail.is_empty(){"Could not reach the internet. Check the connection.".to_string()}else{format!("Could not reach the internet ({}).",detail)}))
  }
  _=>Err(gate_err("unknown","No answer came back, so it is not known whether the request arrived."))
 }
}
#[tauri::command]
async fn gate_http(app:tauri::AppHandle,service:String,method:String,url:String,headers:Vec<(String,String)>,body:Option<String>,capture:Option<String>)->Result<GateReply,GateFailure>{
 let work=move||->Result<GateReply,String>{
  if method!="GET"&&method!="POST"{return Err(gate_err("refused","That request type is not allowed."))}
  if body.as_ref().map(|b|b.len()).unwrap_or(0)>gate_request_cap(&service){return Err(gate_err("refused","The request is too large."))}
  if url.contains("{{"){return Err(gate_err("refused","That internet address is not allowed."))}
  let (host,path)=gate_parse_https(&url)?;
  let file=secrets_file(&app)?;
  let secrets=secrets_load(&file)?;
  if !gate_host_allowed(&service,&host,secrets.get("relay.host").map(|s|s.as_str())){return Err(gate_err("refused","That internet address is not allowed."))}
  for (n,v) in &headers{if !gate_header_ok(&service,n,v){return Err(gate_err("refused","That header is not allowed."))}}
  let mut filled:Vec<(String,String)>=Vec::new();
  for (n,v) in &headers{filled.push((n.clone(),gate_fill(v,&service,&secrets)?));}
  let filled_body=match &body{Some(b)=>Some(gate_fill(b,&service,&secrets)?),None=>None};
  let seconds=if service=="relay"{20}else{30};
  let config=gate_curl_config(&method,&format!("https://{}{}",host,path),&filled,filled_body.as_deref(),seconds);
  let (mut text,status)=gate_fetch(&curl_program(),&config,&method)?;
  // KRA hands out its communication key in the answer to the first call. It goes straight into
  // protected storage and is blanked out of what the web part sees.
  if capture.as_deref()==Some("kra.cmcKey")&&service=="kra"{
   if let Some((a,b,value))=gate_find_string_field(&text,"cmcKey"){
    text=format!("{}[stored in protected storage]{}",&text[..a],&text[b..]);
    secrets_set(&file,"kra.cmcKey",Some(&value))?;
   }
  }
  Ok(GateReply{status,body:text})
 };
 tauri::async_runtime::spawn_blocking(work).await.map_err(|e|gate_failure(format!("io|{}",e)))?.map_err(gate_failure)
}
#[tauri::command]
fn secret_set(app:tauri::AppHandle,name:String,value:String)->Result<(),GateFailure>{
 let file=secrets_file(&app).map_err(gate_failure)?;
 secrets_set(&file,&name,Some(&value)).map_err(gate_failure)
}
#[tauri::command]
fn secret_delete(app:tauri::AppHandle,name:String)->Result<(),GateFailure>{
 let file=secrets_file(&app).map_err(gate_failure)?;
 secrets_set(&file,&name,None).map_err(gate_failure)
}
// Which keys are saved. Only the relay address (not a secret) is returned as text.
#[tauri::command]
fn secret_status(app:tauri::AppHandle)->Result<SecretStatus,GateFailure>{
 let file=secrets_file(&app).map_err(gate_failure)?;
 let map=secrets_load(&file).map_err(gate_failure)?;
 Ok(SecretStatus{names:map.keys().cloned().collect(),relay_host:map.get("relay.host").cloned()})
}
#[tauri::command]
async fn ledger_call(state:tauri::State<'_,DbConfig>,op:String,args:String)->Result<String,String>{
 let path=state.path.clone();
 tauri::async_runtime::spawn_blocking(move||{let mut c=open_db(&path)?;ledger_run(&mut c,&op,&args)}).await.map_err(|e|e.to_string())?
}
