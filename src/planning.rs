// Stock promised to open requests, and the list of materials to reorder.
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

fn suggested(available: f64, point: f64, lot: f64) -> f64 {
    ((point - available).max(lot) * 1e6).round() / 1e6
}

pub const REORDER_H: &[&str] = &[
    "Mã SAP", "Tên vật tư", "Mã phụ tùng", "Kiểu đặt hàng", "ĐVT", "Tồn SAP", "Đang giữ",
    "Tồn khả dụng", "Điểm đặt hàng lại", "Lô tối thiểu", "Đề xuất đặt", "Dùng TB/tháng", "Số ngày còn dùng",
];
const REORDER: &[&str] = &[
    "material", "descr", "part_no", "order_type", "uom", "qty", "held", "available",
    "reorder_point", "min_lot_size", "suggested", "monthly", "days",
];

pub fn reorder(db: &Connection) -> Result<Value> {
    let today = (chrono::Utc::now() + chrono::Duration::hours(7)).date_naive();
    let start = today.checked_sub_months(chrono::Months::new(12)).unwrap_or(today);
    let days = (today - start).num_days().max(1) as f64;
    let sql = format!(
        "WITH balances AS (
            SELECT material, MAX(COALESCE(descr,'')) descr, MAX(COALESCE(uom,'')) uom, SUM(qty) qty,
                COUNT(DISTINCT UPPER(TRIM(COALESCE(uom,'')))) units
            FROM stock WHERE material IN (SELECT key FROM material_planning WHERE reorder_point>0)
            GROUP BY material
        ), holds AS (
            SELECT r.material, SUM(r.qty) held FROM material_requests r WHERE {} GROUP BY r.material
        ), movements AS (
            SELECT material, UPPER(TRIM(uom)) unit, SUM(ABS(qty)) used FROM usage_history
            WHERE movement='201' AND posting>? AND posting<=? GROUP BY 1,2
        )
        SELECT b.*, p.part_no, p.order_type, p.reorder_point, p.min_lot_size,
            COALESCE(h.held,0) held, ROUND(b.qty-COALESCE(h.held,0),6) available, COALESCE(m.used,0) used
        FROM material_planning p JOIN balances b ON b.material=p.key
        LEFT JOIN holds h ON h.material=b.material
        LEFT JOIN movements m ON m.material=b.material AND m.unit=UPPER(TRIM(b.uom))
        WHERE p.reorder_point>0 AND b.qty-COALESCE(h.held,0)<p.reorder_point
        ORDER BY b.material LIMIT 20001",
        active_hold()
    );
    let mut list = rows(db, &sql, &[json!(start.to_string()), json!(today.to_string())])?;
    if list.len() > 20_000 {
        return Err(Error::new(413, "Danh sách vượt 20.000 mã. Kiểm tra lại dữ liệu điểm đặt hàng lại."));
    }
    let before = list.len();
    // One reorder point cannot be compared with balances in different units.
    list.retain(|r| n(r, "units") == 1);
    let skipped = before - list.len();
    for r in &mut list {
        let number = |key: &str| r[key].as_f64().unwrap_or(0.);
        let (available, used) = (number("available"), number("used"));
        let order = suggested(available, number("reorder_point"), number("min_lot_size"));
        r["suggested"] = json!(order);
        r["monthly"] = json!((used / 12. * 100.).round() / 100.);
        r["days"] = if used > 0. { json!((available.max(0.) * days / used * 10.).round() / 10.) } else { Value::Null };
    }
    list.sort_by(|a, b| {
        let left = |r: &Value| r["days"].as_f64().unwrap_or(f64::MAX);
        left(a).total_cmp(&left(b))
    });
    Ok(json!({"rows":list,"skipped":skipped}))
}

pub fn reorder_export(db: &Connection) -> Result<Vec<Vec<Value>>> {
    let list = reorder(db)?;
    Ok(list["rows"].as_array().into_iter().flatten().map(|r| arr(r, REORDER)).collect())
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
fn order_quantity_respects_minimum_lot() {
    assert_eq!(suggested(4., 10., 0.), 6.);
    assert_eq!(suggested(4., 10., 20.), 20.);
    assert_eq!(suggested(-2., 10., 5.), 12.);
}

#[test]
fn due_dates_are_optional_and_never_in_the_past() {
    assert_eq!(due_date(&json!({})).unwrap(), None);
    assert_eq!(due_date(&json!({"due_date":""})).unwrap(), Some(None));
    assert!(due_date(&json!({"due_date":"2020-01-01"})).is_err());
    assert!(due_date(&json!({"due_date":"2099-02-30"})).is_err());
    assert_eq!(due_date(&json!({"due_date":"2099-02-28"})).unwrap(), Some(Some("2099-02-28".to_owned())));
}
