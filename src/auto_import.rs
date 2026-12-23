// Imports the newest LX02 workbook from a folder chosen on the host machine.
// Nothing is applied automatically when it would set a balance to zero.
use crate::{common::*, data, excel};
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const LIMIT: u64 = 30 * 1024 * 1024;
// Parentheses are not valid in an account ID, so this can never be a user.
const ACTOR: &str = "(tự động)";

pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS auto_imports(
            id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
            state TEXT NOT NULL CHECK(state IN ('pending','done','failed','rejected')),
            detail TEXT NOT NULL DEFAULT '', stats TEXT NOT NULL DEFAULT '{}',
            revision INTEGER NOT NULL, at TEXT NOT NULL, handled_by TEXT,
            modified INTEGER NOT NULL, import_id INTEGER
        );",
    )?;
    Ok(())
}

// Only the desktop application on the host writes this file.
fn folder(db_path: &Path) -> Option<PathBuf> {
    let config = db_path.parent().unwrap_or(Path::new(".")).join("import-folder.txt");
    let path = PathBuf::from(fs::read_to_string(config).ok()?.trim());
    path.is_absolute().then_some(path)
}

fn millis(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

type Stamp = (PathBuf, SystemTime, u64);

fn newest(folder: &Path) -> Result<Option<Stamp>> {
    let mut best: Option<Stamp> = None;
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        // Excel keeps a "~$" lock file beside an open workbook.
        if name.starts_with("~$") || !(name.ends_with(".xlsx") || name.ends_with(".xls")) {
            continue;
        }
        let meta = entry.metadata()?;
        if !meta.is_file() || !entry.file_type()?.is_file() {
            continue;
        }
        let modified = meta.modified()?;
        if best.as_ref().is_none_or(|b| modified > b.1) {
            best = Some((entry.path(), modified, meta.len()));
        }
    }
    Ok(best)
}

fn read(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::new(413, "File quá lớn (tối đa 30 MB)."));
    }
    Ok(bytes)
}

// Returns the last import and the age of its data. A folder import is as old as
// its workbook, not as its approval: a newer export may arrive before that click.
fn last_import(db: &Connection) -> Result<(i64, i64)> {
    let last = data::latest(db)?;
    let source = one(
        db,
        "SELECT modified FROM auto_imports WHERE import_id=? ORDER BY id DESC LIMIT 1",
        &[last["id"].clone()],
    )?;
    if !source.is_null() {
        return Ok((n(&last, "id"), n(&source, "modified")));
    }
    let at = chrono::DateTime::parse_from_rfc3339(&text(&last, "at"))
        .map(|t| t.timestamp_millis())
        .unwrap_or(0);
    Ok((n(&last, "id"), at))
}

fn apply(tx: &Connection, parsed: &excel::Parsed, file: &str, uid: &str) -> Result<(Value, i64)> {
    let stats = data::stock_plan(tx, &parsed.data, "", true)?;
    let at = now();
    let batch = data::append_batch(tx, "stock", &parsed.data, file, uid, "", &at, &stats, false)?;
    tx.execute(
        "INSERT INTO imports(file,rows,uid,at,scope,replaced,sheet,mode,added,updated,unchanged,zeroed,missing)
         VALUES(?,?,?,?,'',0,?,'merge',?,?,?,?,?)",
        params![file, parsed.data.len() as i64, uid, at, parsed.sheet, n(&stats, "added"), n(&stats, "updated"),
            n(&stats, "unchanged"), n(&stats, "zeroed"), n(&stats, "missing")],
    )?;
    let import = tx.last_insert_rowid();
    audit(tx, uid, "Nhập LX02", &format!("{file} · phiên {batch} · từ thư mục tự nhập"))?;
    Ok((stats, import))
}

#[derive(Default)]
pub struct Scanner {
    previous: Option<Stamp>,
    finished: Option<Stamp>,
}

impl Scanner {
    pub fn tick(&mut self, db_path: &Path) -> Result<()> {
        let Some(folder) = folder(db_path) else {
            *self = Self::default();
            return Ok(());
        };
        let found = newest(&folder)?;
        // Wait for two identical readings, so a file still being copied is skipped.
        let stable = found.is_some() && found == self.previous;
        self.previous = found.clone();
        if !stable || found == self.finished {
            return Ok(());
        }
        let Some((path, modified, _)) = &found else { return Ok(()) };
        process(db_path, path, *modified)?;
        self.finished = found;
        Ok(())
    }
}

fn process(db_path: &Path, path: &Path, modified: SystemTime) -> Result<()> {
    let mut db = data::connect(db_path)?;
    // A workbook older than the current stock would bring back old balances.
    if millis(modified) <= last_import(&db)?.1 {
        return Ok(());
    }
    let bytes = read(path)?;
    let digest = sha(&bytes);
    if count(&db, "SELECT COUNT(*) n FROM auto_imports WHERE digest=?", &[json!(digest)])? > 0 {
        return Ok(());
    }
    let file = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let parsed = excel::parse(&bytes, "stock", "");
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (revision, at) = last_import(&tx)?;
    if millis(modified) <= at {
        return Ok(());
    }
    let (state, detail, stats, import) = match &parsed {
        Err(e) => ("failed", text(&e.1, "error"), json!({}), None),
        Ok(p) => {
            let plan = data::stock_plan(&tx, &p.data, "", false)?;
            if n(&plan, "zeroed") > 0 {
                ("pending", format!("{} dòng tồn sẽ về 0. Cần xem và duyệt.", n(&plan, "zeroed")), plan, None)
            } else {
                let (stats, import) = apply(&tx, p, &file, ACTOR)?;
                ("done", String::new(), stats, Some(import))
            }
        }
    };
    // Only the newest file can be approved.
    tx.execute(
        "UPDATE auto_imports SET state='rejected',detail='Đã có file mới hơn.' WHERE state='pending'",
        [],
    )?;
    tx.execute(
        "INSERT INTO auto_imports(file,digest,state,detail,stats,revision,at,modified,import_id) VALUES(?,?,?,?,?,?,?,?,?)",
        params![file, digest, state, detail, stats.to_string(), revision, now(), millis(modified), import],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn status(db: &Connection, db_path: &Path, admin: bool) -> Result<Value> {
    let folder = folder(db_path);
    let mut list = rows(
        db,
        "SELECT id,file,state,detail,stats,at,handled_by FROM auto_imports ORDER BY id DESC LIMIT 20",
        &[],
    )?;
    for row in &mut list {
        row["stats"] = serde_json::from_str(&text(row, "stats")).unwrap_or(json!({}));
    }
    let mut result = json!({
        "enabled": folder.is_some(),
        "readable": folder.as_ref().is_some_and(|f| fs::read_dir(f).is_ok()),
        "rows": list
    });
    if admin {
        result["path"] = json!(folder.map(|f| f.to_string_lossy().into_owned()));
    }
    Ok(result)
}

pub fn decide(db: &mut Connection, db_path: &Path, token: &str, body: &Value) -> Result<Value> {
    let id = n(body, "id");
    let approve = body["action"] == "approve";
    if !approve && body["action"] != "reject" {
        return Err(Error::bad("Thao tác không hợp lệ."));
    }
    let gone = || Error::new(409, "Phiên này đã được xử lý hoặc có file mới hơn. Hãy tải lại.");
    let row = one(db, "SELECT file,digest FROM auto_imports WHERE id=? AND state='pending'", &[json!(id)])?;
    if row.is_null() {
        return Err(gone());
    }
    let file = text(&row, "file");
    let parsed = if approve {
        let folder = folder(db_path).ok_or_else(|| Error::new(409, "Thư mục tự nhập đã tắt."))?;
        let bytes = read(&folder.join(&file)).map_err(|_| Error::new(409, "Không đọc được file trong thư mục."))?;
        if sha(&bytes) != text(&row, "digest") {
            return Err(Error::new(409, "File đã thay đổi. Chờ ứng dụng kiểm tra lại rồi duyệt."));
        }
        Some(excel::parse(&bytes, "stock", "")?)
    } else {
        None
    };
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user = crate::accounts::session(&tx, token, &["admin", "keeper"], false)?;
    crate::require_global(&user)?;
    let uid = text(&user, "id");
    let current = one(&tx, "SELECT revision FROM auto_imports WHERE id=? AND state='pending'", &[json!(id)])?;
    if current.is_null() {
        return Err(gone());
    }
    let (state, done) = match &parsed {
        None => {
            audit(&tx, &uid, "Từ chối tự nhập LX02", &file)?;
            ("rejected", None)
        }
        Some(p) => {
            let (revision, _) = last_import(&tx)?;
            if revision != n(&current, "revision") {
                // The operator must see the effect on the current balances first.
                let plan = data::stock_plan(&tx, &p.data, "", false)?;
                tx.execute(
                    "UPDATE auto_imports SET stats=?,revision=?,detail=? WHERE id=?",
                    params![plan.to_string(), revision, format!("{} dòng tồn sẽ về 0. Cần xem và duyệt.", n(&plan, "zeroed")), id],
                )?;
                tx.commit()?;
                return Err(Error::new(409, "Tồn kho đã thay đổi từ lúc kiểm tra. Xem lại số liệu mới rồi duyệt."));
            }
            ("done", Some(apply(&tx, p, &file, &uid)?))
        }
    };
    tx.execute(
        "UPDATE auto_imports SET state=?1,handled_by=?2,detail='',stats=COALESCE(?3,stats),import_id=?4 WHERE id=?5",
        params![state, uid, done.as_ref().map(|d| d.0.to_string()), done.as_ref().map(|d| d.1), id],
    )?;
    tx.commit()?;
    Ok(json!({"ok":true}))
}
