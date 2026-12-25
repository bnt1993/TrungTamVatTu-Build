use crate::{common::*,excel};
use serde_json::{json,Value};
use rusqlite::{Connection,TransactionBehavior};
use std::{sync::Mutex,collections::{HashMap,HashSet}};
const SESSION_SECONDS: i64 = 8 * 3600;
const REMEMBER_SECONDS: i64 = 7 * 24 * 3600;
pub(crate) fn session_key(token:&str)->String{format!("sha256:{}",sha(token.as_bytes()))}

pub fn retire_legacy_sessions(db:&Connection)->Result<()> {
    exec(db,"DELETE FROM sessions WHERE length(token)=64",&[])?;
    Ok(())
}

fn new_session(db:&Connection,uid:&Value,expires:i64)->Result<String>{
    let token=hex::encode(rand::random::<[u8;32]>());
    exec(db,"INSERT INTO sessions(token,uid,exp) VALUES(?,?,?)",&[json!(session_key(&token)),uid.clone(),json!(expires)])?;
    Ok(token)
}
const NEW_PW_ERR:&str="Mật khẩu mới cần ít nhất 8 ký tự, tối đa 72 byte UTF-8, có chữ hoa, số và ký tự đặc biệt.";
const DEFAULT_TEMP_PASSWORD:&str="00000000";
fn check_retired_id(db:&Connection,id:&str)->Result<()>{
    if count(db,"SELECT COUNT(*) n FROM deleted_user_ids WHERE id=?",&[json!(id)])?>0{
        return Err(Error::bad("ID đã xóa được giữ cho lịch sử kho. Vui lòng chọn ID khác."))
    }
    Ok(())
}
pub fn valid_id(s:&str)->bool{(2..=32).contains(&s.len())&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b))}
fn role(s:&str)->bool{matches!(s,"admin"|"keeper"|"viewer")}
pub(crate) fn strong_password(p:&str)->bool{
    p.chars().count()>=8&&p.len()<=72
        &&p.chars().any(char::is_uppercase)
        &&p.bytes().any(|b|b.is_ascii_digit())
        &&p.bytes().any(|b|b.is_ascii_punctuation())
}
fn temporary_password(id:&str,b:&Value,issued:&mut Vec<Value>)->Result<(String,Option<i64>)>{
    let pw=match b.get("password"){
        None=>{
            issued.push(json!({"id":id,"password":DEFAULT_TEMP_PASSWORD}));
            DEFAULT_TEMP_PASSWORD
        },
        Some(Value::String(p)) if p==DEFAULT_TEMP_PASSWORD || strong_password(p)=>p.as_str(),
        _=>return Err(Error::bad(NEW_PW_ERR)),
    };
    let until=(pw!=DEFAULT_TEMP_PASSWORD).then(||ms()+86_400_000);
    Ok((hash(pw)?,until))
}
fn hash(s:&str)->Result<String>{bcrypt::hash(s,10).map_err(Error::internal)}
fn verify(p:&str,h:&str)->bool{p.len()<=72&&bcrypt::verify(p,h).unwrap_or(false)}
fn name(b:&Value,id:&str)->String{let n=field(&b["name"],160);if n.is_empty(){id.to_owned()}else{n}}
pub fn session(db:&Connection,token:&str,roles:&[&str],allow_must:bool)->Result<Value>{
    if token.len()!=64||!token.bytes().all(|b|b.is_ascii_hexdigit()){return Err(Error::new(401,"Chưa đăng nhập hoặc phiên đã hết hạn"))}
    let u=one(db,"SELECT u.id,u.name,u.title,u.role,u.scope,u.must,u.view_all_requests,u.view_prices FROM sessions s JOIN users u ON u.id=s.uid WHERE s.token=? AND s.exp>? AND u.active=1 AND (u.must=0 OR u.temp_until IS NULL OR u.temp_until>?2)",&[json!(session_key(token)),json!(ms())])?;
    if u.is_null(){return Err(Error::new(401,"Chưa đăng nhập hoặc phiên đã hết hạn"))}
    if n(&u,"must")!=0&&!allow_must{return Err(Error(axum::http::StatusCode::FORBIDDEN,json!({"error":"Cần đổi mật khẩu mặc định trước khi sử dụng","must":1})))}
    if !roles.is_empty()&&!roles.contains(&text(&u,"role").as_str()){return Err(Error::new(403,"Tài khoản không đủ quyền"))}Ok(u)
}
pub struct Limiter{fails:Mutex<HashMap<String,(u32,i64)>>,dummy:String}
impl Limiter{
    pub fn new()->Result<Self>{Ok(Self{fails:Mutex::new(HashMap::new()),dummy:hash(&hex::encode(rand::random::<[u8;16]>()))?})}
    fn keys(ip:&str,id:&str)->[String;3]{[format!("ip:{ip}"),format!("pair:{ip}:{}",id.to_ascii_lowercase()),format!("id:{}",id.to_ascii_lowercase())]}
    fn allowed(&self,keys:&[String;3])->Result<()>{
        let mut f=self.fails.lock().map_err(Error::internal)?;let now=ms();f.retain(|_,v|v.1>now);
        if keys.iter().zip([40,5,25]).any(|(k,max)|f.get(k).is_some_and(|v|v.0>=max)){return Err(Error::new(429,"Sai quá nhiều lần. Vui lòng thử lại sau tối đa 10 phút."))}
        // Reserve attempt before verifying; concurrent requests cannot bypass limit.
        if f.len()>22000{return Err(Error::new(429,"Quá nhiều yêu cầu đăng nhập. Vui lòng thử lại."))}
        for k in keys{let e=f.entry(k.clone()).or_insert((0,now+600000));e.0+=1;}Ok(())
    }
    fn success(&self,keys:&[String;3]){if let Ok(mut f)=self.fails.lock(){f.remove(&keys[1]);f.remove(&keys[2]);if let Some(v)=f.get_mut(&keys[0]){v.0=v.0.saturating_sub(1);}}}
}
pub fn login(db:&mut Connection,limiter:&Limiter,ip:&str,previous:&str,b:&Value)->Result<(String, Option<i64>)>{
    let id=text(b,"id").trim().to_owned();let pw=b["password"].as_str().unwrap_or("");
    if !valid_id(&id)||pw.len()>72{return Err(Error::new(401,"Sai ID hoặc mật khẩu"))}
    let keys=Limiter::keys(ip,&id);limiter.allowed(&keys)?;
    let u=one(db,"SELECT id,hash,active FROM users WHERE id=? COLLATE NOCASE",&[json!(id)])?;
    let h=if u.is_null(){&limiter.dummy}else{u["hash"].as_str().unwrap_or(&limiter.dummy)};
    if !verify(pw,h)||u.is_null()||n(&u,"active")!=1{return Err(Error::new(401,"Sai ID hoặc mật khẩu"))}
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let latest=one(&tx,"SELECT hash,active,must,temp_until FROM users WHERE id=?",&[u["id"].clone()])?;
    if latest["hash"]!=u["hash"]||n(&latest,"active")!=1{return Err(Error::new(401,"Sai ID hoặc mật khẩu"))}
    // Legacy deadlines can be removed only after verifying the actual password.
    if n(&latest,"must")==1 && pw==DEFAULT_TEMP_PASSWORD && !latest["temp_until"].is_null(){
        tx.execute("UPDATE users SET temp_until=NULL WHERE id=?", [text(&u,"id")])?;
    }else if n(&latest,"must")==1 && latest["temp_until"].as_i64().is_some_and(|t|t<=ms()){
        return Err(Error::new(401,"Mật khẩu tạm đã hết hạn. Liên hệ quản trị để đặt lại."))
    }
    exec(&tx,"DELETE FROM sessions WHERE exp<=? OR token=?",&[json!(ms()),json!(session_key(previous))])?;
    let max_age = (b["remember"] == true && n(&latest, "must") == 0)
        .then_some(REMEMBER_SECONDS);
    let expires_at = ms() + max_age.unwrap_or(SESSION_SECONDS) * 1000;
    let token = new_session(&tx, &u["id"], expires_at)?;
    tx.commit()?;
    limiter.success(&keys);
    Ok((token, max_age))
}
pub fn logout(db:&Connection,token:&str)->Result<()>{exec(db,"DELETE FROM sessions WHERE token=?",&[json!(session_key(token))])?;Ok(())}
pub fn password(db:&mut Connection,u:&Value,token:&str,b:&Value)->Result<String>{
    let old=b["old"].as_str().unwrap_or("");let new=b["new"].as_str().unwrap_or("");
    if !strong_password(new){return Err(Error::bad(NEW_PW_ERR))}if old==new{return Err(Error::bad("Mật khẩu mới phải khác mật khẩu hiện tại"))}
    let h=one(db,"SELECT hash FROM users WHERE id=?",&[u["id"].clone()])?;if !verify(old,&text(&h,"hash")){return Err(Error::bad("Mật khẩu hiện tại không đúng"))}
    let hashed=hash(new)?;let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    session(&tx,token,&[],true)?;
    if exec(&tx,"UPDATE users SET hash=?,must=0,temp_until=NULL WHERE id=? AND hash=?",&[json!(hashed),u["id"].clone(),h["hash"].clone()])?!=1{return Err(Error::new(409,"Mật khẩu đã thay đổi. Đăng nhập lại."))}
    exec(&tx,"DELETE FROM sessions WHERE uid=?",&[u["id"].clone()])?;
    tx.execute("UPDATE password_requests SET state='changed',handled_by=uid,handled_at=? WHERE uid=? AND state='pending'",rusqlite::params![now(),text(u,"id")])?;
    let replacement=new_session(&tx,&u["id"],ms()+SESSION_SECONDS*1000)?;
    audit(&tx,&text(u,"id"),"Đổi mật khẩu","")?;
    tx.commit()?;
    Ok(replacement)
}
pub fn all(db:&Connection)->Result<Value>{Ok(json!(rows(db,"SELECT id,name,title,role,scope,active,must,view_all_requests,view_prices FROM users ORDER BY id COLLATE NOCASE",&[])?))}
fn admin_current(db:&Connection,u:&Value,token:&str)->Result<()>{
    let r=session(db,token,&["admin"],false)?;crate::require_global(&r)?;if r["id"]!=u["id"]{return Err(Error::new(403,"Phiên đã thay đổi."))}Ok(())
}
pub fn create(db:&mut Connection,u:&Value,token:&str,b:&Value)->Result<Value>{
    let id=text(b,"id").trim().to_owned();let r=text(b,"role");if !valid_id(&id){return Err(Error::bad("ID chỉ gồm chữ, số, . _ - (2–32 ký tự)"))}
    if !role(&r){return Err(Error::bad("Phân quyền không hợp lệ"))}
    let scope=scope_parse(&text(b,"scope"))?;let mut issued=vec![];let (h,until)=temporary_password(&id,b,&mut issued)?;
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;admin_current(&tx,u,token)?;
    check_retired_id(&tx,&id)?;
    if !one(&tx,"SELECT 1 FROM users WHERE id=? COLLATE NOCASE",&[json!(id)])?.is_null(){return Err(Error::bad("ID đã tồn tại"))}
    exec(&tx,"INSERT INTO users(id,name,title,hash,defhash,must,role,scope,active,temp_until) VALUES(?,?,?,?,?,1,?,?,1,?)",&[json!(id),json!(name(b,&id)),json!(field(&b["title"],160)),json!(h),json!(""),json!(r),json!(scope),json!(until)])?;
    tx.execute("UPDATE users SET view_all_requests=?,view_prices=? WHERE id=?",rusqlite::params![b["view_all_requests"]==true,b["view_prices"]==true && r!="admin",id])?;
    audit(&tx,&text(u,"id"),"Tạo tài khoản",&id)?;tx.commit()?;Ok(json!({"ok":1,"issued":issued}))
}
pub fn remove(db:&mut Connection,u:&Value,token:&str,id:&str)->Result<Value>{
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    admin_current(&tx,u,token)?;
    let actor=text(u,"id");
    if id.eq_ignore_ascii_case(&actor){return Err(Error::bad("Không thể xóa tài khoản đang đăng nhập."))}
    let removed=tx.execute("INSERT INTO deleted_user_ids(id) SELECT id FROM users WHERE id=?",[id])?;
    if removed!=1{return Err(Error::new(404,"Không tìm thấy tài khoản."))}
    // Keep the original ownership of material requests, imports and audit records.
    tx.execute("DELETE FROM sessions WHERE uid=?",[id])?;
    tx.execute("DELETE FROM password_requests WHERE uid=?",[id])?;
    tx.execute("DELETE FROM stock_searches WHERE owner=?",[id])?;
    tx.execute("DELETE FROM request_notices WHERE uid=?",[id])?;
    tx.execute("DELETE FROM material_marks WHERE owner=?",[id])?;
    tx.execute("DELETE FROM request_templates WHERE owner=?",[id])?;
    // Foreign key cascades also clear push subscriptions and queued deliveries.
    tx.execute("DELETE FROM users WHERE id=?",[id])?;
    audit(&tx,&actor,"Xóa tài khoản",id)?;
    tx.commit()?;
    Ok(json!({"ok":true}))
}
pub fn update(db:&mut Connection,u:&Value,token:&str,id:&str,b:&Value)->Result<Value>{
    let r=text(b,"role");let active=b["active"].as_bool().ok_or_else(||Error::bad("Phân quyền hoặc trạng thái không hợp lệ"))?;
    if !role(&r){return Err(Error::bad("Phân quyền không hợp lệ"))}
    if id==text(u,"id")&&(r!="admin"||!active){return Err(Error::bad("Không thể hạ quyền hoặc khóa chính mình"))}
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;admin_current(&tx,u,token)?;
    let old=one(&tx,"SELECT id,role,scope,active FROM users WHERE id=?",&[json!(id)])?;if old.is_null(){return Err(Error::new(404,"Không có tài khoản này"))}
    let scope = if b.get("scope").is_some() {
        scope_parse(&text(b, "scope"))?
    } else {
        text(&old, "scope")
    };
    if old["id"]==u["id"] && old["scope"]!=scope{return Err(Error::bad("Không thể đổi phạm vi chính mình."))}
    exec(&tx,"UPDATE users SET name=?,title=?,role=?,scope=?,active=? WHERE id=?",&[json!(name(b,id)),json!(field(&b["title"],160)),json!(r),json!(scope),json!(active),json!(id)])?;
    if let Some(allowed)=b["view_prices"].as_bool(){
        let allowed=allowed && r!="admin";
        if tx.execute("UPDATE users SET view_prices=?1 WHERE id=?2 AND view_prices<>?1",rusqlite::params![allowed,id])?>0 {
            if id!=text(u,"id"){tx.execute("DELETE FROM sessions WHERE uid=?",[id])?;}
            audit(&tx,&text(u,"id"),"Quyền xem giá",&format!("{id} · {allowed}"))?;
        }
    }
    if let Some(allowed)=b["view_all_requests"].as_bool(){
        if tx.execute("UPDATE users SET view_all_requests=?1 WHERE id=?2 AND view_all_requests<>?1",rusqlite::params![allowed,id])?>0 {
            if id!=text(u,"id"){tx.execute("DELETE FROM sessions WHERE uid=?",[id])?;}
            audit(&tx,&text(u,"id"),"Quyền xem mọi yêu cầu",&format!("{id} · {allowed}"))?;
        }
    }
    if id!=text(u,"id")&&(!active||text(&old,"role")!=r||text(&old,"scope")!=scope){exec(&tx,"DELETE FROM sessions WHERE uid=?",&[json!(id)])?;}
    audit(&tx,&text(u,"id"),"Cập nhật tài khoản",id)?;tx.commit()?;Ok(json!({"ok":1}))
}
pub fn request_reset(db:&Connection,limiter:&Limiter,ip:&str,b:&Value)->Result<Value>{
    // Independent quota, so requesting help never consumes login attempts.
    let id=text(b,"id").trim().to_owned();
    if valid_id(&id) && limiter.allowed(&Limiter::keys(ip,&id)).is_ok(){
        db.execute("INSERT OR IGNORE INTO password_requests(uid,created) SELECT id,? FROM users WHERE id=? COLLATE NOCASE AND active=1",
                   rusqlite::params![now(),id])?;
    }
    Ok(json!({"ok":true}))
}
pub fn reject_reset(db:&mut Connection,u:&Value,token:&str,b:&Value)->Result<Value>{
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    admin_current(&tx,u,token)?;
    let key=n(b,"requestId");
    let changed=tx.execute("UPDATE password_requests SET state='rejected',handled_by=?,handled_at=? WHERE id=? AND state='pending'",
                           rusqlite::params![text(u,"id"),now(),key])?;
    if changed!=1{return Err(Error::new(409,"Yêu cầu đã được xử lý."))}
    audit(&tx,&text(u,"id"),"Từ chối đặt lại mật khẩu",&format!("#{key}"))?;
    tx.commit()?;
    Ok(json!({"ok":true}))
}
pub fn reset(db:&mut Connection,u:&Value,token:&str,id:&str,b:&Value)->Result<Value>{
    if id==text(u,"id"){return Err(Error::bad("Hãy dùng chức năng đổi mật khẩu cho tài khoản hiện tại"))}
    let mut issued=vec![];let (h,until)=temporary_password(&id,b,&mut issued)?;
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;admin_current(&tx,u,token)?;
    if one(&tx,"SELECT 1 FROM users WHERE id=?",&[json!(id)])?.is_null(){return Err(Error::new(404,"Không có tài khoản này"))}
    let actor=text(u,"id");
    if b.get("requestId").is_some(){
        if b["verified"]!=true{return Err(Error::bad("Cần xác minh danh tính người yêu cầu."))}
        let changed=tx.execute("UPDATE password_requests SET state='approved',handled_by=?,handled_at=? WHERE id=? AND uid=? AND state='pending' AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1)",
            rusqlite::params![actor,now(),n(b,"requestId"),id,id])?;
        if changed!=1{return Err(Error::new(409,"Yêu cầu đã được xử lý hoặc tài khoản đã khóa."))}
    }else{
        tx.execute("UPDATE password_requests SET state='approved',handled_by=?,handled_at=? WHERE uid=? AND state='pending'",rusqlite::params![actor,now(),id])?;
    }
    exec(&tx,"UPDATE users SET hash=?,defhash=?,must=1,temp_until=? WHERE id=?",&[json!(h),json!(""),json!(until),json!(id)])?;exec(&tx,"DELETE FROM sessions WHERE uid=?",&[json!(id)])?;
    audit(&tx,&text(u,"id"),"Đặt lại mật khẩu",id)?;tx.commit()?;Ok(json!({"ok":1,"issued":issued}))
}
fn map_role(s:&str)->&'static str{match plain(s).as_str(){"quantri"|"admin"=>"admin","thukho"|"keeper"=>"keeper","nguoidung"|"chixem"|"user"|"viewer"=>"viewer",_=>""}}
pub fn upload(db:&mut Connection,u:&Value,token:&str,buf:&[u8])->Result<Value>{
    admin_current(db,u,token)?;
    let parsed=excel::parse(buf,"users","")?;
    if parsed.data.len()>2000{return Err(Error::new(413,"Tối đa 2.000 nhân viên mỗi lần nhập."))}
    let mut seen=HashSet::new();let mut errors=vec![];let(mut created,mut updated,mut error_count)=(0,0,0);
    let mut changes=vec![];let mut issued=vec![];
    const SNAPSHOT:&str="SELECT id,name,title,scope,role FROM users WHERE id=? COLLATE NOCASE";
    // Prepare bcrypt hashes without holding the SQLite write lock.
    for b in &parsed.data{
        let id=text(b,"id");let r=map_role(&text(b,"role"));let line=n(b,"_line");
        let result=(||->Result<()>{
            if !valid_id(&id){return Err(Error::bad("ID không hợp lệ"))}
            if !seen.insert(id.to_ascii_lowercase()){return Err(Error::bad("ID bị trùng trong file"))}
            if !role(r){return Err(Error::bad("Phân quyền không hợp lệ"))}
            let old=one(db,SNAPSHOT,&[json!(id)])?;
            check_retired_id(db,&id)?;
            let area=text(b,"scope");
            let scope=if area.trim().is_empty() {
                if old.is_null(){return Err(Error::bad("Tài khoản mới cần Khu vực hoặc TOÀN KHO."))}
                text(&old,"scope")
            }else if area.trim().to_uppercase()=="TOÀN KHO" {String::new()}else{scope_parse(&area)?};
            if old["id"]==u["id"] && (r!="admin" || scope!=text(&old,"scope")){
                return Err(Error::bad("Không thể hạ quyền hoặc đổi phạm vi chính mình."))
            }
            let keep=|key:&str,default:&str|{
                let v=field(&b[key],160);
                if !v.trim().is_empty(){v}else if old.is_null(){default.to_owned()}else{text(&old,key)}
            };
            let display=keep("name",&id);let title=keep("title","");
            let hashed=if old.is_null(){
                let pw=text(b,"pw");
                let input=if pw.is_empty(){json!({})}else{json!({"password":pw})};
                Some(temporary_password(&id,&input,&mut issued)?)
            }else{None};
            changes.push((id.clone(),old,display,title,r,scope,hashed));
            Ok(())
        })();
        match result{Ok(())=>{},Err(e) if e.0==axum::http::StatusCode::BAD_REQUEST=>{error_count+=1;if errors.len()<50{errors.push(json!({"line":line,"msg":format!("{id}: {}",text(&e.1,"error"))}))}},Err(e)=>return Err(e)}
    }
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    admin_current(&tx,u,token)?;
    for (id,old,display,title,r,scope,hashed) in changes{
        if one(&tx,SNAPSHOT,&[json!(id)])?!=old || count(&tx,"SELECT COUNT(*) n FROM deleted_user_ids WHERE id=?",&[json!(id)])?>0{
            return Err(Error::new(409,"Danh sách tài khoản đã thay đổi. Kiểm tra và nhập lại."))
        }
        if old["scope"]!=scope {audit(&tx,&text(u,"id"),"Nhập phạm vi Bin",&format!("{id} · {} → {scope}",text(&old,"scope")))?;}
        if let Some((h,until))=hashed{
            tx.execute("INSERT INTO users(id,name,title,hash,defhash,must,role,scope,active,temp_until) VALUES(?,?,?,?,'',1,?,?,1,?)",rusqlite::params![id,display,title,h,r,scope,until])?;
            created+=1;
        }else{
            tx.execute("UPDATE users SET name=?,title=?,role=?,scope=? WHERE id=?",rusqlite::params![display,title,r,scope,text(&old,"id")])?;
            if old["role"]!=r||old["scope"]!=scope{exec(&tx,"DELETE FROM sessions WHERE uid=?",&[old["id"].clone()])?;}
            updated+=1;
        }
    }
    audit(&tx,&text(u,"id"),"Nhập tài khoản",&format!("Tạo {created}, cập nhật {updated}, lỗi {error_count}"))?;
    tx.commit()?;
    Ok(json!({"created":created,"updated":updated,"errors":errors,"errorCount":error_count,"issued":issued}))
}

#[test]
fn limiter_separates_sources_with_account_backstop(){
    let l=Limiter::new().unwrap();
    for i in 0..5 {
        let keys=Limiter::keys(&i.to_string(),"Test");
        for _ in 0..5 {l.allowed(&keys).unwrap();}
        assert!(l.allowed(&keys).is_err());
    }
    assert!(l.allowed(&Limiter::keys("other","TEST")).is_err());
    l.allowed(&Limiter::keys("other","another")).unwrap();
}
