// ---- M-Pesa prompt: the only place this app contacts the internet ----
// The web part of the app is not allowed to contact outside websites, so it asks this command to
// do it. Only Safaricom's two Daraja addresses are allowed, only the two headers Daraja needs,
// and only GET or POST. The request is made with curl, which is part of Windows 10 and newer.
// The address, headers and body are handed to curl on its standard input, never on the command
// line, so the Safaricom keys do not appear in the list of running programs.
#[derive(Serialize)]
struct MpesaReply { status: u16, body: String }

fn mpesa_target_ok(url:&str)->bool{
 url.starts_with("https://api.safaricom.co.ke/")||url.starts_with("https://sandbox.safaricom.co.ke/")
}
fn mpesa_header_ok(name:&str)->bool{
 name.eq_ignore_ascii_case("Authorization")||name.eq_ignore_ascii_case("Content-Type")
}
fn curl_quote(text:&str)->String{
 let mut out=String::with_capacity(text.len()+2);out.push('"');
 for ch in text.chars(){
  match ch{'\\'=>out.push_str("\\\\"),'"'=>out.push_str("\\\""),'\n'=>out.push_str("\\n"),'\r'=>out.push_str("\\r"),'\t'=>out.push_str("\\t"),_=>out.push(ch)}
 }
 out.push('"');out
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
fn mpesa_fetch(program:&str,method:&str,url:&str,headers:&[(String,String)],body:Option<&str>)->Result<MpesaReply,String>{
 use std::io::Write;
 use std::process::{Command,Stdio};
 let mut config=String::new();
 config.push_str("silent\nshow-error\nconnect-timeout = 15\nmax-time = 30\nwrite-out = \"\\n%{http_code}\"\n");
 config.push_str(&format!("request = {}\n",curl_quote(method)));
 config.push_str(&format!("url = {}\n",curl_quote(url)));
 for (name,value) in headers{config.push_str(&format!("header = {}\n",curl_quote(&format!("{}: {}",name,value))));}
 if let Some(data)=body{config.push_str(&format!("data = {}\n",curl_quote(data)));}
 // Some Windows networks cannot reach the certificate revocation lists. The certificate chain and
 // the server name are still checked.
 #[cfg(windows)] { config.push_str("ssl-no-revoke\n"); }
 let mut command=Command::new(program);
 command.arg("--config").arg("-").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
 #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
 let mut child=command.spawn().map_err(|e|format!("Could not start the internet helper ({}). The M-Pesa prompt needs Windows 10 or newer.",e))?;
 {
  let mut stdin=child.stdin.take().ok_or("Could not talk to the internet helper.")?;
  stdin.write_all(config.as_bytes()).map_err(|e|e.to_string())?;
 }
 let output=child.wait_with_output().map_err(|e|e.to_string())?;
 let text=String::from_utf8_lossy(&output.stdout).to_string();
 let (body_text,code_text)=match text.rfind('\n'){Some(i)=>(text[..i].to_string(),text[i+1..].trim().to_string()),None=>(String::new(),String::new())};
 match code_text.parse::<u16>(){
  Ok(status) if status>0=>Ok(MpesaReply{status,body:body_text}),
  _=>{
   let err=String::from_utf8_lossy(&output.stderr).trim().to_string();
   Err(if err.is_empty(){"No answer from the internet.".to_string()}else{err.lines().next().unwrap_or("").to_string()})
  }
 }
}
#[tauri::command]
async fn mpesa_http(method:String,url:String,headers:Vec<(String,String)>,body:Option<String>)->Result<MpesaReply,String>{
 if !mpesa_target_ok(&url){return Err("That internet address is not allowed.".into())}
 if method!="GET"&&method!="POST"{return Err("That request type is not allowed.".into())}
 if headers.iter().any(|(name,_)|!mpesa_header_ok(name)){return Err("That header is not allowed.".into())}
 if body.as_ref().map(|b|b.len()).unwrap_or(0)>20000{return Err("The request is too large.".into())}
 tauri::async_runtime::spawn_blocking(move||mpesa_fetch(&curl_program(),&method,&url,&headers,body.as_deref())).await.map_err(|e|e.to_string())?
}
