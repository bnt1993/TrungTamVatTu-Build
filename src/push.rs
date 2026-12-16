use crate::{common::*,data};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD,Engine};
use futures_util::{stream,StreamExt};
use isahc::config::{Configurable,RedirectPolicy};
use rusqlite::{Connection,TransactionBehavior};
use serde_json::{json,Value};
use std::{error::Error as StdError,fs::OpenOptions,io::Write,path::{Path,PathBuf},sync::Arc,time::Duration};
use web_push::{ContentEncoding,IsahcWebPushClient,PartialVapidSignatureBuilder,SubscriptionInfo,
    VapidSignatureBuilder,WebPushClient,WebPushError,WebPushMessageBuilder};

const TTL_SECONDS:u32=900;
const MAX_ATTEMPTS:i64=6;
const LEASE_MS:i64=30_000;
const REQUEST_TIMEOUT:Duration=Duration::from_secs(8);

pub struct Config{
    signing:PartialVapidSignatureBuilder,
    pub public_key:String,
    contact:String,
    client:IsahcWebPushClient,
}
impl Config{
    pub fn from_env(secure:bool,origin:Option<&str>)->std::result::Result<Option<Self>,Box<dyn StdError>>{
        let Some(path)=std::env::var_os("WEB_PUSH_KEY_FILE") else{return Ok(None)};
        let origin=origin.and_then(|value|url::Url::parse(value).ok()).filter(|url|url.scheme()=="https")
            .filter(|_|secure).ok_or("Web Push cần APP_ORIGIN=https://… và COOKIE_SECURE=1.")?;
        let encoded=std::fs::read_to_string(path)?;
        let signing=VapidSignatureBuilder::from_base64_no_sub(encoded.trim())
            .map_err(|_|"File khóa Web Push không hợp lệ.")?;
        let public_key=URL_SAFE_NO_PAD.encode(signing.get_public_key());
        let contact=origin.origin().ascii_serialization();
        let client=isahc::HttpClient::builder().redirect_policy(RedirectPolicy::None)
            .timeout(REQUEST_TIMEOUT).build()?;
        Ok(Some(Self{signing,public_key,contact,client:client.into()}))
    }
}

pub fn generate_key(path:&Path)->std::result::Result<(),Box<dyn StdError>>{
    let encoded=loop{
        let encoded=URL_SAFE_NO_PAD.encode(rand::random::<[u8;32]>());
        if VapidSignatureBuilder::from_base64_no_sub(&encoded).is_ok(){break encoded}
    };
    let mut options=OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]{
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    writeln!(options.open(path)?,"{encoded}")?;
    Ok(())
}

fn endpoint_supported(s:&str)->bool{
    let Some(token)=s.strip_prefix("https://fcm.googleapis.com/fcm/send/") else{return false};
    (1..=2048).contains(&token.len())&&token.bytes().all(|b|b.is_ascii_alphanumeric()||b"-_:".contains(&b))
}

pub fn configure_device(db:&mut Connection,uid:&str,body:&Value,enabled:bool)->Result<Value>{
    let endpoint=body["endpoint"].as_str().filter(|endpoint|endpoint_supported(endpoint))
        .ok_or_else(||Error::bad("Thiết bị chưa được hỗ trợ. Hãy mở app bằng Chrome trên Android."))?;
    match body["action"].as_str(){
        Some("status")=>{
            let active=count(db,"SELECT COUNT(*) n FROM push_subscriptions WHERE endpoint=? AND uid=?",
                &[json!(endpoint),json!(uid)])?>0;
            Ok(json!({"active":active&&enabled}))
        },
        Some("disable")=>{remove_device(db,uid,endpoint)?;Ok(json!({"active":false}))},
        Some("enable") if enabled=>{
            let key=|name:&str,len:usize|{
                let encoded=body["keys"][name].as_str().filter(|s|s.len()<=100)?;
                let bytes=URL_SAFE_NO_PAD.decode(encoded).ok()?;
                if bytes.len()!=len || (name=="p256dh"&&bytes[0]!=4){return None}
                Some(encoded)
            };
            let p256dh=key("p256dh",65).ok_or_else(||Error::bad("Khóa đăng ký trình duyệt không hợp lệ."))?;
            let auth=key("auth",16).ok_or_else(||Error::bad("Khóa xác thực trình duyệt không hợp lệ."))?;
            let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute("DELETE FROM push_subscriptions WHERE endpoint=? AND uid<>?",[endpoint,uid])?;
            let devices:i64=tx.query_row("SELECT COUNT(*) FROM push_subscriptions WHERE uid=? AND endpoint<>?",
                [uid,endpoint],|row|row.get(0))?;
            if devices>=20{return Err(Error::new(409,"Tài khoản đã đăng ký 20 trình duyệt nhận thông báo."))}
            tx.execute("INSERT INTO push_subscriptions(endpoint,uid,p256dh,auth) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth",
                rusqlite::params![endpoint,uid,p256dh,auth])?;
            tx.commit()?;
            Ok(json!({"active":true}))
        },
        Some("enable")=>Err(Error::new(503,"Máy chủ chưa bật Web Push.")),
        _=>Err(Error::bad("Thao tác thông báo không hợp lệ.")),
    }
}

pub fn remove_device(db:&Connection,uid:&str,endpoint:&str)->Result<()>{
    db.execute("DELETE FROM push_subscriptions WHERE uid=? AND endpoint=?",[uid,endpoint])?;
    Ok(())
}

pub fn enqueue(db:&Connection,request_id:i64,bin:&str)->Result<()>{
    let subscribers=rows(db,"SELECT s.endpoint,u.scope FROM push_subscriptions s JOIN users u ON u.id=s.uid WHERE u.role='keeper' AND u.active=1 AND u.must=0",&[])?;
    let now=ms();
    let mut insert=db.prepare_cached("INSERT INTO push_outbox(request_id,endpoint,next_ms,expires_ms) VALUES(?,?,?,?)")?;
    for row in subscribers{
        if in_scope(bin,&text(&row,"scope")){
            insert.execute(rusqlite::params![request_id,text(&row,"endpoint"),now,now+i64::from(TTL_SECONDS)*1000])?;
        }
    }
    Ok(())
}

fn claim(path:&Path)->Result<Vec<Value>>{
    let mut db=data::connect(path)?;
    let now=ms();
    // Avoid taking a write lock just to check an idle queue.
    if count(&db,"SELECT COUNT(*) n FROM push_outbox WHERE next_ms<=?",&[json!(now)])?==0{return Ok(vec![])}
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute("DELETE FROM push_outbox WHERE expires_ms<=? OR (next_ms<=? AND attempts>=?)",
        rusqlite::params![now,now,MAX_ATTEMPTS])?;
    let jobs=rows(&tx,"SELECT j.id,j.request_id,j.attempts,j.expires_ms,s.endpoint,s.uid,s.p256dh,s.auth,
        u.scope,u.role,u.active,u.must,r.owner,COALESCE(r.owner_label,r.owner) AS owner_label,r.material,r.qty,r.uom,r.bin,r.confirmed_by,r.cancelled_by,r.deleted_by
        FROM push_outbox j JOIN push_subscriptions s ON s.endpoint=j.endpoint
        JOIN users u ON u.id=s.uid JOIN material_requests r ON r.id=j.request_id
        WHERE j.next_ms<=? ORDER BY j.next_ms,j.id LIMIT 16",&[json!(now)])?;
    let mut valid=Vec::new();
    for job in jobs{
        let id=n(&job,"id");
        if text(&job,"role")=="keeper"&&n(&job,"active")==1&&n(&job,"must")==0
            &&job["confirmed_by"].is_null()&&job["cancelled_by"].is_null()&&job["deleted_by"].is_null()
            &&in_scope(&text(&job,"bin"),&text(&job,"scope"))&&endpoint_supported(&text(&job,"endpoint")){
            tx.execute("UPDATE push_outbox SET attempts=attempts+1,next_ms=? WHERE id=?",rusqlite::params![now+LEASE_MS,id])?;
            valid.push(job);
        }else{
            tx.execute("DELETE FROM push_outbox WHERE id=?",[id])?;
        }
    }
    tx.commit()?;
    Ok(valid)
}

enum Delivery{Sent,Expired,Retry(Duration),Dropped}
async fn deliver(config:&Config,job:&Value)->Delivery{
    let endpoint=text(job,"endpoint");
    let subscription=SubscriptionInfo::new(endpoint,text(job,"p256dh"),text(job,"auth"));
    let mut signature=config.signing.clone().add_sub_info(&subscription);
    signature.add_claim("sub",config.contact.clone());
    let mut builder=WebPushMessageBuilder::new(&subscription);
    let Ok(signature)=signature.build() else{return Delivery::Dropped};
    builder.set_vapid_signature(signature);
    builder.set_ttl(((n(job,"expires_ms")-ms()).max(0)/1000) as u32);
    builder.set_topic(format!("request-{}",n(job,"request_id")));
    let label=|field:&str,limit:usize|text(job,field).chars()
        .filter(|c|!c.is_control()).take(limit).collect::<String>();
    let payload=json!({
        "id":n(job,"request_id"),
        "owner":label("owner_label",193),
        "sap":label("material",80),
        "quantity":job["qty"],
        "unit":label("uom",32),
        "bin":label("bin",80),
    }).to_string();
    builder.set_payload(ContentEncoding::Aes128Gcm,payload.as_bytes());
    let Ok(message)=builder.build() else{return Delivery::Dropped};
    match config.client.send(message).await{
        Ok(())=>Delivery::Sent,
        Err(WebPushError::EndpointNotFound(_)|WebPushError::EndpointNotValid(_))=>Delivery::Expired,
        Err(WebPushError::BadRequest(_)|WebPushError::Unauthorized(_)|WebPushError::InvalidCryptoKeys)=>Delivery::Dropped,
        Err(WebPushError::ServerError{retry_after:Some(delay),..})=>Delivery::Retry(delay),
        Err(_)=>Delivery::Retry(Duration::ZERO),
    }
}

fn finish(path:&Path,job:&Value,outcome:Delivery)->Result<()>{
    let db=data::connect(path)?;
    let id=n(job,"id");
    match outcome{
        Delivery::Expired=>{
            db.execute("DELETE FROM push_subscriptions WHERE endpoint=? AND uid=? AND p256dh=? AND auth=?",
                rusqlite::params![text(job,"endpoint"),text(job,"uid"),text(job,"p256dh"),text(job,"auth")])?;
            db.execute("DELETE FROM push_outbox WHERE id=?",[id])?;
        },
        Delivery::Retry(delay) if n(job,"attempts")+1<MAX_ATTEMPTS=>{
            let backoff=10_000_i64<<n(job,"attempts").clamp(0,5);
            let delay=backoff.max(delay.as_millis().min(u128::from(TTL_SECONDS)*1000) as i64);
            db.execute("UPDATE push_outbox SET next_ms=? WHERE id=?",rusqlite::params![ms()+delay,id])?;
        },
        Delivery::Dropped|Delivery::Retry(_)=>{
            eprintln!("Không gửi được Web Push cho một yêu cầu. Kiểm tra cấu hình khóa và kết nối FCM.");
            db.execute("DELETE FROM push_outbox WHERE id=?",[id])?;
        },
        Delivery::Sent=>{db.execute("DELETE FROM push_outbox WHERE id=?",[id])?;},
    }
    Ok(())
}

pub async fn worker(path:PathBuf,config:Arc<Config>){
    let mut ticker=tokio::time::interval(Duration::from_secs(2));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop{
        ticker.tick().await;
        let db_path=path.clone();
        let Ok(Ok(jobs))=tokio::task::spawn_blocking(move||claim(&db_path)).await else{
            eprintln!("Không thể đọc hàng đợi Web Push.");
            continue
        };
        let outcomes=stream::iter(jobs).map(|job|{
            let config=&config;
            async move{let result=deliver(config,&job).await;(job,result)}
        }).buffer_unordered(8).collect::<Vec<_>>().await;
        if outcomes.is_empty(){continue}
        let db_path=path.clone();
        let result=tokio::task::spawn_blocking(move||->Result<()>{
            for (job,result) in outcomes{finish(&db_path,&job,result)?;}
            Ok(())
        }).await;
        if !matches!(result,Ok(Ok(()))){eprintln!("Không thể cập nhật hàng đợi Web Push.");}
    }
}

#[cfg(test)]
mod tests{
    use super::*;

    #[test]
    fn filters_notification_endpoints(){
        assert!(endpoint_supported("https://fcm.googleapis.com/fcm/send/a:B_0-2"));
        for invalid in ["https://fcm.googleapis.com.evil.test/fcm/send/test",
            "https://fcm.googleapis.com/fcm/send/test?url=other",
            "https://fcm.googleapis.com/fcm/send/../test",
            "http://fcm.googleapis.com/fcm/send/test"]{
            assert!(!endpoint_supported(invalid));
        }
    }

    #[test]
    fn queue_preserves_scope_and_discards_confirmed_requests(){
        let file=std::env::temp_dir().join(format!("lx02-push-{}.db",rand::random::<u64>()));
        {
            let db=data::connect(&file).unwrap();
            db.execute_batch(include_str!("schema.sql")).unwrap();
            db.execute("ALTER TABLE users ADD COLUMN must INTEGER NOT NULL DEFAULT 0",[]).unwrap();
            db.execute("ALTER TABLE material_requests ADD COLUMN deleted_by TEXT",[]).unwrap();
            db.execute("ALTER TABLE material_requests ADD COLUMN cancelled_by TEXT",[]).unwrap();
            db.execute("ALTER TABLE material_requests ADD COLUMN owner_label TEXT",[]).unwrap();
            for (uid,role,scope,active) in [("full","keeper","",1),("inside","keeper","BIN",1),
                ("outside","keeper","OTHER",1),("disabled","keeper","",0),("viewer","viewer","",1)]{
                db.execute("INSERT INTO users(id,name,hash,role,scope,active) VALUES(?,?,'',?,?,?)",
                    rusqlite::params![uid,uid,role,scope,active]).unwrap();
                let endpoint=format!("https://fcm.googleapis.com/fcm/send/{uid}");
                db.execute("INSERT INTO push_subscriptions(endpoint,uid,p256dh,auth) VALUES(?,?,'x','y')",
                    rusqlite::params![endpoint,uid]).unwrap();
            }
            db.execute("INSERT INTO material_requests(owner,material,bin,uom,qty,created) VALUES('viewer','M1','BIN01','EA',1,'')",[]).unwrap();
            let id=db.last_insert_rowid();
            enqueue(&db,id,"BIN01").unwrap();
            let jobs=claim(&file).unwrap();
            assert_eq!(jobs.len(),2);
            assert_eq!(jobs[0]["owner"],"viewer");
            assert_eq!(jobs[0]["material"],"M1");
            assert_eq!(jobs[0]["bin"],"BIN01");
            assert_eq!(jobs[0]["qty"].as_f64(),Some(1.0));
            let mut recipients=jobs.iter().map(|job|text(job,"uid")).collect::<Vec<_>>();
            recipients.sort();
            assert_eq!(recipients,vec!["full","inside"]);
            assert!(claim(&file).unwrap().is_empty());
            db.execute("UPDATE material_requests SET confirmed_by='full' WHERE id=?",[id]).unwrap();
            db.execute("UPDATE push_outbox SET next_ms=0",[]).unwrap();
            assert!(claim(&file).unwrap().is_empty());
            assert_eq!(count(&db,"SELECT COUNT(*) n FROM push_outbox",&[]).unwrap(),0);
        }
        std::fs::remove_file(file).unwrap();
    }
}
