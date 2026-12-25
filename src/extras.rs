// Notices for requesters, marked materials, request templates and the monthly report.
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

// Costs are estimates: quantity times the current unit price.
pub fn report(db: &Connection, month: &str, scope: &str, prices: bool, limit: i64) -> Result<Value> {
    let today = (chrono::Utc::now() + chrono::Duration::hours(7)).date_naive().to_string();
    let first = if month.is_empty() {
        // Without a choice, show the latest month that has issues.
        let last = one(db, "SELECT MAX(posting) day FROM usage_history WHERE movement='201' AND posting<=?", &[json!(today)])?;
        format!("{}-01", last["day"].as_str().unwrap_or(&today).get(..7).unwrap_or(&today[..7]))
    } else {
        format!("{month}-01")
    };
    let start = chrono::NaiveDate::parse_from_str(&first, "%Y-%m-%d").ok()
        .filter(|_| first.len() == 10).ok_or_else(|| Error::bad("Tháng không hợp lệ."))?;
    let end = start.checked_add_months(chrono::Months::new(1)).ok_or_else(|| Error::bad("Tháng không hợp lệ."))?;
    let period = [json!(start.to_string()), json!(end.to_string())];
    let with = |more: Vec<Value>| { let mut args = period.to_vec(); args.extend(more); args.push(json!(limit)); args };

    // An issue in another unit than the stock has no comparable price.
    let cost = if prices { "SUM(ABS(h.qty)*CASE WHEN EXISTS(SELECT 1 FROM stock u WHERE u.material=h.material
        AND UPPER(TRIM(COALESCE(u.uom,'')))=UPPER(TRIM(h.uom))) THEN pr.unit_price END)" } else { "NULL" };
    let (seen, args) = crate::query::history_scope(scope);
    let used = rows(db, &format!("SELECT h.material,MAX(h.descr) descr,UPPER(TRIM(h.uom)) uom,SUM(ABS(h.qty)) qty,
        COUNT(*) times,{cost} cost FROM usage_history h LEFT JOIN material_prices pr ON pr.key=h.material
        WHERE h.movement='201' AND h.posting>=? AND h.posting<? AND {seen}
        GROUP BY h.material,UPPER(TRIM(h.uom)) ORDER BY times DESC,qty DESC,h.material LIMIT ?"), &with(args))?;

    let cost = if prices { "SUM(ABS(r.qty)*pr.unit_price)" } else { "NULL" };
    let (seen, args) = crate::query::machine_access(scope, "r");
    let machines = rows(db, &format!("SELECT r.equipment,MAX(r.model) model,COUNT(DISTINCT r.material) materials,
        COUNT(*) times,{cost} cost FROM repair_usage r LEFT JOIN material_prices pr ON pr.key=r.material
        WHERE r.closed>=? AND r.closed<? AND {seen}
        GROUP BY r.equipment ORDER BY cost DESC NULLS LAST,times DESC,r.equipment LIMIT ?"), &with(args))?;

    let (seen, args) = scope_sql(scope, "");
    let returned = format!("COALESCE(date(returned_at,'+7 hours'),{TODAY})");
    let borrowers = rows(db, &format!("SELECT owner,MAX(owner_label) label,COUNT(*) late,
        SUM(returned_by IS NULL) open,CAST(MAX(julianday({returned})-julianday(due_date)) AS INTEGER) days
        FROM material_requests WHERE request_type='loan' AND confirmed_by IS NOT NULL AND cancelled_by IS NULL
        AND deleted_by IS NULL AND due_date>=? AND due_date<? AND {returned}>due_date AND {seen}
        GROUP BY owner ORDER BY late DESC,days DESC,owner LIMIT ?"), &with(args))?;
    Ok(json!({"month":start.format("%Y-%m").to_string(),"prices":prices,"used":used,"machines":machines,"borrowers":borrowers}))
}

pub fn report_book(report: &Value) -> Result<Vec<u8>> {
    let priced = report["prices"] == true;
    let table = |key: &str, columns: &[&str]| -> Vec<Vec<Value>> {
        let columns: Vec<&str> = columns.iter().copied().filter(|c| priced || *c != "cost").collect();
        report[key].as_array().into_iter().flatten().map(|r| arr(r, &columns)).collect()
    };
    let headers = |names: &[&'static str]| -> Vec<&'static str> {
        names.iter().copied().filter(|h| priced || !h.starts_with("Chi phí")).collect()
    };
    crate::excel::book(&[
        ("Vật tư dùng nhiều", headers(&["Mã SAP", "Tên vật tư", "ĐVT", "Số lượng xuất", "Số lần xuất", "Chi phí ước tính"]),
            table("used", &["material", "descr", "uom", "qty", "times", "cost"])),
        ("Chi phí theo máy", headers(&["BM No", "Tên máy", "Số mã vật tư", "Số dòng sửa chữa", "Chi phí ước tính"]),
            table("machines", &["equipment", "model", "materials", "times", "cost"])),
        ("Mượn trễ", headers(&["Người mượn", "Số phiếu trễ", "Chưa trả", "Trễ lâu nhất (ngày)"]),
            table("borrowers", &["label", "late", "open", "days"])),
    ])
}

#[test]
fn report_counts_one_month_and_late_loans() {
    let dir = std::env::temp_dir().join(format!("lx02-report-{}", hex::encode(rand::random::<[u8; 8]>())));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("data.db");
    crate::data::init(&path).unwrap();
    {
        let db = crate::data::connect(&path).unwrap();
        db.execute_batch("INSERT INTO stock(material,plant,sloc,bin,qty,uom) VALUES('A','P','S','01-A',5,'PC'),('B','P','S','02-A',5,'PC');
            INSERT INTO material_prices(key,unit_price) VALUES('A',10),('B',2);").unwrap();
        for (key, material, day, movement, qty, uom) in [("1","A","2026-03-01","201",-2.,"pc"),("2","A","2026-03-31","201",-1.,"PC"),
            ("3","A","2026-04-01","201",-9.,"PC"),("4","A","2026-03-05","101",50.,"PC"),("5","B","2026-03-05","201",-4.,"BOX")] {
            db.execute("INSERT INTO usage_history VALUES(?1,?2,'P','S','D',?1,'2026',?3,?4,'Name',?5,?6,'','','','')",
                params![key, material, day, movement, qty, uom]).unwrap();
        }
        db.execute("INSERT INTO repair_usage VALUES('k','A','BM1','Model','R','','2026-03-09',3,'','')", []).unwrap();
        for (due, back) in [("2026-03-10", Some("2026-03-12T18:00:00.000Z")), ("2026-03-10", Some("2026-03-10T03:00:00.000Z")), ("2026-03-20", None)] {
            db.execute("INSERT INTO material_requests(owner,owner_label,material,bin,uom,qty,created,request_type,confirmed_by,due_date,returned_by,returned_at)
                VALUES('u','U','A','01-A','PC',1,'2026-03-01','loan','k',?1,CASE WHEN ?2 IS NULL THEN NULL ELSE 'k' END,?2)", params![due, back]).unwrap();
        }
        let r = report(&db, "2026-03", "", true, 50).unwrap();
        assert_eq!(r["used"][0], json!({"material":"A","descr":"Name","uom":"PC","qty":3.,"times":2,"cost":30.}));
        // Issued in a unit that the stock price does not describe.
        assert_eq!((&r["used"][1]["material"], &r["used"][1]["cost"]), (&json!("B"), &Value::Null));
        assert_eq!(r["machines"][0]["cost"], json!(30.));
        // Returned at 01:00 on 13 March in Vietnam, three days late.
        assert_eq!((n(&r["borrowers"][0], "late"), n(&r["borrowers"][0], "open")), (2, 1));
        assert!(n(&r["borrowers"][0], "days") > 3);
        assert!(report_book(&r).unwrap().starts_with(b"PK"));
        assert_eq!(report(&db, "2026-03", "", false, 50).unwrap()["used"][0]["cost"], Value::Null);
        assert_eq!(report(&db, "2026-03", "02", true, 50).unwrap()["used"].as_array().unwrap().len(), 1);
        assert_eq!(report(&db, "", "", true, 50).unwrap()["month"], "2026-04");
        assert!(report(&db, "2026-3", "", true, 50).is_err());
        assert!(report(&db, "2026-13", "", true, 50).is_err());
    }
    std::fs::remove_dir_all(dir).unwrap();
}
