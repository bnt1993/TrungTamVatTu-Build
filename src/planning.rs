// Stock promised to open requests, and due dates of borrowed materials.
use crate::common::*;
use rusqlite::Connection;
use serde_json::{json, Value};

// A request holds stock from submission until it is deleted, cancelled or
// returned. A transferred request keeps its hold until a later LX02 import
// covering that Bin, because only then does the SAP balance include it.
// Requests older than the upgrade never hold stock.
fn active_hold() -> &'static str {
    "r.deleted_by IS NULL AND r.cancelled_by IS NULL AND r.returned_by IS NULL
     AND r.created>=(SELECT value FROM database_meta WHERE key='hold_since')
     AND (r.transferred=0 OR NOT EXISTS (SELECT 1 FROM imports i
          WHERE i.at>r.transfer_changed_at AND bin_in_scope(r.bin,i.scope)
          AND NOT EXISTS (SELECT 1 FROM auto_imports a WHERE a.import_id=i.id
               AND a.modified<=CAST((julianday(r.transfer_changed_at)-2440587.5)*86400000 AS INTEGER))))"
}

pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS ix_request_hold ON material_requests(material,bin,uom)
            WHERE deleted_by IS NULL AND cancelled_by IS NULL AND returned_by IS NULL;
         CREATE INDEX IF NOT EXISTS ix_open_loans ON material_requests(due_date)
            WHERE request_type='loan' AND returned_by IS NULL;
         CREATE INDEX IF NOT EXISTS ix_imports_at ON imports(at);",
    )?;
    db.execute("INSERT OR IGNORE INTO database_meta(key,value) VALUES('hold_since',?)", [now()])?;
    Ok(())
}

// The arguments are fixed SQL expressions, never user input.
pub fn held_sql(material: &str, bin: &str, uom: &str) -> String {
    format!(
        "(SELECT COALESCE(SUM(r.qty),0) FROM material_requests r WHERE r.material={material}
          AND r.bin={bin} AND r.uom={uom} AND {})",
        active_hold()
    )
}

// The page echoes this number back when the operator accepts an excess, so
// every caller must round it in the same way.
pub fn free(total: f64, held: f64) -> f64 {
    ((total - held) * 1e6).round() / 1e6
}

// None means that the material is no longer listed in this Bin and unit.
pub fn available(db: &Connection, material: &str, bin: &str, uom: &str) -> Result<Option<f64>> {
    let row = one(
        db,
        &format!(
            "SELECT SUM(qty) qty,{} held FROM stock
             WHERE material=?1 AND bin=?2 AND COALESCE(uom,'')=?3",
            held_sql("?1", "?2", "?3")
        ),
        &[json!(material), json!(bin), json!(uom)],
    )?;
    Ok(row["qty"].as_f64().map(|q| free(q, row["held"].as_f64().unwrap_or(0.))))
}

// Outer None: the client did not send a date. Inner None: the date was cleared.
pub fn due_date(body: &Value) -> Result<Option<Option<String>>> {
    let Some(value) = body.get("due_date") else { return Ok(None) };
    if value.is_null() || value == "" {
        return Ok(Some(None));
    }
    let today = (chrono::Utc::now() + chrono::Duration::hours(7)).date_naive().to_string();
    let date = value
        .as_str()
        .filter(|s| crate::excel::date_param(s) && **s >= *today)
        .ok_or_else(|| Error::bad("Hạn trả phải là ngày hợp lệ, từ hôm nay trở đi."))?;
    Ok(Some(Some(date.to_owned())))
}

#[test]
fn due_dates_are_optional_and_never_in_the_past() {
    assert_eq!(due_date(&json!({})).unwrap(), None);
    assert_eq!(due_date(&json!({"due_date":""})).unwrap(), Some(None));
    assert!(due_date(&json!({"due_date":"2020-01-01"})).is_err());
    assert!(due_date(&json!({"due_date":"2099-02-30"})).is_err());
    assert_eq!(due_date(&json!({"due_date":"2099-02-28"})).unwrap(), Some(Some("2099-02-28".to_owned())));
}

#[test]
fn a_folder_import_releases_a_transferred_hold_only_if_its_file_is_newer() {
    let dir = std::env::temp_dir().join(format!("lx02-hold-{}", hex::encode(rand::random::<[u8; 8]>())));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("data.db");
    crate::data::init(&path).unwrap();
    let db = crate::data::connect(&path).unwrap();
    db.execute_batch(
        "UPDATE database_meta SET value='2020-01-01T00:00:00.000Z' WHERE key='hold_since';
         INSERT INTO material_requests(owner,material,bin,uom,qty,created,transferred,transfer_changed_at)
             VALUES('u','M','A1','PC',3,'2026-01-01T08:00:00.000Z',1,'2026-01-01T09:00:00.000Z');
         INSERT INTO imports(id,file,rows,uid,at,scope) VALUES(1,'a.xlsx',1,'u','2026-01-01T10:00:00.000Z','');",
    )
    .unwrap();
    let held = || {
        let sql = format!("SELECT {} AS h", held_sql("'M'", "'A1'", "'PC'"));
        one(&db, &sql, &[]).unwrap()["h"].as_f64().unwrap()
    };
    let saved = |time: &str| chrono::DateTime::parse_from_rfc3339(time).unwrap().timestamp_millis();
    // Uploaded by hand: the import time is all that is known, as before.
    assert_eq!(held(), 0.);
    // The same import from a folder file that was saved before the transfer.
    db.execute(
        "INSERT INTO auto_imports(file,digest,state,revision,at,modified,import_id) VALUES('a.xlsx','d','done',0,'',?,1)",
        [saved("2026-01-01T08:30:00Z")],
    )
    .unwrap();
    assert_eq!(held(), 3.);
    db.execute("UPDATE auto_imports SET modified=?", [saved("2026-01-01T09:30:00Z")]).unwrap();
    assert_eq!(held(), 0.);
    drop(db);
    std::fs::remove_dir_all(&dir).unwrap();
}
