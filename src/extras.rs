// Notices for requesters, marked materials, request templates and the report.
use crate::common::*;
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::collections::HashSet;

const TODAY: &str = "date('now','+7 hours')";
const ON_LOAN: &str = "request_type='loan' AND confirmed_by IS NOT NULL AND returned_by IS NULL
    AND cancelled_by IS NULL AND deleted_by IS NULL AND due_date IS NOT NULL";

// Tell the requester what the warehouse did. The caller holds the write transaction.
pub fn tell_owner(db: &Connection, before: &Value, after: &Value, action: &str, reason: &str) -> Result<()> {
    let (id, cart) = (n(after, "id"), n(after, "cart_id"));
    let uid = text(after, "owner");
    let slip = if cart > 0 { format!("G{cart}") } else { id.to_string() };
    let amount = |r: &Value| format!("{} {}", r["qty"].as_f64().unwrap_or(0.), text(r, "uom"));
    let line = format!("Phiếu {slip} · {}: ", text(after, "material"));
    let (key, message) = match action {
        "confirm" if before["confirmed_by"].is_null() => {
            let mut message = format!("{line}đã duyệt {}.", amount(after));
            if cart > 0 {
                // One notice for the slip, however many lines are approved at once.
                let done = count(db, "SELECT COUNT(*) n FROM material_requests WHERE cart_id=? AND owner=?
                    AND confirmed_by IS NOT NULL AND cancelled_by IS NULL AND deleted_by IS NULL",
                    &[json!(cart), json!(uid)])?;
                if done > 1 { message = format!("Phiếu {slip}: đã duyệt {done} dòng."); }
            }
            (format!("confirm:{slip}"), message)
        }
        "confirm_part" => (format!("part:{id}"), format!("{line}cấp {} / {}, phần còn lại chờ kho.",
            after["qty"].as_f64().unwrap_or(0.), amount(before))),
        "cancel" => (format!("cancel:{id}"), format!("{line}đã bị hủy.")),
        "delete" => (format!("delete:{id}"), format!("{line}đã bị xóa. Lý do: {reason}")),
        "return" => (format!("return:{id}"), format!("{line}kho đã nhận lại {}.", amount(after))),
        "edit" if before["qty"] != after["qty"] => (format!("edit:{id}"),
            format!("{line}kho sửa số lượng từ {} thành {}.", before["qty"].as_f64().unwrap_or(0.), amount(after))),
        "edit" => (format!("edit:{id}"), format!("{line}kho đã sửa phiếu.")),
        _ => return Ok(()),
    };
    db.execute("INSERT INTO request_notices(uid,key,slip,message,at) VALUES(?,?,?,?,?)
        ON CONFLICT(uid,key) DO UPDATE SET message=excluded.message,at=excluded.at,seen=0",
        params![uid, key, slip, message, now()])?;
    db.execute("DELETE FROM request_notices WHERE uid=? AND at<?", params![uid, cutoff(60)])?;
    Ok(())
}

pub fn notices(db: &Connection, user: &Value) -> Result<Value> {
    let (uid, scope) = (user["id"].clone(), text(user, "scope"));
    let items = rows(db, "SELECT slip,message,at,seen FROM request_notices WHERE uid=? ORDER BY at DESC LIMIT 30", &[uid.clone()])?;
    let unread = count(db, "SELECT COUNT(*) n FROM request_notices WHERE uid=? AND seen=0", &[uid.clone()])?;
    // From the day before the due date until the material is returned.
    let loans = rows(db, &format!("SELECT id,cart_id,material,descr,qty,uom,due_date,due_date<{TODAY} late
        FROM material_requests WHERE owner=? AND {ON_LOAN} AND due_date<=date({TODAY},'+1 day')
        ORDER BY due_date,id LIMIT 50"), &[uid.clone()])?;
    let (visible, scope_args) = scope_sql(&scope, "s");
    let mut args = scope_args.clone();
    args.push(uid);
    let restocked = rows(db, &format!("SELECT m.material,MAX(s.descr) descr,SUM(s.qty) qty,MAX(s.uom) uom
        FROM material_marks m JOIN stock s ON s.material=m.material AND {visible}
        WHERE m.owner=? AND m.kind='watch' GROUP BY m.material HAVING SUM(s.qty)>0 LIMIT 50"), &args)?;
    let overdue = if user["role"] == "viewer" { 0 } else {
        let (bins, args) = scope_sql(&scope, "");
        count(db, &format!("SELECT COUNT(*) n FROM material_requests WHERE {ON_LOAN} AND due_date<{TODAY} AND {bins}"), &args)?
    };
    Ok(json!({"items":items,"unread":unread,"loans":loans,"restocked":restocked,"overdue":overdue}))
}

pub fn marks(db: &Connection, user: &Value) -> Result<Value> {
    Ok(json!(rows(db, "SELECT material,kind FROM material_marks WHERE owner=? ORDER BY material", &[user["id"].clone()])?))
}

pub fn templates(db: &Connection, user: &Value) -> Result<Value> {
    let mut list = rows(db, "SELECT id,name,note,items,updated FROM request_templates WHERE owner=? ORDER BY name COLLATE NOCASE", &[user["id"].clone()])?;
    for row in &mut list {
        row["items"] = serde_json::from_str(&text(row, "items"))?;
    }
    Ok(json!(list))
}

pub fn write(db: &mut Connection, token: &str, path: &str, body: &Value) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user = crate::accounts::session(&tx, token, &[], false)?;
    let result = match path {
        "/api/notices" => {
            // Notices that arrive after the list was shown stay unread.
            tx.execute("UPDATE request_notices SET seen=1 WHERE uid=? AND at<=?",
                params![text(&user, "id"), text(body, "until")])?;
            json!({"ok":true})
        }
        "/api/marks" => mark(&tx, &user, body)?,
        _ => template(&tx, &user, body)?,
    };
    tx.commit()?;
    Ok(result)
}

fn mark(db: &Connection, user: &Value, body: &Value) -> Result<Value> {
    let owner = text(user, "id");
    let material = text(body, "material");
    let kind = body["kind"].as_str().filter(|k| matches!(*k, "star" | "watch"))
        .ok_or_else(|| Error::bad("Loại đánh dấu không hợp lệ."))?;
    if body["on"] != true {
        db.execute("DELETE FROM material_marks WHERE owner=? AND kind=? AND material=?", params![owner, kind, material])?;
        return Ok(json!({"ok":true}));
    }
    let (visible, mut args) = scope_sql(&text(user, "scope"), "");
    args.insert(0, json!(material));
    let found = rows(db, &format!("SELECT bin,qty,uom FROM stock WHERE material=? AND {visible} ORDER BY qty DESC"), &args)?;
    if found.is_empty() {
        return Err(Error::new(404, "Không tìm thấy mã này trong tồn kho."));
    }
    if kind == "watch" && found.iter().filter_map(|r| r["qty"].as_f64()).sum::<f64>() > 0. {
        return Err(Error::new(409, format!("Mã này đang còn {} {} ở Bin {}.",
            found[0]["qty"].as_f64().unwrap_or(0.), text(&found[0], "uom"), text(&found[0], "bin"))));
    }
    if count(db, "SELECT COUNT(*) n FROM material_marks WHERE owner=? AND kind=?", &[json!(owner), json!(kind)])? >= 500 {
        return Err(Error::bad("Tối đa 500 mã. Hãy bỏ bớt trước khi thêm."));
    }
    db.execute("INSERT OR IGNORE INTO material_marks(owner,kind,material) VALUES(?,?,?)", params![owner, kind, material])?;
    Ok(json!({"ok":true}))
}

fn template(db: &Connection, user: &Value, body: &Value) -> Result<Value> {
    let owner = text(user, "id");
    match body["action"].as_str() {
        Some("delete") => {
            if db.execute("DELETE FROM request_templates WHERE owner=? AND id=?", params![owner, n(body, "id")])? != 1 {
                return Err(Error::new(404, "Không tìm thấy phiếu mẫu."));
            }
            return Ok(json!({"ok":true}));
        }
        Some("save") => {}
        _ => return Err(Error::bad("Thao tác phiếu mẫu không hợp lệ.")),
    }
    let name = text(body, "name").trim().to_owned();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(Error::bad("Tên phiếu mẫu từ 1 đến 80 ký tự."));
    }
    let note = text(body, "note").trim().to_owned();
    if note.chars().count() > 500 {
        return Err(Error::bad("Ghi chú tối đa 500 ký tự."));
    }
    let list = body["items"].as_array().filter(|v| !v.is_empty() && v.len() <= 50)
        .ok_or_else(|| Error::bad("Phiếu mẫu cần từ 1 đến 50 dòng."))?;
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for item in list {
        let (material, bin, uom) = (text(item, "material"), text(item, "bin"), text(item, "uom"));
        let qty = item["qty"].as_f64().filter(|q| q.is_finite() && *q > 0.);
        let loan = item["request_type"] == "loan";
        if material.is_empty() || qty.is_none() || [&material, &bin, &uom].iter().any(|s| s.chars().count() > 80)
            || !(loan || item["request_type"] == "receive") || !seen.insert((material.clone(), bin.clone(), uom.clone())) {
            return Err(Error::bad("Phiếu mẫu có dòng không hợp lệ hoặc bị trùng."));
        }
        let days = item["days"].as_i64().filter(|d| loan && (0..=3650).contains(d));
        items.push(json!({"material":material,"bin":bin,"uom":uom,"qty":qty,"descr":field(&item["descr"], 200),
            "request_type":item["request_type"],"days":days}));
    }
    let known = !one(db, "SELECT 1 FROM request_templates WHERE owner=? AND name=?", &[json!(owner), json!(name)])?.is_null();
    if known && body["replace"] != true {
        return Err(Error(axum::http::StatusCode::CONFLICT, json!({"error":"Đã có phiếu mẫu cùng tên.","exists":true})));
    }
    if !known && count(db, "SELECT COUNT(*) n FROM request_templates WHERE owner=?", &[json!(owner)])? >= 50 {
        return Err(Error::bad("Tối đa 50 phiếu mẫu. Hãy xóa bớt trước khi thêm."));
    }
    db.execute("INSERT INTO request_templates(owner,name,note,items,updated) VALUES(?,?,?,?,?)
        ON CONFLICT(owner,name) DO UPDATE SET note=excluded.note,items=excluded.items,updated=excluded.updated",
        params![owner, name, note, json!(items).to_string(), now()])?;
    Ok(json!({"ok":true,"count":items.len()}))
}

// What was handed over in one week (Monday to Sunday) or month, and who returned late.
pub fn report(db: &Connection, period: &str, day: &str, hall: &str, scope: &str, limit: i64) -> Result<Value> {
    use chrono::{Datelike, Duration, Months, NaiveDate};
    let bad = || Error::bad("Kỳ báo cáo không hợp lệ.");
    let today = (chrono::Utc::now() + Duration::hours(7)).date_naive();
    let day = if day.is_empty() { today } else { NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|_| bad())? };
    let (start, end) = match period {
        "week" => {
            let monday = day.checked_sub_signed(Duration::days(day.weekday().num_days_from_monday().into())).ok_or_else(bad)?;
            (monday, monday.checked_add_signed(Duration::days(7)).ok_or_else(bad)?)
        }
        "" | "month" => {
            let first = day.with_day(1).ok_or_else(bad)?;
            (first, first.checked_add_months(Months::new(1)).ok_or_else(bad)?)
        }
        _ => return Err(bad()),
    };
    // Each hall is one SAP storage location; the warehouse has a single plant.
    if !matches!(hall, "" | "8000" | "8001") {
        return Err(Error::bad("Hall không hợp lệ."));
    }
    let (visible, bins) = scope_sql(scope, "r");
    let base = format!("FROM material_requests r WHERE r.confirmed_by IS NOT NULL AND r.cancelled_by IS NULL AND r.deleted_by IS NULL
        AND {visible} AND (?='' OR EXISTS (SELECT 1 FROM stock s WHERE s.material=r.material AND s.bin=r.bin AND s.sloc=?))");
    let with = |more: &[Value]| {
        let mut args = bins.clone();
        args.extend([json!(hall), json!(hall)]);
        args.extend_from_slice(more);
        args
    };
    let handed = |kind: &str| rows(db, &format!("SELECT r.material,MAX(r.descr) descr,r.uom,COUNT(*) times,SUM(r.qty) qty,
        SUM(CASE WHEN r.returned_by IS NULL THEN r.qty ELSE 0 END) open {base}
        AND r.request_type=? AND date(r.confirmed_at,'+7 hours')>=? AND date(r.confirmed_at,'+7 hours')<?
        GROUP BY r.material,r.uom ORDER BY times DESC,qty DESC,r.material LIMIT ?"),
        &with(&[json!(kind), json!(start.to_string()), json!(end.to_string()), json!(limit)]));
    // Late at any time in the period, also when the due date was earlier.
    let back = format!("COALESCE(date(r.returned_at,'+7 hours'),{TODAY})");
    let late = rows(db, &format!("SELECT r.owner,MAX(r.owner_label) label,COUNT(*) late,SUM(r.returned_by IS NULL) open,
        CAST(MAX(julianday({back})-julianday(r.due_date)) AS INTEGER) days {base}
        AND r.request_type='loan' AND r.due_date<? AND {back}>r.due_date AND {back}>=?
        GROUP BY r.owner ORDER BY open DESC,days DESC,r.owner LIMIT ?"),
        &with(&[json!(end.to_string()), json!(start.to_string()), json!(limit)]))?;
    let last = end.pred_opt().ok_or_else(bad)?;
    Ok(json!({"period":if period == "week" { "week" } else { "month" },"from":start.to_string(),"to":last.to_string(),
        "hall":hall,"received":handed("receive")?,"borrowed":handed("loan")?,"late":late}))
}

pub fn report_book(report: &Value) -> Result<Vec<u8>> {
    let table = |key: &str, columns: &[&str]| -> Vec<Vec<Value>> {
        report[key].as_array().into_iter().flatten().map(|r| arr(r, columns)).collect()
    };
    crate::excel::book(&[
        ("Vật tư đã nhận", vec!["Mã SAP", "Tên vật tư", "Số phiếu", "Số lượng", "ĐVT"],
            table("received", &["material", "descr", "times", "qty", "uom"])),
        ("Vật tư đã mượn", vec!["Mã SAP", "Tên vật tư", "Số phiếu", "Số lượng", "ĐVT", "Chưa trả"],
            table("borrowed", &["material", "descr", "times", "qty", "uom", "open"])),
        ("Người mượn trả trễ", vec!["Người mượn", "Số phiếu trễ", "Chưa trả", "Trễ lâu nhất (ngày)"],
            table("late", &["label", "late", "open", "days"])),
    ])
}

#[test]
fn report_counts_handed_over_materials_and_late_loans() {
    let dir = std::env::temp_dir().join(format!("lx02-report-{}", hex::encode(rand::random::<[u8; 8]>())));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("data.db");
    crate::data::init(&path).unwrap();
    {
        let db = crate::data::connect(&path).unwrap();
        db.execute_batch("INSERT INTO stock(material,plant,sloc,bin,qty,uom) VALUES('A','P','8000','01-A',5,'PC'),('B','8000','8001','02-A',5,'PC');").unwrap();
        let add = |owner: &str, material: &str, kind: &str, qty: f64, confirmed: Option<&str>, due: Option<&str>, back: Option<&str>, cancelled: Option<&str>| {
            db.execute("INSERT INTO material_requests(owner,owner_label,material,bin,uom,qty,created,request_type,confirmed_by,confirmed_at,due_date,returned_by,returned_at,cancelled_by)
                VALUES(?1,?1,?2,CASE ?2 WHEN 'A' THEN '01-A' ELSE '02-A' END,'PC',?3,'2026-03-01',?4,CASE WHEN ?5 IS NULL THEN NULL ELSE 'k' END,?5,?6,CASE WHEN ?7 IS NULL THEN NULL ELSE 'k' END,?7,?8)",
                params![owner, material, qty, kind, confirmed, due, back, cancelled]).unwrap();
        };
        // 17:30 UTC on Sunday 8 March is already Monday in Vietnam.
        add("u", "A", "receive", 2., Some("2026-03-08T17:30:00.000Z"), None, None, None);
        add("u", "A", "receive", 1., Some("2026-03-31T10:00:00.000Z"), None, None, None);
        add("u", "B", "receive", 9., Some("2026-04-01T10:00:00.000Z"), None, None, None);
        add("u", "B", "receive", 9., Some("2026-03-10T10:00:00.000Z"), None, None, Some("k"));
        add("u", "B", "receive", 9., None, None, None, None);
        add("u", "B", "loan", 4., Some("2026-03-10T10:00:00.000Z"), Some("2026-03-12"), Some("2026-03-14T18:00:00.000Z"), None);
        add("v", "A", "loan", 3., Some("2026-03-10T10:00:00.000Z"), Some("2026-03-20"), None, None);
        add("w", "A", "loan", 1., Some("2026-03-10T10:00:00.000Z"), Some("2026-03-20"), Some("2026-03-20T10:00:00.000Z"), None);
        let get = |period: &str, day: &str, hall: &str, scope: &str| {
            let r = report(&db, period, day, hall, scope, 50).unwrap();
            let names = |list: &str, key: &str| r[list].as_array().unwrap().iter().map(|x| format!("{}={}", text(x, key),
                if list == "late" { x["late"].clone() } else { x["qty"].clone() })).collect::<Vec<_>>().join(" ");
            [names("received", "material"), names("borrowed", "material"), names("late", "owner"), format!("{} {}", text(&r, "from"), text(&r, "to"))]
        };
        assert_eq!(get("month", "2026-03-15", "", ""), ["A=3.0", "A=4.0 B=4.0", "v=1 u=1", "2026-03-01 2026-03-31"]);
        assert_eq!(get("week", "2026-03-11", "", ""), ["A=2.0", "A=4.0 B=4.0", "u=1", "2026-03-09 2026-03-15"]);
        assert_eq!(get("week", "2026-03-08", "", "")[0], "");
        assert_eq!(get("month", "2026-03-15", "8000", "")[..3], ["A=3.0", "A=4.0", "v=1"]);
        // A plant with the same number as a hall is ignored.
        assert_eq!(get("month", "2026-03-15", "8001", "")[..3], ["", "B=4.0", "u=1"]);
        assert_eq!(get("month", "2026-03-15", "", "02")[..3], ["", "B=4.0", "u=1"]);
        // Still not returned, so it is late in every later period, but not before.
        assert_eq!(get("month", "2026-04-15", "", "")[2], "v=1");
        assert_eq!(get("month", "2026-02-15", "", "")[2], "");
        let r = report(&db, "month", "2026-03-15", "", "", 50).unwrap();
        assert_eq!((r["borrowed"][0]["open"].as_f64(), n(&r["late"][1], "days")), (Some(3.), 3));
        assert!(report_book(&r).unwrap().starts_with(b"PK"));
        for (period, day, hall) in [("year", "", ""), ("week", "2026-13-01", ""), ("month", "", "9")] {
            assert!(report(&db, period, day, hall, "", 50).is_err());
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
}
