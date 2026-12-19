use crate::common::*;
use rusqlite::Connection;
use serde_json::{json, Value};

// Only the two routes below select SQL identifiers. All filter values are bound.
pub fn list(db: &Connection, query: &Q, requests: bool) -> Result<Value> {
    let (table, key, columns, actor, action) = if requests {
        ("request_events", "seq", "*", "actor", "operation")
    } else {
        ("audit", "id", "uid,action,target,at", "uid", "action")
    };
    let mut conditions = Vec::new();
    let mut args = Vec::new();
    for (name, op) in [("from", ">="), ("to", "<=")] {
        let value = q(query, name);
        if !value.is_empty() {
            let day = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
                .map_err(|_| Error::bad("Ngày không hợp lệ."))?;
            conditions.push(format!("date(at,'+7 hours') {op} ?"));
            args.push(json!(day.to_string()));
        }
    }
    if !q(query, "to").is_empty() && q(query, "from") > q(query, "to") {
        return Err(Error::bad("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc."));
    }
    let user = q(query, "actor").trim();
    if !user.is_empty() {
        conditions.push(format!("instr(vn_lower({actor}), ?) > 0"));
        args.push(json!(user.to_lowercase()));
    }
    let operation = q(query, "action");
    if !operation.is_empty() {
        conditions.push(format!("{action} = ?"));
        args.push(json!(operation));
    }
    let term = q(query, "search").trim();
    if requests {
        let raw = q(query, "id").trim();
        if !raw.is_empty() {
            let id = raw.parse::<i64>().ok().filter(|id| *id > 0)
                .ok_or_else(|| Error::bad("ID yêu cầu không hợp lệ."))?;
            conditions.push("request_id = ?".to_owned());
            args.push(json!(id));
        }
        // Older deletions only retained the previous snapshot.
        let snapshot = "CASE WHEN json_valid(current) THEN current WHEN json_valid(previous) THEN previous ELSE '{}' END";
        if !term.is_empty() {
            conditions.push(format!("instr(vn_lower(coalesce(json_extract({snapshot},'$.material'),'') || ' ' || coalesce(json_extract({snapshot},'$.bin'),'')), ?) > 0"));
            args.push(json!(term.to_lowercase()));
        }
        let status = q(query, "status");
        if !status.is_empty() {
            conditions.push(format!("json_extract({snapshot},'$.status') = ?"));
            args.push(json!(status));
        }
    } else if !term.is_empty() {
        conditions.push("instr(vn_lower(target), ?) > 0".to_owned());
        args.push(json!(term.to_lowercase()));
    }
    let mut source = table.to_owned();
    if !conditions.is_empty() {
        source.push_str(" WHERE ");
        source.push_str(&conditions.join(" AND "));
    }
    let select = format!("SELECT {columns} FROM {source} ORDER BY {key} DESC");
    // Preserve the original array contract for older clients.
    if !query.contains_key("page") {
        return Ok(json!(rows(db, &format!("{select} LIMIT 100"), &args)?));
    }
    let total = count(db, &format!("SELECT COUNT(*) n FROM {source}"), &args)?;
    let mut result = page(total, 50, q(query, "page"));
    let offset = (n(&result, "page") - 1) * 50;
    args.push(json!(offset));
    result["rows"] = json!(rows(db, &format!("{select} LIMIT 50 OFFSET ?"), &args)?);
    result["actions"] = json!(rows(db, &format!(
        "SELECT DISTINCT {action} AS label FROM {table} ORDER BY label"), &[])?);
    Ok(result)
}
