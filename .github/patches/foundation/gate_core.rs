// ---- Network gate: the rules for the only way this app reaches the internet ----
// Plain Rust with no outside parts, so these rules are tested on their own (see the tests at the
// end of this file). Errors are text in the form "kind|message".
//
// What the gate allows:
//  * https only, to an exact host name for the service: never a prefix, never a look-alike such as
//    api.safaricom.co.ke.evil.com or api.safaricom.co.ke@evil.com, no port but 443, no redirects.
//  * only the headers the service needs.
//  * the keys are never held by the web part. It writes a marker such as {{mpesa.basic}} and the
//    gate swaps in the saved key just before the request leaves this computer.
const GATE_MAX_REQUEST:usize=20000;
// A till receipt with many lines is larger than a payment prompt, so the KRA service may send a bigger request.
fn gate_request_cap(service:&str)->usize{if service=="kra"{65536}else{GATE_MAX_REQUEST}}
const GATE_MAX_REPLY:usize=1_048_576;

fn gate_err(kind:&str,message:&str)->String{format!("{}|{}",kind,message)}

fn gate_parse_https(url:&str)->Result<(String,String),String>{
 let refused=||gate_err("refused","That internet address is not allowed.");
 let rest=url.strip_prefix("https://").ok_or_else(refused)?;
 if url.contains('#'){return Err(refused())}
 if !url.bytes().all(|b|(0x21..=0x7e).contains(&b)){return Err(refused())}
 let end=rest.find(|c|c=='/'||c=='?').unwrap_or(rest.len());
 let authority=&rest[..end];
 let path=if end==rest.len(){"/".to_string()}else if rest.as_bytes()[end]==b'?'{format!("/{}",&rest[end..])}else{rest[end..].to_string()};
 if authority.is_empty()||authority.contains('@')||authority.contains('\\')||authority.contains('[')||authority.contains(']'){return Err(refused())}
 let host=match authority.split_once(':'){
  Some((h,port))=>{if port!="443"{return Err(refused())}h}
  None=>authority
 };
 gate_host_shape(host).map_err(|_|refused())?;
 Ok((host.to_ascii_lowercase(),path))
}
// A real host name: letters, digits, hyphens and dots; no empty parts; not a bare number.
fn gate_host_shape(host:&str)->Result<(),String>{
 let bad=||gate_err("refused","That host name is not valid.");
 if host.is_empty()||host.len()>253||host.starts_with('.')||host.ends_with('.')||host.contains("..")||!host.contains('.'){return Err(bad())}
 if !host.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'||b==b'.'){return Err(bad())}
 if host.split('.').any(|label|label.is_empty()||label.len()>63||label.starts_with('-')||label.ends_with('-')){return Err(bad())}
 if host.split('.').all(|label|label.bytes().all(|b|b.is_ascii_digit())){return Err(bad())}
 Ok(())
}
fn gate_host_allowed(service:&str,host:&str,relay_host:Option<&str>)->bool{
 match service{
  "mpesa"=>host=="api.safaricom.co.ke"||host=="sandbox.safaricom.co.ke",
  // This build can reach the KRA Sandbox only. The production host is added by a later build, after KRA's approval.
  "kra"=>host=="etims-api-sbx.kra.go.ke",
  "relay"=>relay_host.map(|r|r.eq_ignore_ascii_case(host)).unwrap_or(false),
  _=>false
 }
}
fn gate_header_ok(service:&str,name:&str,value:&str)->bool{
 if name.is_empty()||value.bytes().any(|b|b<0x20||b==0x7f)||!name.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'){return false}
 let n=name.to_ascii_lowercase();
 match service{
  "mpesa"=>n=="authorization"||n=="content-type",
  "kra"=>n=="content-type"||n=="accept"||n=="tin"||n=="bhfid"||n=="cmckey",
  "relay"=>n=="authorization"||n=="content-type"||n=="accept",
  _=>false
 }
}
fn gate_secret_name_ok(name:&str)->bool{
 ["mpesa.consumerKey","mpesa.consumerSecret","mpesa.passkey","kra.cmcKey","relay.host","relay.pathToken","relay.token"].contains(&name)
}
// Keys are printable text with nothing that could break out of a header or a JSON body.
fn gate_secret_value_ok(name:&str,value:&str)->Result<(),String>{
 if !gate_secret_name_ok(name){return Err(gate_err("refused","That key name is not allowed."))}
 if value.is_empty()||value.len()>1024||!value.bytes().all(|b|(0x21..=0x7e).contains(&b)&&b!=b'"'&&b!=b'\\'&&b!=b'{'&&b!=b'}'){return Err(gate_err("refused","That key contains characters that are not allowed."))}
 if name=="relay.host"{
  if value.contains('/')||value.contains(':')||value!=value.to_ascii_lowercase(){return Err(gate_err("refused","Enter the relay address as a plain host name, in lower case, for example my-relay.example.workers.dev."))}
  gate_host_shape(value)?;
 }
 if (name=="relay.pathToken"||name=="relay.token")&&(value.len()<24||!value.bytes().all(|b|b.is_ascii_alphanumeric())){return Err(gate_err("refused","Relay passwords must be at least 24 letters and digits."))}
 Ok(())
}

fn gate_b64(bytes:&[u8])->String{
 const T:&[u8;64]=b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
 let mut out=String::with_capacity((bytes.len()+2)/3*4);
 for chunk in bytes.chunks(3){
  let n=((chunk[0] as u32)<<16)|((*chunk.get(1).unwrap_or(&0) as u32)<<8)|(*chunk.get(2).unwrap_or(&0) as u32);
  out.push(T[(n>>18&63) as usize] as char);out.push(T[(n>>12&63) as usize] as char);
  out.push(if chunk.len()>1{T[(n>>6&63) as usize] as char}else{'='});
  out.push(if chunk.len()>2{T[(n&63) as usize] as char}else{'='});
 }
 out
}

// Swap the markers for saved keys. A marker is only honoured for the service it belongs to.
fn gate_fill(text:&str,service:&str,secrets:&std::collections::BTreeMap<String,String>)->Result<String,String>{
 let need=|name:&str,label:&str|->Result<&String,String>{secrets.get(name).ok_or_else(||gate_err("setup",&format!("The {} is not saved on this computer yet.",label)))};
 let mut out=String::with_capacity(text.len());
 let mut rest=text;
 while let Some(start)=rest.find("{{"){
  out.push_str(&rest[..start]);
  let after=&rest[start+2..];
  let close=after.find("}}").ok_or_else(||gate_err("refused","A marker was not closed."))?;
  let token=after[..close].trim();
  let parts:Vec<&str>=token.split(':').collect();
  let value=match (service,parts.as_slice()){
   ("mpesa",["mpesa.basic"])=>{let k=need("mpesa.consumerKey","Safaricom Consumer Key")?;let s=need("mpesa.consumerSecret","Safaricom Consumer Secret")?;gate_b64(format!("{}:{}",k,s).as_bytes())}
   ("mpesa",["mpesa.password",code,stamp])=>{
    if code.is_empty()||code.len()>12||!code.bytes().all(|b|b.is_ascii_digit())||stamp.len()!=14||!stamp.bytes().all(|b|b.is_ascii_digit()){return Err(gate_err("refused","The payment password marker is not valid."))}
    let p=need("mpesa.passkey","Safaricom Passkey")?;gate_b64(format!("{}{}{}",code,p,stamp).as_bytes())
   }
   ("mpesa",["relay.callbackUrl"])=>{let h=need("relay.host","callback relay address")?;let t=need("relay.pathToken","callback relay password")?;format!("https://{}/cb/{}",h,t)}
   ("kra",["kra.cmcKey"])=>need("kra.cmcKey","KRA communication key")?.clone(),
   ("relay",["relay.token"])=>need("relay.token","callback relay password")?.clone(),
   _=>return Err(gate_err("refused","That marker is not allowed here."))
  };
  out.push_str(&value);
  rest=&after[close+2..];
 }
 out.push_str(rest);
 Ok(out)
}

// Finds "field":"value" in JSON text. Returns where the value sits and the value.
fn gate_find_string_field(body:&str,field:&str)->Option<(usize,usize,String)>{
 let needle=format!("\"{}\"",field);
 let bytes=body.as_bytes();
 let mut from=0;
 while let Some(i)=body[from..].find(&needle){
  let mut p=from+i+needle.len();
  while p<bytes.len()&&(bytes[p]==b' '||bytes[p]==b'\n'||bytes[p]==b'\r'||bytes[p]==b'\t'){p+=1}
  if p<bytes.len()&&bytes[p]==b':'{
   p+=1;
   while p<bytes.len()&&(bytes[p]==b' '||bytes[p]==b'\n'||bytes[p]==b'\r'||bytes[p]==b'\t'){p+=1}
   if p<bytes.len()&&bytes[p]==b'"'{
    let start=p+1;let mut q=start;
    while q<bytes.len()&&bytes[q]!=b'"'{if bytes[q]==b'\\'{q+=1}q+=1}
    if q<bytes.len(){return Some((start,q,body[start..q].to_string()))}
   }
  }
  from+=i+needle.len();
 }
 None
}

fn gate_curl_quote(text:&str)->String{
 let mut out=String::with_capacity(text.len()+2);out.push('"');
 for ch in text.chars(){
  match ch{'\\'=>out.push_str("\\\\"),'"'=>out.push_str("\\\""),'\n'=>out.push_str("\\n"),'\r'=>out.push_str("\\r"),'\t'=>out.push_str("\\t"),_=>out.push(ch)}
 }
 out.push('"');out
}
// The request goes to curl on its standard input, never on the command line, so keys do not show in the list of running programs.
fn gate_curl_config(method:&str,url:&str,headers:&[(String,String)],body:Option<&str>,seconds:u32)->String{
 let mut c=String::new();
 c.push_str(&format!("silent\nshow-error\nconnect-timeout = 15\nmax-time = {}\nproto = \"=https\"\nproto-redir = \"=https\"\ntlsv1.2\nwrite-out = \"\\n%{{http_code}} %{{size_upload}}\"\n",seconds));
 c.push_str(&format!("request = {}\nurl = {}\n",gate_curl_quote(method),gate_curl_quote(url)));
 for (n,v) in headers{c.push_str(&format!("header = {}\n",gate_curl_quote(&format!("{}: {}",n,v))));}
 if let Some(d)=body{c.push_str(&format!("data = {}\n",gate_curl_quote(d)));}
 // Some Windows networks cannot reach the certificate revocation lists. The certificate chain and the server name are still checked.
 #[cfg(windows)] { c.push_str("ssl-no-revoke\n"); }
 c
}
// Reads at most `max` bytes. The flag says whether more was waiting.
fn gate_read_capped<R:std::io::Read>(mut reader:R,max:usize)->(Vec<u8>,bool){
 use std::io::Read;
 let mut out=Vec::new();
 let _=(&mut reader).take(max as u64+1).read_to_end(&mut out);
 if out.len()>max{out.truncate(max);(out,true)}else{(out,false)}
}
// curl ends its output with "\n<status> <bytes of body sent>".
fn gate_split_output(text:&str)->(String,u16,Option<u64>){
 match text.rfind('\n'){
  Some(i)=>{
   let mut it=text[i+1..].split_whitespace();
   let status=it.next().and_then(|s|s.parse::<u16>().ok());
   let sent=it.next().and_then(|s|s.parse::<u64>().ok());
   match status{Some(s)=>(text[..i].to_string(),s,sent),None=>(text.to_string(),0,None)}
  }
  None=>(text.to_string(),0,None)
 }
}
// When no answer came back: did the request leave this computer?
//  "not_sent": no. Safe to try again.  "unknown": it may have reached the server, so do not send it again blindly.
fn gate_outcome(method:&str,status:u16,body_sent:Option<u64>,exit_code:Option<i32>)->&'static str{
 if status>0{return "answered"}
 if method=="GET"{return "not_sent"}
 // curl codes for "could not start, find the server, connect, or agree a secure connection".
 if let Some(code)=exit_code{if [2,3,5,6,7,35,51,53,54,58,59,60,77,83,90,91].contains(&code){return "not_sent"}}
 match body_sent{Some(0)=>"not_sent",_=>"unknown"}
}

#[cfg(test)]
mod gate_core_tests{
 use super::*;
 use std::collections::BTreeMap;
 fn secrets()->BTreeMap<String,String>{
  let mut m=BTreeMap::new();
  for (k,v) in [("mpesa.consumerKey","KEY123abc"),("mpesa.consumerSecret","SECRET456def"),("mpesa.passkey","PASSKEYxyz"),("kra.cmcKey","CMCKEY0123456789"),("relay.host","my-relay.example.workers.dev"),("relay.pathToken","abcdefghijklmnopqrstuvwx1234"),("relay.token","ZYXWVUTSRQPONMLKJIHGFEDC9876")]{m.insert(k.to_string(),v.to_string());}
  m
 }
 #[test] fn accepts_the_real_hosts(){
  assert_eq!(gate_parse_https("https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials").unwrap(),("api.safaricom.co.ke".into(),"/oauth/v1/generate?grant_type=client_credentials".into()));
  assert_eq!(gate_parse_https("https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest").unwrap().0,"sandbox.safaricom.co.ke");
  assert_eq!(gate_parse_https("https://etims-api-sbx.kra.go.ke/etims-api/selectInitOsdcInfo").unwrap().0,"etims-api-sbx.kra.go.ke");
  assert_eq!(gate_parse_https("https://API.Safaricom.co.ke:443/x").unwrap(),("api.safaricom.co.ke".into(),"/x".into()));
  assert_eq!(gate_parse_https("https://api.safaricom.co.ke").unwrap().1,"/");
  assert_eq!(gate_parse_https("https://api.safaricom.co.ke?a=1").unwrap().1,"/?a=1");
 }
 #[test] fn refuses_look_alike_and_odd_addresses(){
  for bad in ["http://api.safaricom.co.ke/x","https://api.safaricom.co.ke.evil.com/x","https://api.safaricom.co.ke@evil.com/x","https://evil.com@api.safaricom.co.ke/x","https://api.safaricom.co.ke:8443/x","https://api.safaricom.co.ke:/x","https://api.safaricom.co.ke\\@evil.com/","https://api.safaricom.co.ke./x","https://.api.safaricom.co.ke/x","https://api..safaricom.co.ke/x","https://api.safaricom.co.ke/x#frag","https://api.safaricom.co.ke/ x","https://api.safaricom.co.ke/x\n","https://api.safaricom.co.ke/\u{e9}","https:///x","https://","ftp://api.safaricom.co.ke/","//api.safaricom.co.ke/","https://127.0.0.1/x","https://[::1]/x","https://localhost/x","https://1.2.3.4/x","https://-api.safaricom.co.ke/x"]{
   match gate_parse_https(bad){
    Ok((h,_))=>assert!(!gate_host_allowed("mpesa",&h,None)&&!gate_host_allowed("kra",&h,None)&&!gate_host_allowed("relay",&h,Some("my-relay.example.workers.dev")),"{} parsed to an allowed host {}",bad,h),
    Err(_)=>{}
   }
  }
  // These must never even parse.
  for bad in ["http://api.safaricom.co.ke/x","https://api.safaricom.co.ke@evil.com/x","https://api.safaricom.co.ke:8443/x","https://api.safaricom.co.ke/x#frag","https://api.safaricom.co.ke/ x","https://api.safaricom.co.ke./x","https://api.safaricom.co.ke\\@evil.com/"]{assert!(gate_parse_https(bad).is_err(),"{} should be refused",bad)}
 }
 #[test] fn each_service_gets_only_its_own_hosts(){
  assert!(gate_host_allowed("mpesa","api.safaricom.co.ke",None)&&gate_host_allowed("mpesa","sandbox.safaricom.co.ke",None));
  assert!(!gate_host_allowed("mpesa","etims-api-sbx.kra.go.ke",None));
  assert!(gate_host_allowed("kra","etims-api-sbx.kra.go.ke",None));
  assert!(!gate_host_allowed("kra","etims-api.kra.go.ke",None),"production KRA must stay unreachable in this build");
  assert!(!gate_host_allowed("kra","api.safaricom.co.ke",None));
  assert!(gate_host_allowed("relay","my-relay.example.workers.dev",Some("my-relay.example.workers.dev")));
  assert!(!gate_host_allowed("relay","other.example.workers.dev",Some("my-relay.example.workers.dev")));
  assert!(!gate_host_allowed("relay","my-relay.example.workers.dev",None));
  assert!(!gate_host_allowed("other","api.safaricom.co.ke",None));
 }
 #[test] fn headers_are_limited_per_service(){
  assert!(gate_header_ok("mpesa","Authorization","Bearer abc")&&gate_header_ok("mpesa","content-type","application/json"));
  assert!(!gate_header_ok("mpesa","Cookie","x")&&!gate_header_ok("mpesa","Host","evil.com")&&!gate_header_ok("mpesa","X-Forwarded-For","1.2.3.4"));
  assert!(!gate_header_ok("mpesa","Authorization","Bearer a\r\nHost: evil")&&!gate_header_ok("mpesa","Authorization","a\nb"));
  assert!(!gate_header_ok("mpesa","Auth orization","x")&&!gate_header_ok("mpesa","","x"));
  assert!(gate_header_ok("kra","tin","P000000000A")&&gate_header_ok("kra","bhfId","00")&&gate_header_ok("kra","cmcKey","k"));
  assert!(!gate_header_ok("kra","Authorization","x"));
 }
 #[test] fn only_the_kra_service_may_send_a_larger_request(){
  assert_eq!(gate_request_cap("mpesa"),20000);
  assert_eq!(gate_request_cap("relay"),20000);
  assert_eq!(gate_request_cap("kra"),65536);
  assert_eq!(gate_request_cap("anything-else"),20000);
 }
 #[test] fn base64_matches_the_standard(){
  assert_eq!(gate_b64(b""),"");assert_eq!(gate_b64(b"f"),"Zg==");assert_eq!(gate_b64(b"fo"),"Zm8=");assert_eq!(gate_b64(b"foo"),"Zm9v");assert_eq!(gate_b64(b"foob"),"Zm9vYg==");assert_eq!(gate_b64(b"fooba"),"Zm9vYmE=");assert_eq!(gate_b64(b"foobar"),"Zm9vYmFy");
  assert_eq!(gate_b64(b"KEY123abc:SECRET456def"),"S0VZMTIzYWJjOlNFQ1JFVDQ1NmRlZg==");
 }
 #[test] fn markers_become_the_saved_keys(){
  let s=secrets();
  assert_eq!(gate_fill("Basic {{mpesa.basic}}","mpesa",&s).unwrap(),"Basic S0VZMTIzYWJjOlNFQ1JFVDQ1NmRlZg==");
  let pw=gate_fill("{\"Password\":\"{{mpesa.password:174379:20261208224500}}\"}","mpesa",&s).unwrap();
  assert_eq!(pw,format!("{{\"Password\":\"{}\"}}",gate_b64(b"174379PASSKEYxyz20261208224500")));
  assert_eq!(gate_fill("{\"CallBackURL\":\"{{relay.callbackUrl}}\"}","mpesa",&s).unwrap(),"{\"CallBackURL\":\"https://my-relay.example.workers.dev/cb/abcdefghijklmnopqrstuvwx1234\"}");
  assert_eq!(gate_fill("{{kra.cmcKey}}","kra",&s).unwrap(),"CMCKEY0123456789");
  assert_eq!(gate_fill("Bearer {{relay.token}}","relay",&s).unwrap(),"Bearer ZYXWVUTSRQPONMLKJIHGFEDC9876");
  assert_eq!(gate_fill("no markers here","mpesa",&s).unwrap(),"no markers here");
  assert_eq!(gate_fill("a {{mpesa.basic}} b {{mpesa.basic}} c","mpesa",&s).unwrap().matches("S0VZ").count(),2);
 }
 #[test] fn a_marker_only_works_for_its_own_service(){
  let s=secrets();
  assert!(gate_fill("{{kra.cmcKey}}","mpesa",&s).is_err());
  assert!(gate_fill("{{mpesa.basic}}","kra",&s).is_err());
  assert!(gate_fill("{{mpesa.basic}}","relay",&s).is_err());
  assert!(gate_fill("{{relay.token}}","mpesa",&s).is_err());
  assert!(gate_fill("{{mpesa.consumerSecret}}","mpesa",&s).is_err(),"raw secrets can never be asked for");
  assert!(gate_fill("{{nonsense}}","mpesa",&s).is_err());
  assert!(gate_fill("{{mpesa.basic","mpesa",&s).is_err());
  assert!(gate_fill("{{mpesa.password:17;4379:20261208224500}}","mpesa",&s).is_err());
  assert!(gate_fill("{{mpesa.password:174379:2026}}","mpesa",&s).is_err());
 }
 #[test] fn a_missing_key_says_so_in_plain_words(){
  let e=gate_fill("{{mpesa.basic}}","mpesa",&BTreeMap::new()).unwrap_err();
  assert!(e.starts_with("setup|")&&e.contains("Consumer Key"),"{}",e);
 }
 #[test] fn keys_are_checked_before_they_are_saved(){
  assert!(gate_secret_value_ok("mpesa.passkey","bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919").is_ok());
  assert!(gate_secret_value_ok("mpesa.passkey","has space").is_err());
  assert!(gate_secret_value_ok("mpesa.passkey","has\"quote").is_err());
  assert!(gate_secret_value_ok("mpesa.passkey","has\\slash").is_err());
  assert!(gate_secret_value_ok("mpesa.passkey","{{marker}}").is_err());
  assert!(gate_secret_value_ok("mpesa.passkey","").is_err());
  assert!(gate_secret_value_ok("nope","abc").is_err());
  assert!(gate_secret_value_ok("relay.host","my-relay.example.workers.dev").is_ok());
  for bad in ["My-Relay.example.dev","https://x.example.dev","x.example.dev/path","x.example.dev:443","localhost","1.2.3.4","x..dev"]{assert!(gate_secret_value_ok("relay.host",bad).is_err(),"{}",bad)}
  assert!(gate_secret_value_ok("relay.token","short").is_err());
  assert!(gate_secret_value_ok("relay.pathToken","abcdefghijklmnopqrstuvwx1234").is_ok());
 }
 #[test] fn the_key_is_found_inside_a_reply_and_can_be_blanked(){
  let body="{\"resultCd\":\"000\",\"data\":{\"info\":{\"dvcId\":\"1\",\"cmcKey\" : \"ABC123\\\"x\",\"sdcId\":\"S1\"}}}";
  let (a,b,v)=gate_find_string_field(body,"cmcKey").unwrap();
  assert_eq!(v,"ABC123\\\"x");
  let redacted=format!("{}[stored]{}",&body[..a],&body[b..]);
  assert!(!redacted.contains("ABC123")&&redacted.contains("\"sdcId\":\"S1\""),"{}",redacted);
  assert!(gate_find_string_field("{\"a\":1}","cmcKey").is_none());
  assert!(gate_find_string_field("{\"cmcKey\":null}","cmcKey").is_none());
  assert!(gate_find_string_field("{\"x\":\"cmcKey\",\"cmcKey\":\"K2\"}","cmcKey").unwrap().2=="K2");
 }
 #[test] fn the_curl_request_never_follows_redirects_and_keeps_keys_off_the_command_line(){
  let c=gate_curl_config("POST","https://api.safaricom.co.ke/x",&[("Authorization".into(),"Bearer t\"k".into())],Some("{\"a\":\"b\"}"),30);
  assert!(c.contains("proto = \"=https\"")&&c.contains("tlsv1.2")&&c.contains("max-time = 30")&&c.contains("connect-timeout = 15"));
  assert!(!c.contains("location")&&!c.contains("follow"),"redirects must not be followed");
  assert!(c.contains("header = \"Authorization: Bearer t\\\"k\"")&&c.contains("data = \"{\\\"a\\\":\\\"b\\\"}\""));
  assert!(c.contains("write-out = \"\\n%{http_code} %{size_upload}\""));
 }
 #[test] fn a_huge_reply_is_cut_off(){
  let big=vec![b'a';GATE_MAX_REPLY+500];
  let (out,cut)=gate_read_capped(&big[..],GATE_MAX_REPLY);
  assert!(cut&&out.len()==GATE_MAX_REPLY);
  let (out2,cut2)=gate_read_capped(&b"small"[..],GATE_MAX_REPLY);
  assert!(!cut2&&out2==b"small");
  let (out3,cut3)=gate_read_capped(&vec![b'a';GATE_MAX_REPLY][..],GATE_MAX_REPLY);
  assert!(!cut3&&out3.len()==GATE_MAX_REPLY,"exactly at the limit is fine");
 }
 #[test] fn curl_output_is_split_into_body_status_and_bytes_sent(){
  assert_eq!(gate_split_output("{\"ok\":1}\n200 57"),("{\"ok\":1}".to_string(),200,Some(57)));
  assert_eq!(gate_split_output("line one\nline two\n500 0"),("line one\nline two".to_string(),500,Some(0)));
  assert_eq!(gate_split_output("\n000 0"),(String::new(),0,Some(0)));
  assert_eq!(gate_split_output("garbage"),("garbage".to_string(),0,None));
  assert_eq!(gate_split_output(""),(String::new(),0,None));
 }
 #[test] fn we_say_whether_a_request_may_have_reached_the_server(){
  assert_eq!(gate_outcome("POST",200,Some(10),Some(0)),"answered");
  assert_eq!(gate_outcome("POST",500,Some(10),Some(0)),"answered");
  assert_eq!(gate_outcome("POST",0,Some(0),Some(7)),"not_sent");
  assert_eq!(gate_outcome("POST",0,None,Some(6)),"not_sent");
  assert_eq!(gate_outcome("POST",0,Some(0),Some(28)),"not_sent","timed out before any of the body was sent");
  assert_eq!(gate_outcome("POST",0,Some(57),Some(28)),"unknown","timed out after the body was sent");
  assert_eq!(gate_outcome("POST",0,Some(57),Some(52)),"unknown","connection closed without an answer");
  assert_eq!(gate_outcome("POST",0,None,Some(28)),"unknown");
  assert_eq!(gate_outcome("POST",0,None,None),"unknown");
  assert_eq!(gate_outcome("GET",0,None,Some(28)),"not_sent","a lookup can always be repeated");
 }
}
