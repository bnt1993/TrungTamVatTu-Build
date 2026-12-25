use crate::{accounts, common::*};
use qrcodegen::{QrCode, QrCodeEcc};
use rusqlite::{params, Connection, TransactionBehavior};
use serde_json::{json, Value};
use std::collections::HashSet;

// The caller holds one immediate transaction for the whole cart, including the
// existing row-level audit, revision checks, notification queue and receipt.
pub fn create(
    db: &Connection,
    user: &Value,
    body: &Value,
    apply: &mut impl FnMut(&Value) -> Result<Value>,
) -> Result<Value> {
    let owner = &user["id"];
    let client = body["client_id"]
        .as_str()
        .filter(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| Error::bad("Mã gửi giỏ không hợp lệ."))?;
    let items = body["items"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 50)
        .ok_or_else(|| Error::bad("Giỏ cần từ 1 đến 50 dòng."))?;
    let scope = text(user, "scope");
    let mut seen = HashSet::new();
    let mut lines = Vec::new();
    for item in items {
        let bin = text(item, "bin");
        let material = text(item, "material");
        let uom = text(item, "uom");
        if !in_scope(&bin, &scope) {
            return Err(Error::new(403, "Bin ngoài phạm vi."));
        }
        if material.is_empty() || !seen.insert((material.clone(), bin.clone(), uom.clone())) {
            return Err(Error::bad("Mã vật tư bị trống hoặc trùng dòng trong giỏ."));
        }
        let mut line = json!({"action":"create","material":material,"bin":bin,"uom":uom,
            "qty":item["qty"],"request_type":item["request_type"],"note":body["note"]});
        // Add the key only when used, so retries from older pages keep their hash.
        if item["request_type"] == "loan" && !text(body, "due_date").is_empty() {
            line["due_date"] = body["due_date"].clone();
        }
        lines.push(line);
    }
    let hash = sha(json!(lines).to_string().as_bytes());
    let prior = one(
        db,
        "SELECT cart_id,payload_hash FROM cart_receipts WHERE owner=? AND client_id=?",
        &[owner.clone(), json!(client)],
    )?;
    if !prior.is_null() {
        if prior["payload_hash"] != hash {
            return Err(Error::new(
                409,
                "Giỏ đã gửi. Hãy kiểm tra lịch sử trước khi tạo phiếu khác.",
            ));
        }
        let saved = cart_rows(db, n(&prior, "cart_id"))?;
        // Lines added by a partial issue were not part of the cart.
        let active = saved.iter().filter(|r| r["deleted_by"].is_null() && r["split_from"].is_null()).count();
        if active != lines.len() {
            return Err(Error::new(409, format!(
                "Phiếu G{} đã gửi trước đó, {} / {} dòng đã bị xóa. Hãy kiểm tra lịch sử trước khi lập giỏ mới.",
                prior["cart_id"], lines.len().saturating_sub(active), lines.len()
            )));
        }
        return Ok(json!({"id":prior["cart_id"],"replayed":true,"count":active}));
    }
    // A cart can outlive an import. Check the current snapshot inside the
    // write transaction, after resolving retries of an already accepted cart.
    let mut stock = Vec::new();
    let mut over = false;
    for line in &lines {
        let current = crate::planning::available(
            db,
            &text(line, "material"),
            &text(line, "bin"),
            &text(line, "uom"),
        )?;
        let Some(available) = current else {
            return Err(Error::new(
                409,
                format!(
                    "{} đã thay đổi. Hãy bỏ dòng này và chọn lại.",
                    text(line, "material")
                ),
            ));
        };
        over |= line["qty"].as_f64().unwrap_or(0.) > available;
        stock.push(available);
    }
    // An acknowledgement is valid only for the balances shown to the operator.
    let accepted = body["accept_over"] == true && body["balances"].as_array().is_some_and(|seen| {
        seen.len() == stock.len() && seen.iter().zip(&stock).all(|(a, b)| a.as_f64() == Some(*b))
    });
    if over && !accepted {
        return Ok(json!({"stock":stock}));
    }
    let mut cart = 0;
    for line in lines {
        let result = apply(&line)?;
        let id = n(&result, "id");
        if cart == 0 {
            cart = id;
        }
        db.execute(
            "UPDATE material_requests SET cart_id=? WHERE id=?",
            params![cart, id],
        )?;
    }
    db.execute(
        "INSERT INTO cart_receipts(owner,client_id,payload_hash,cart_id) VALUES(?,?,?,?)",
        params![text(user, "id"), client, hash, cart],
    )?;
    Ok(json!({"id":cart,"count":items.len()}))
}

fn cart_rows(db: &Connection, id: i64) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT * FROM material_requests WHERE cart_id=? ORDER BY id",
        &[json!(id)],
    )
}
fn visible(user: &Value, r: &Value) -> bool {
    user["id"] == r["owner"]
        || n(user, "view_all_requests") == 1
        || ((user["role"] == "keeper" || user["role"] == "admin")
            && in_scope(&text(r, "bin"), &text(user, "scope")))
}

pub fn slip(db: &Connection, user: &Value, key: &str) -> Result<Value> {
    let missing = || Error::new(404, "Không tìm thấy phiếu.");
    let group = key.strip_prefix('G');
    let id = group.unwrap_or(key).parse::<i64>().ok().filter(|i| *i > 0).ok_or_else(missing)?;
    // Older clients refer to the first row by number, even after its owner removes it.
    let (cart, mut list) = if group.is_some() {
        (id, cart_rows(db, id)?)
    } else {
        let line = one(db, "SELECT * FROM material_requests WHERE id=?", &[json!(id)])?;
        if line.is_null() {
            (id, cart_rows(db, id)?)
        } else if !visible(user, &line) {
            return Err(missing());
        } else {
            let cart = n(&line, "cart_id");
            if cart > 0 { (cart, cart_rows(db, cart)?) } else { (0, vec![line]) }
        }
    };
    let can_confirm = user["role"] == "keeper"
        && list
            .iter()
            .all(|r| in_scope(&text(r, "bin"), &text(user, "scope")));
    let total = list.len();
    list.retain(|r| visible(user, r));
    if list.is_empty() {
        return Err(missing());
    }
    let partial = total != list.len();
    let number = if cart > 0 {
        format!("G{cart}")
    } else {
        id.to_string()
    };
    let code = QrCode::encode_text(&format!("LX02-{number}"), QrCodeEcc::Medium)
        .map_err(|_| Error::internal("QR generation failed"))?;
    let pixels: Vec<String> = (0..code.size())
        .map(|y| {
            (0..code.size())
                .map(|x| if code.get_module(x, y) { '1' } else { '0' })
                .collect()
        })
        .collect();
    Ok(
        json!({"number":number,"cart":cart,"rows":list,"partial":partial,"approve":can_confirm,"qr":pixels}),
    )
}

pub fn confirm(
    db: &Connection,
    user: &Value,
    body: &Value,
    apply: &mut impl FnMut(&Value) -> Result<Value>,
) -> Result<Value> {
    if user["role"] != "keeper" {
        return Err(Error::new(403, "Chỉ thủ kho được xác nhận."));
    }
    let cart = n(body, "cart");
    let lines = cart_rows(db, cart)?;
    if lines.is_empty()
        || lines
            .iter()
            .any(|r| !in_scope(&text(r, "bin"), &text(user, "scope")))
    {
        return Err(Error::new(
            403,
            "Không thể xác nhận toàn bộ phiếu trong phạm vi này.",
        ));
    }
    let pending: Vec<Value> = lines
        .iter()
        .filter(|r| r["deleted_by"].is_null()
            && r["cancelled_by"].is_null() && r["confirmed_by"].is_null())
        .map(|r| json!([r["id"], r["revision"]]))
        .collect();
    if pending.is_empty() || body["pending"] != json!(pending) {
        return Err(Error::new(
            409,
            "Phiếu đã thay đổi. Hãy mở lại để đối chiếu.",
        ));
    }
    for row in &pending {
        apply(&json!({"action":"confirm","id":row[0],"revision":row[1],"reason":body["reason"]}))?;
    }
    Ok(json!({"count":pending.len()}))
}

pub fn presence(db: &mut Connection, token: &str, path: &str, body: &Value) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user = accounts::session(&tx, token, &[], false)?;
    if path == "/api/online/end" {
        if user["role"] != "admin" || !text(&user, "scope").is_empty() {
            return Err(Error::new(403, "Cần quản trị toàn kho."));
        }
        let uid = text(body, "id");
        if uid.is_empty() || uid == text(&user, "id") {
            return Err(Error::bad("Không thể tự ngắt phiên tại đây."));
        }
        tx.execute("DELETE FROM sessions WHERE uid=?", [&uid])?;
        audit(&tx, &text(&user, "id"), "Ngắt phiên tài khoản", &uid)?;
    } else {
        tx.execute("INSERT INTO session_presence(token,seen) VALUES(?,?) ON CONFLICT(token) DO UPDATE SET seen=excluded.seen",
            params![accounts::session_key(token),ms()])?;
    }
    tx.commit()?;
    Ok(json!({"ok":true,"id":user["id"]}))
}

pub fn online(db: &Connection) -> Result<Value> {
    Ok(json!(rows(
        db,
        "SELECT u.id,u.name,u.role,MAX(p.seen) seen,COUNT(*) devices
        FROM session_presence p JOIN sessions s ON s.token=p.token JOIN users u ON u.id=s.uid
        WHERE s.exp>? AND p.seen>? AND u.active=1 GROUP BY u.id ORDER BY seen DESC",
        &[json!(ms()), json!(ms() - 90000)]
    )?))
}
