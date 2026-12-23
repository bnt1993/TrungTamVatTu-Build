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
          WHERE i.at>r.transfer_changed_at AND bin_in_scope(r.bin,i.scope)))"
}

pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS ix_request_hold ON material_requests(material,bin,uom)
            WHERE deleted_by IS NULL AND cancelled_by IS NULL AND returned_by IS NULL;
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
