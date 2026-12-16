// Desktop only. Neither the recovery code nor the new password travels over HTTP.
use crate::{accounts, common::*, data};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde_json::{json, Value};
use std::{io::Read, path::Path};

const ELIGIBLE: &str = "SELECT count(*) FROM users WHERE id='admin' AND role='admin'
    AND active=1 AND scope='' AND (SELECT count(*) FROM users WHERE role='admin' AND active=1)=1";

// Called during migration, BEFORE creating a first admin in a new warehouse.
pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS admin_recovery(
            uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            digest TEXT NOT NULL, issued TEXT NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS clear_recovery_on_change
        AFTER UPDATE OF hash,role,scope,active ON users
        WHEN OLD.hash<>NEW.hash OR OLD.role<>NEW.role OR OLD.scope<>NEW.scope OR OLD.active<>NEW.active
        BEGIN
            DELETE FROM admin_recovery WHERE uid=OLD.id;
            UPDATE database_meta SET value='closed' WHERE key='legacy_recovery' AND OLD.id='admin';
        END;
        CREATE TRIGGER IF NOT EXISTS close_legacy_on_remove AFTER DELETE ON users
        WHEN OLD.id='admin' BEGIN
            UPDATE database_meta SET value='closed' WHERE key='legacy_recovery';
        END;
    ")?;
    let existing: i64 = db.query_row(ELIGIBLE, [], |r| r.get(0))?;
    db.execute("INSERT OR IGNORE INTO database_meta(key,value) VALUES('legacy_recovery',?)",
        [if existing==1 {"eligible"} else {"closed"}])?;
    Ok(())
}

fn eligible(db: &Connection) -> Result<bool> {
    Ok(db.query_row(ELIGIBLE, [], |r|r.get::<_,i64>(0))? == 1 &&
        db.query_row("SELECT EXISTS(SELECT 1 FROM database_meta WHERE key='legacy_recovery' AND value='eligible')
        AND NOT EXISTS(SELECT 1 FROM admin_recovery WHERE uid='admin')", [], |r|r.get(0))?)
}

fn deny() -> Error { Error::bad("Không thể xác minh. Kiểm tra ID, mã dự phòng hoặc quyền phê duyệt của IT.") }

fn new_code() -> String {
    let raw = hex::encode_upper(rand::random::<[u8;20]>());
    (0..8).map(|i| &raw[i*5..i*5+5]).collect::<Vec<_>>().join("-")
}
fn digest(code: &str) -> Result<String> {
    let raw = code.trim().replace('-', "").to_ascii_uppercase();
    if raw.len()!=40 || !raw.bytes().all(|b|b.is_ascii_hexdigit()) { return Err(deny()); }
    Ok(sha(raw.as_bytes()))
}

#[cfg(windows)]
mod approval;

// A ticket can only be constructed by the Windows check (or a unit test).
struct Approval(String);

pub async fn run(path: &Path) -> Result<Value> {
    let request: Value = serde_json::from_reader(std::io::stdin().lock().take(8192))
        .map_err(|_|Error::bad("Không đọc được yêu cầu khôi phục."))?;
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(std::time::Duration::from_secs(6))?;
    db.pragma_update(None,"foreign_keys","ON")?;
    let approval = if request["mode"]=="legacy" {
        if request["id"]!="admin" || !eligible(&db)? {
            return Err(Error::bad("Chỉ áp dụng một lần cho kho nâng cấp có duy nhất admin đang hoạt động, chưa thiết lập mã."))
        }
        #[cfg(windows)]
        { Some(approval::confirm(path).await?) }
        #[cfg(not(windows))]
        { return Err(deny()); }
    } else { None };
    apply(&mut db, path, &request, approval)
}

fn apply(db: &mut Connection, path: &Path, b: &Value, approval: Option<Approval>) -> Result<Value> {
    let id = text(b,"id");
    if !accounts::valid_id(&id) {return Err(deny())}
    let mode = text(b,"mode");
    let pw = text(b,"password");
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user = one(&tx,"SELECT hash FROM users WHERE id=? AND role='admin' AND active=1 AND scope=''", &[json!(id)])?;
    if user.is_null() {return Err(deny())}
    let old = text(&user,"hash");
    let actor = match mode.as_str() {
        "issue" => {
            let u = accounts::session(&tx, &text(b,"sid"), &["admin"], false)?;
            if u["id"]!=id || pw.len()>72 || !bcrypt::verify(&pw,&old).unwrap_or(false) {return Err(deny())}
            "Tạo mã dự phòng"
        }
        "code" => {
            let candidate = digest(&text(b,"code"))?;
            let stored = one(&tx,"SELECT digest FROM admin_recovery WHERE uid=?", &[json!(id)])?;
            let expected = text(&stored,"digest");
            if expected.len()!=candidate.len() || !openssl::memcmp::eq(expected.as_bytes(),candidate.as_bytes()) {
                return Err(deny())
            }
            "Khôi phục bằng mã dự phòng"
        }
        "legacy" if id=="admin" && approval.is_some() && eligible(&tx)? => "Khôi phục qua quản trị Windows",
        _ => return Err(deny())
    };
    let mut backup = None;
    if mode!="issue" {
        if !accounts::strong_password(&pw) || bcrypt::verify(&pw,&old).unwrap_or(true) {
            return Err(Error::bad("Dùng mật khẩu khác, từ 8 ký tự đến 72 byte, có chữ hoa, số và ký tự đặc biệt."))
        }
        let hashed = bcrypt::hash(&pw,10).map_err(Error::internal)?;
        // The reserved write lock prevents a second reset or a change during the verified snapshot.
        let folder = path.parent().ok_or_else(deny)?.join("SaoLuu");
        std::fs::create_dir_all(&folder)?;
        let dest = folder.join(format!("Kho-TruocKhoiPhuc-{}-{}.db", ms(),hex::encode(rand::random::<[u8;8]>())));
        data::backup(path,&dest).map_err(|_|Error::bad("Không sao lưu được kho. Chưa đổi mật khẩu. Kiểm tra dung lượng và quyền ghi."))?;
        backup=Some(dest);
        let n = tx.execute("UPDATE users SET hash=?1,defhash='',must=0,temp_until=NULL,activation_hash=NULL
            WHERE id=?2 AND hash=?3 AND active=1 AND role='admin' AND scope=''",params![hashed,id,old])?;
        if n!=1 {return Err(deny())}
        tx.execute("DELETE FROM sessions WHERE uid=?", [&id])?;
        tx.execute("DELETE FROM push_subscriptions WHERE uid=?", [&id])?;
        tx.execute("UPDATE password_requests SET state='changed',handled_by=uid,handled_at=?
            WHERE uid=? AND state='pending'",params![now(),id])?;
    }
    let code = new_code();
    tx.execute("INSERT OR REPLACE INTO admin_recovery(uid,digest,issued) VALUES(?,?,?)",
        params![id,digest(&code)?,now()])?;
    if id=="admin" {
        tx.execute("UPDATE database_meta SET value='closed' WHERE key='legacy_recovery'", [])?;
    }
    let target = match approval { Some(Approval(name))=>format!("{id} · Windows {name}"), None=>id.clone() };
    audit(&tx,&id,actor,&target)?;
    tx.commit()?;
    Ok(json!({"code":code,"backup":backup}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn upgrade_and_recovery_preserve_inventory_and_rotate_secrets() {
        let dir=std::env::temp_dir().join(format!("bnt-restore-{}",rand::random::<u64>()));
        fs::create_dir(&dir).unwrap();
        let path=dir.join("data.db");
        let mut db=data::connect(&path).unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        db.execute_batch("INSERT INTO users(id,name,hash,role) VALUES('admin','Kho','legacy','admin');
            INSERT INTO stock(material,qty) VALUES('SAP',37);
            INSERT INTO material_requests(owner,material,bin,uom,qty,created) VALUES('admin','SAP','B','EA',1,'T');
            INSERT INTO password_requests(uid,created) VALUES('admin','T');
            INSERT INTO sessions VALUES('old','admin',0);").unwrap();
        let previous=bcrypt::hash("Original!1",4).unwrap();
        db.execute("UPDATE users SET hash=?", [&previous]).unwrap();
        data::init(&path).unwrap();
        assert!(eligible(&db).unwrap());
        let legacy=json!({"id":"admin","mode":"legacy","password":"TestReset!123"});
        let approve=|| Some(Approval("IT-test".into()));
        assert!(apply(&mut db,&path,&legacy,None).is_err());
        let mut weak=legacy.clone();weak["password"]=json!("bad");
        assert!(apply(&mut db,&path,&weak,approve()).is_err());
        fs::write(dir.join("SaoLuu"),b"blocked").unwrap();
        assert!(apply(&mut db,&path,&legacy,approve()).is_err());
        assert!(eligible(&db).unwrap());
        fs::remove_file(dir.join("SaoLuu")).unwrap();
        let reply=apply(&mut db,&path,&legacy,approve()).unwrap();
        let snap=Connection::open(reply["backup"].as_str().unwrap()).unwrap();
        let admin_hash=|c:&Connection| c.query_row("SELECT hash FROM users WHERE id='admin'",[],|r|r.get::<_,String>(0)).unwrap();
        assert_eq!(admin_hash(&snap),previous);
        assert!(bcrypt::verify("TestReset!123", &admin_hash(&db)).unwrap());
        data::init(&path).unwrap();
        assert!(!eligible(&db).unwrap());
        assert!(apply(&mut db,&path,&legacy,approve()).is_err());
        assert_eq!(count(&db,"SELECT count(*) n FROM sessions",&[]).unwrap(),0);
        let mut req=json!({"id":"admin","mode":"code","code":"123","password":"NewStrong!42"});
        assert!(apply(&mut db,&path,&req,None).is_err());
        req["code"]=reply["code"].clone();
        let reset=apply(&mut db,&path,&req,None).unwrap();
        assert_ne!(reply["code"],reset["code"]);
        req["password"]=json!("AnotherTest!42");
        assert!(apply(&mut db,&path,&req,None).is_err());
        assert_eq!(count(&db,"SELECT count(*) n FROM material_requests",&[]).unwrap(),1);
        assert_eq!(count(&db,"SELECT count(*) n FROM stock WHERE qty=37",&[]).unwrap(),1);
        assert_eq!(count(&db,"SELECT count(*) n FROM password_requests WHERE state='changed'",&[]).unwrap(),1);
        assert_eq!(count(&db,"SELECT count(*) n FROM audit WHERE action LIKE 'Khôi phục%'",&[]).unwrap(),2);
        let sid="a".repeat(64);
        let issue=json!({"id":"admin","mode":"issue","password":"NewStrong!42","sid":sid});
        assert!(apply(&mut db,&path,&issue,None).is_err());
        db.execute("INSERT INTO sessions VALUES(?, 'admin', ?)",params![accounts::session_key(&sid),ms()+60000]).unwrap();
        let issued=apply(&mut db,&path,&issue,None).unwrap();
        assert_ne!(issued["code"],reset["code"]);
        db.execute("UPDATE users SET active=0 WHERE id='admin'",[]).unwrap();
        assert_eq!(count(&db,"SELECT count(*) n FROM admin_recovery",&[]).unwrap(),0);
        drop(snap);drop(db);
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn fresh_database_never_enables_legacy_approval() {
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!("schema.sql")).unwrap();
        initialize(&db).unwrap();
        db.execute_batch("INSERT INTO users(id,name,hash,role) VALUES('admin','Kho','new','admin')").unwrap();
        initialize(&db).unwrap();
        assert!(!eligible(&db).unwrap());
    }
}
