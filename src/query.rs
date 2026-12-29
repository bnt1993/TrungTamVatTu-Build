use crate::{common::*,excel::*,data};
use rusqlite::Connection;
use serde_json::{json,Value};
use std::{collections::{HashMap,HashSet},sync::{LazyLock,Mutex}};
fn machine_access(scope:&str,outer:&str)->(String,Vec<Value>){if scope.is_empty(){return("1=1".into(),vec![])}let(s,a)=scope_sql(scope,"s");(format!("NOT EXISTS (SELECT 1 FROM stock s WHERE s.material={outer}.material AND NOT COALESCE({s},0))"),a)}
// One cell per line for text, preserving spaces, commas and literal wildcards.
fn stock_terms(raw:&str,label:&str,limit:usize)->Result<Option<Value>>{
    let mut seen=HashSet::new();
    let mut terms=Vec::new();
    for cell in raw.split(['\r','\n','\t']).map(str::trim).filter(|s|!s.is_empty()){
        if cell.chars().count()>limit{
            return Err(Error::bad(format!("{label} tối đa {limit} ký tự mỗi dòng.")))
        }
        let term=cell.to_lowercase();
        if seen.insert(term.clone()){terms.push(term)}
        if terms.len()>100{return Err(Error::bad(format!("{label} tối đa 100 giá trị khác nhau.")))}
    }
    Ok((!terms.is_empty()).then(||json!(terms.join("\n"))))
}
pub fn stock_filter(qv:&Q,scope:&str)->Result<(String,Vec<Value>)>{
    let(s,mut a)=scope_sql(scope,"");let mut c=vec![s];
    for(k,f)in [("bin","bin"),("plant","plant"),("sloc","sloc"),("stype","stype")]{
        let v=q(qv,k).trim().chars().take(200).collect::<String>();if !v.is_empty(){c.push(format!("{f} LIKE ? ESCAPE '\\'"));a.push(json!(format!("%{}%",like(&v.to_lowercase()))))}
    }
    let mut codes=vec![];let mut seen=HashSet::new();for code in q(qv,"sap").split(|c:char|c.is_whitespace()||c==','||c==';').filter(|s|!s.is_empty()){if seen.insert(code){codes.push(code)}}
    if codes.len()>100||codes.iter().any(|s|s.chars().count()>80){return Err(Error::bad("Tối đa 100 mã SAP, mỗi mã không quá 80 ký tự."))}
    if !codes.is_empty(){let exact=q(qv,"exact")=="1";c.push(format!("({})",vec![if exact{"material=?"}else{"material LIKE ? ESCAPE '\\'"};codes.len()].join(" OR ")));a.extend(codes.iter().map(|s|if exact{json!(s)}else{json!(format!("%{}%",like(s)))}));}
    if let Ok(d)=q(qv,"old").parse::<i64>(){if [90,180,365,730,1095].contains(&d){c.push("qty>0 AND gr<>'' AND gr<=?".into());a.push(json!(cutoff(d)));}}
    match q(qv,"qty"){"positive"=>c.push("qty>0".into()),"zero"=>c.push("qty=0".into()),"negative"=>c.push("qty<0".into()),_=>{}}
    let by_threshold="SELECT 1 FROM material_planning rp WHERE rp.key=stock.material AND rp.reorder_point IS NOT NULL";
    if !q(qv,"starred_by").is_empty(){
        c.push("stock.material IN (SELECT material FROM material_marks WHERE owner=? AND kind='star')".into());
        a.push(json!(q(qv,"starred_by")));
    }
    let threshold=q(qv,"reorder");
    match threshold{
        ""=>{},
        "zero"=>c.push("stock.qty=0".into()),
        "unset"=>c.push(format!("stock.qty<>0 AND NOT EXISTS ({by_threshold})")),
        "above"|"equal"|"below"=>{
            let operator=match threshold{"above"=>">","equal"=>"=",_=>"<"};
            c.push(format!("stock.qty<>0 AND EXISTS ({by_threshold} AND stock.qty {operator} rp.reorder_point)"));
        },
        _=>return Err(Error::bad("Bộ lọc điểm đặt hàng lại không hợp lệ.")),
    }
    if let Some(names)=stock_terms(q(qv,"name"),"Tên vật tư",200)?{
        c.push("stock_contains(stock.descr,?)".into());
        a.push(names);
    }
    if let Some(parts)=stock_terms(q(qv,"part_no"),"Mã phụ tùng",200)?{
        c.push("stock.material IN (SELECT key FROM material_planning WHERE stock_contains(part_no,?))".into());
        a.push(parts);
    }
    if let Some(machines)=stock_terms(q(qv,"equipment"),"BM No",80)?{
        let(access,args)=machine_access(scope,"stock");
        c.push(access);a.extend(args);
        c.push("stock.material IN (SELECT material FROM repair_usage WHERE stock_contains(equipment,?))".into());
        a.push(machines);
    }
    Ok((format!("WHERE {}",c.join(" AND ")),a))
}
const PLANNING_JOIN:&str="LEFT JOIN material_planning p ON p.key=stock.material";

fn price_columns(allowed:bool)->(&'static str,&'static str){
    if !allowed{return ("","")}
    (",pr.unit_price AS unit_price",
     "LEFT JOIN material_prices pr ON pr.key=stock.material")
}
fn stock_order(qv:&Q,scope:&str,prices:bool)->(String,Vec<Value>){
    let mut args=vec![];
    let direction=if q(qv,"dir")=="desc"{"DESC"}else{"ASC"};
    let column=match q(qv,"sort"){
        "material"|"action"=>"material COLLATE NOCASE",
        "descr"=>"descr COLLATE NOCASE",
        "qty"=>"qty","gr"=>"gr","stype"=>"stype","plant"=>"plant","sloc"=>"sloc",
        "uom"=>"uom COLLATE NOCASE",
        "unit_price" if prices=>"pr.unit_price",
        "part_no"=>"NULLIF(p.part_no,'') COLLATE NOCASE",
        "order_type"=>"NULLIF(p.order_type,'') COLLATE NOCASE",
        "min_lot_size"=>"p.min_lot_size","reorder_point"=>"p.reorder_point",
        "machine"=>{
            let (access,machine_args)=machine_access(scope,"ru");
            args=machine_args;
            return (format!("ORDER BY (SELECT MIN(ru.equipment) FROM repair_usage ru WHERE ru.material=stock.material AND {access}) {direction} NULLS LAST,material,bin,stock.rowid"),args)
        },
        _=>"bin COLLATE NOCASE",
    };
    (format!("ORDER BY {column} {direction} NULLS LAST,material,bin,stock.rowid"),args)
}
fn machine_index(db:&Connection,stock:&[Value],scope:&str)->Result<HashMap<String,Value>>{
    let mut keys:Vec<_>=stock.iter().map(|r|text(r,"material")).collect();keys.sort();keys.dedup();let mut out=HashMap::new();
    for chunk in keys.chunks(400){let(s,a)=machine_access(scope,"t");let mut b:Vec<Value>=chunk.iter().map(|s|json!(s)).collect();b.extend(a);
        let sql=format!("SELECT t.material,COUNT(*) n,GROUP_CONCAT(t.equipment,', ') codes FROM (SELECT DISTINCT material,equipment FROM repair_usage WHERE material IN ({}) ORDER BY material,equipment) t WHERE {s} GROUP BY t.material",marks(chunk.len()));
        for r in rows(db,&sql,&b)?{out.insert(text(&r,"material"),r);}
    }Ok(out)
}
// Counts for the reorder tabs, using every other filter of the current search.
// The groups match the "reorder" conditions in stock_filter.
fn stock_levels(db:&Connection,qv:&Q,scope:&str)->Result<Value>{
    let mut others=qv.clone();others.remove("reorder");
    let (w,a)=stock_filter(&others,scope)?;
    let sql=format!("SELECT COUNT(*) \"all\",\
        COUNT(CASE WHEN stock.qty=0 THEN 1 END) zero,\
        COUNT(CASE WHEN stock.qty<>0 AND p.reorder_point IS NULL THEN 1 END) unset,\
        COUNT(CASE WHEN stock.qty<>0 AND stock.qty>p.reorder_point THEN 1 END) above,\
        COUNT(CASE WHEN stock.qty<>0 AND stock.qty=p.reorder_point THEN 1 END) equal,\
        COUNT(CASE WHEN stock.qty<>0 AND stock.qty<p.reorder_point THEN 1 END) below \
        FROM stock {PLANNING_JOIN} {w}");
    // Starring a material is not an import, so those counts are never kept.
    if !q(qv,"starred_by").is_empty(){return one(db,&sql,&a)}
    cached_counts(db,&sql,&a)
}
// Counting every row is the slowest part of opening the stock table, so keep
// each result until the next import. Every write to stock, material_planning or
// repair_usage records one in the same transaction; a new write path must too.
static COUNTS:LazyLock<Mutex<HashMap<String,Value>>>=LazyLock::new(Default::default);
const LAST_WRITE:&str="SELECT \
    (SELECT id||' '||at FROM imports ORDER BY id DESC LIMIT 1) AS stock, \
    (SELECT id||' '||at FROM usage_imports ORDER BY id DESC LIMIT 1) AS other";
fn cached_counts(db:&Connection,sql:&str,a:&[Value])->Result<Value>{
    let path=db.path().unwrap_or("");
    if path.is_empty(){return one(db,sql,a)}
    let written=one(db,LAST_WRITE,&[])?;
    let key=format!("{path}\0{written}\0{sql}\0{}",json!(a));
    if let Some(found)=COUNTS.lock().unwrap_or_else(|e|e.into_inner()).get(&key){return Ok(found.clone())}
    let counts=one(db,sql,a)?;
    let mut cache=COUNTS.lock().unwrap_or_else(|e|e.into_inner());
    if cache.len()>=256{cache.clear()}
    cache.insert(key,counts.clone());
    Ok(counts)
}
pub fn stock(db:&Connection,qv:&Q,scope:&str,prices:bool)->Result<Value>{
    let(price,join)=price_columns(prices);
    let(w,a)=stock_filter(qv,scope)?;
    let(order,sort_args)=stock_order(qv,scope,prices);
    let lookup=q(qv,"view")=="lookup";
    let levels=if lookup {stock_levels(db,qv,scope)?} else {Value::Null};
    let sum=if lookup {
        json!({"n":levels[match q(qv,"reorder"){""=>"all",level=>level}]})
    } else {
        let mut ba=vec![json!(cutoff(365))];ba.extend(a.clone());
    one(db,&format!("SELECT COUNT(*) n,COUNT(DISTINCT material) m,COUNT(DISTINCT bin) bins,COALESCE(SUM(CASE WHEN qty>0 AND gr<>'' AND gr<=? THEN 1 ELSE 0 END),0) old,COALESCE(SUM(CASE WHEN qty<=0 THEN 1 ELSE 0 END),0) nonpositive,COALESCE(SUM(CASE WHEN qty>0 THEN 1 ELSE 0 END),0) positive FROM stock {w}"),&ba)?
    };
    let size=size(q(qv,"size"),&[25,50,100,200],50);let page=page(n(&sum,"n"),size,q(qv,"page"));let mut b=a.clone();b.extend(sort_args);b.extend([json!(size),json!((n(&page,"page")-1)*size)]);
    let held=crate::planning::held_sql("stock.material","stock.bin","COALESCE(stock.uom,'')");
    let mut rs=rows(db,&format!(
        "SELECT {},p.order_type,p.min_lot_size,p.reorder_point,p.part_no{price}, \
         (SELECT SUM(b.qty) FROM stock b WHERE b.material=stock.material AND b.bin=stock.bin \
          AND COALESCE(b.uom,'')=COALESCE(stock.uom,'')) AS bin_qty,{held} AS held_qty FROM stock \
         {PLANNING_JOIN} {join} {w} {order} LIMIT ? OFFSET ?",STOCK.join(",")
    ),&b)?;
    // Same rounding as planning::available, so the client can echo the balance.
    for r in &mut rs{
        r["available_qty"]=r["bin_qty"].as_f64().map(|q|json!(crate::planning::free(q,r["held_qty"].as_f64().unwrap_or(0.)))).unwrap_or(Value::Null);
    }
    let map=machine_index(db,&rs,scope)?;for r in &mut rs{if let Some(m)=map.get(&text(r,"material")){r["machineCount"]=m["n"].clone();r["machines"]=json!(text(m,"codes").split(", ").take(2).collect::<Vec<_>>());}else{r["machineCount"]=json!(0);r["machines"]=json!([]);}}
    if lookup {return Ok(json!({"rows":rs,"sum":sum,"levels":levels,"size":size,"page":page["page"],"pages":page["pages"],"last":data::latest(db)?}))}
    let units=rows(db,&format!("SELECT COALESCE(NULLIF(uom,''),'—') uom,SUM(qty) qty FROM stock {w} GROUP BY COALESCE(NULLIF(uom,''),'—') ORDER BY uom LIMIT 501"),&a)?;
    let mut band:Vec<Value>=[365,0,365,730,730,1095,1095,0].iter().map(|x|json!(cutoff(*x))).collect();band.extend(a);
    let bands=one(db,&format!("SELECT COALESCE(SUM(CASE WHEN gr<>'' AND gr>? AND gr<=? THEN 1 ELSE 0 END),0) fresh,COALESCE(SUM(CASE WHEN gr<>'' AND gr<=? AND gr>? THEN 1 ELSE 0 END),0) one,COALESCE(SUM(CASE WHEN gr<>'' AND gr<=? AND gr>? THEN 1 ELSE 0 END),0) two,COALESCE(SUM(CASE WHEN gr<>'' AND gr<=? THEN 1 ELSE 0 END),0) three,COALESCE(SUM(CASE WHEN gr='' OR gr IS NULL OR gr>? THEN 1 ELSE 0 END),0) unknown FROM stock {w} AND qty>0"),&band)?;

    Ok(json!({"rows":rs,"sum":sum,"units":units,"bands":bands,"size":size,"page":page["page"],"pages":page["pages"],"last":data::latest(db)?}))
}
pub const EXPORT_H:&[&str]=&["Mã SAP","Vị trí Bin","Tên vật tư","Mã phụ tùng","Số lượng","Đơn vị","Kiểu đặt hàng","Điểm đặt hàng lại","Lô đặt hàng tối thiểu","BM No"];
pub const HISTORY_EXPORT_H:&[&str]=&["Mã SAP","Ngày hạch toán","Loại giao dịch","Movement Type","Số lượng","ĐVT","Nhà máy","Kho","Cost Center","Chứng từ","Dòng chứng từ","Đơn mua","Order","Nội dung"];
pub fn stock_export(db:&Connection,qv:&Q,scope:&str,prices:bool)->Result<Vec<Vec<Value>>>{
    let(price,join)=price_columns(prices);
    let(w,mut a)=stock_filter(qv,scope)?;if count(db,&format!("SELECT COUNT(*) n FROM stock {w}"),&a)?>MAX_ROWS as i64{return Err(Error::new(413,"Thu hẹp kết quả còn tối đa 150.000 dòng."))}
    let (order,sort_args)=stock_order(qv,scope,prices);a.extend(sort_args);
    let fields=&["material","bin","descr","part_no","qty","uom","order_type","reorder_point","min_lot_size"];let rs=rows(db,&format!("SELECT {}{price} FROM stock {PLANNING_JOIN} {join} {w} {order}",fields.join(",")),&a)?;let map=machine_index(db,&rs,scope)?;
    Ok(rs.iter().map(|r|{let mut data=arr(r,fields);data.push(json!(map.get(&text(r,"material")).map(|x|text(x,"codes").chars().take(30000).collect::<String>()).unwrap_or_default()));
        if prices{
            let amount=match (r["unit_price"].as_f64(),r["qty"].as_f64()){
                (Some(p),Some(qty))=>json!(p*qty),
                _=>Value::Null,
            };
            data.extend([r["unit_price"].clone(),amount]);
        }
        data
    }).collect())
}
pub fn csv(headers:&[&str],rs:&[Vec<Value>])->String{
    fn cell(v:&Value)->String{if v.is_number(){return val(v)}let s=val(v);let trimmed=s.trim_start_matches(|c:char|c.is_whitespace()||c.is_control());let s=if trimmed.starts_with(['=','+','-','@'])||s.starts_with(['\t','\r','\n']){format!("'{s}")}else{s};format!("\"{}\"",s.replace('"',"\"\""))}
    let mut out=String::from("\u{feff}");out.push_str(&headers.iter().map(|s|cell(&json!(s))).collect::<Vec<_>>().join(","));for r in rs{out.push_str("\r\n");out.push_str(&r.iter().map(cell).collect::<Vec<_>>().join(","))}out
}
fn allowed(db:&Connection,material:&str,scope:&str)->Result<()>{
    if material.is_empty()||material.chars().count()>80{return Err(Error::bad("Nhập đúng một mã SAP (tối đa 80 ký tự)."))}
    if !scope.is_empty(){let(s,a)=scope_sql(scope,"s");let mut b=vec![json!(material)];b.extend(a);if one(db,&format!("SELECT 1 FROM stock s WHERE s.material=? AND {s} LIMIT 1"),&b)?.is_null(){return Err(Error::new(403,"Mã vật tư không nằm trong phạm vi được cấp."))}}Ok(())
}
fn history_filter(scope:&str,material:&str,qv:&Q,movement:bool)->Result<(String,Vec<Value>)>{
    let mut c=vec!["h.material=?".to_owned()];let mut a=vec![json!(material)];
    if !scope.is_empty(){let(s,b)=scope_sql(scope,"s");let(s2,b2)=scope_sql(scope,"s2");
        c.push(format!("h.plant<>'' AND h.sloc<>'' AND EXISTS (SELECT 1 FROM stock s WHERE s.material=h.material AND s.plant=h.plant AND s.sloc=h.sloc AND {s})"));
        c.push(format!("NOT EXISTS (SELECT 1 FROM stock s2 WHERE s2.material=h.material AND s2.plant=h.plant AND s2.sloc=h.sloc AND NOT COALESCE({s2},0))"));a.extend(b);a.extend(b2);}
    let from=q(qv,"from").trim();let to=q(qv,"to").trim();for (v,op)in [(from,">="),(to,"<=")]{if !v.is_empty(){if !date_param(v){return Err(Error::bad("Ngày hạch toán không hợp lệ."))}c.push(format!("h.posting{op}?"));a.push(json!(v))}}
    if !from.is_empty()&&!to.is_empty()&&from>to{return Err(Error::bad("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc."))}
    if movement{match q(qv,"movement"){m@("101"|"201")=>{c.push("h.movement=?".into());a.push(json!(m));},"other"=>c.push("h.movement NOT IN ('101','201')".into()),""=>{},_=>return Err(Error::bad("Loại giao dịch không hợp lệ."))}}
    Ok((format!("WHERE {}",c.join(" AND ")),a))
}
pub fn movement_dates(db:&Connection,qv:&Q,scope:&str)->Result<Value>{
    let material=q(qv,"material").trim();
    allowed(db,material,scope)?;
    let (filter,args)=history_filter(scope,material,&Q::new(),false)?;
    one(db,&format!(
        "SELECT MAX(CASE WHEN h.movement='101' THEN h.posting END) last_in, \
         MAX(CASE WHEN h.movement='201' THEN h.posting END) last_out \
         FROM usage_history h {filter} AND h.movement IN ('101','201')"
    ),&args)
}
// One calendar year ending today in Vietnam, independent of the table filters.
// Reuse the movement visibility rules; never divide stock by a different unit.
fn usage_forecast(db:&Connection,mat:&str,scope:&str,today:chrono::NaiveDate)->Result<Value>{
    let previous=today.checked_sub_months(chrono::Months::new(12)).unwrap();
    let start=previous.succ_opt().unwrap();
    let days=(today-previous).num_days();
    let (history,mut args)=history_filter(scope,mat,&Q::new(),false)?;
    let (stock,scope_args)=scope_sql(scope,"s");
    args.extend([json!(start.to_string()),json!(today.to_string()),json!(mat)]);
    args.extend(scope_args);
    args.push(json!(days));
    let units=rows(db,&format!("WITH movements AS (
        SELECT UPPER(TRIM(h.uom)) unit, SUM(ABS(h.qty)) used
        FROM usage_history h {history} AND h.movement='201' AND h.posting BETWEEN ? AND ?
        GROUP BY 1
    ), balances AS (
        SELECT UPPER(TRIM(COALESCE(s.uom,''))) unit, SUM(s.qty) available
        FROM stock s WHERE s.material=? AND {stock} GROUP BY 1
    ), units AS (SELECT unit FROM movements UNION SELECT unit FROM balances)
    SELECT unit AS uom, COALESCE(used,0) / 12.0 AS monthly, available AS stock,
        CASE WHEN used>0 AND available IS NOT NULL AND unit<>''
            THEN MAX(available,0) * 1.0 * ? / used END AS days
    FROM units LEFT JOIN movements USING(unit) LEFT JOIN balances USING(unit) ORDER BY unit"),&args)?;
    Ok(json!({"from":start.to_string(),"to":today.to_string(),"units":units}))
}

// Name on the usage page card: current stock first, then the newest SAP movement.
// Both lookups stay inside the caller's scope.
fn material_name(db:&Connection,mat:&str,scope:&str)->Result<String>{
    let (stock,scope_args)=scope_sql(scope,"s");
    let mut args=vec![json!(mat)];
    args.extend(scope_args);
    let found=one(db,&format!("SELECT TRIM(s.descr) descr FROM stock s WHERE s.material=? AND {stock} AND TRIM(COALESCE(s.descr,''))<>'' ORDER BY s.qty>0 DESC,s.rowid LIMIT 1"),&args)?;
    if !found.is_null(){return Ok(text(&found,"descr"))}
    let (history,args)=history_filter(scope,mat,&Q::new(),false)?;
    let found=one(db,&format!("SELECT TRIM(h.descr) descr FROM usage_history h {history} AND TRIM(h.descr)<>'' ORDER BY h.posting DESC,h.doc DESC,h.item LIMIT 1"),&args)?;
    Ok(if found.is_null(){String::new()}else{text(&found,"descr")})
}

pub fn usage(db:&Connection,qv:&Q,scope:&str)->Result<Value>{
    let mat=q(qv,"material").trim();allowed(db,mat,scope)?;
    let(w,a)=history_filter(scope,mat,qv,false)?;let(w2,a2)=history_filter(scope,mat,qv,true)?;
    let groups=rows(db,&format!("SELECT CASE WHEN h.movement='101' THEN 'in' WHEN h.movement='201' THEN 'out' ELSE 'other' END kind,h.uom,COUNT(*) n,SUM(CASE WHEN h.movement IN ('101','201') THEN ABS(h.qty) ELSE h.qty END) qty FROM usage_history h {w} GROUP BY kind,h.uom ORDER BY kind,h.uom"),&a)?;
    let mut counts=json!({"in":0,"out":0,"other":0});for r in &groups{let k=text(r,"kind");counts[&k]=json!(n(&counts,&k)+n(r,"n"));}
    let size=size(q(qv,"size"),&[25,50,100],50);let total=count(db,&format!("SELECT COUNT(*) n FROM usage_history h {w2}"),&a2)?;let pg=page(total,size,q(qv,"page"));
    let mut b=a2;b.extend([json!(size),json!((n(&pg,"page")-1)*size)]);
    let history=rows(db,&format!("SELECT {} FROM usage_history h {w2} ORDER BY h.posting DESC,h.doc DESC,h.item LIMIT ? OFFSET ?",HISTORY[1..].iter().map(|s|format!("h.{s}")).collect::<Vec<_>>().join(",")),&b)?;
    let(s,a)=machine_access(scope,"r");let w=format!("WHERE r.material=? AND {s}");let mut b=vec![json!(mat)];b.extend(a);
    let stat=one(db,&format!("SELECT COUNT(*) n,COUNT(DISTINCT equipment) machines FROM repair_usage r {w}"),&b)?;let rp=page(n(&stat,"n"),size,q(qv,"repairPage"));
    b.extend([json!(size),json!((n(&rp,"page")-1)*size)]);let repairs=rows(db,&format!("SELECT {} FROM repair_usage r {w} ORDER BY r.closed DESC,r.equipment,r.repair LIMIT ? OFFSET ?",MACHINES[1..].iter().map(|s|format!("r.{s}")).collect::<Vec<_>>().join(",")),&b)?;
    let today=(chrono::Utc::now()+chrono::Duration::hours(7)).date_naive();
    let forecast=usage_forecast(db,mat,scope,today)?;
    Ok(json!({"material":mat,"name":material_name(db,mat,scope)?,"forecast":forecast,"counts":counts,"groups":groups,"history":history,"historyPage":pg,"repairs":repairs,"repairPage":rp,"machineCount":stat["machines"],"scopeRestricted":!scope.is_empty()}))
}
pub fn history_export(db:&Connection,qv:&Q,scope:&str)->Result<Vec<Vec<Value>>>{
    let mat=q(qv,"material").trim();allowed(db,mat,scope)?;let(w,a)=history_filter(scope,mat,qv,true)?;
    if count(db,&format!("SELECT COUNT(*) n FROM usage_history h {w}"),&a)?>MAX_ROWS as i64{return Err(Error::new(413,"Tối đa 150.000 dòng mỗi lần xuất Excel."))}
    Ok(rows(db,&format!("SELECT * FROM usage_history h {w} ORDER BY posting DESC,doc DESC,item"),&a)?.iter().map(|r|vec![r["material"].clone(),r["posting"].clone(),json!(match text(r,"movement").as_str(){"101"=>"Nhập","201"=>"Xuất",_=>"Khác"}),r["movement"].clone(),r["qty"].clone(),r["uom"].clone(),r["plant"].clone(),r["sloc"].clone(),r["cost"].clone(),r["doc"].clone(),r["item"].clone(),r["po"].clone(),r["order_no"].clone(),r["text"].clone()]).collect())
}

#[test]
fn material_name_prefers_visible_stock_then_newest_movement(){
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("schema.sql")).unwrap();
    db.execute_batch("INSERT INTO stock(material,plant,sloc,bin,descr,qty,uom) VALUES
        ('M','P','1','A1',NULL,1,'EA'),('M','P','1','A2',' Bearing ',0,'EA'),('M','P','2','B1','Hidden name',9,'EA'),
        ('N','P','1','A1','',1,'EA');").unwrap();
    for (id,material,day,descr) in [("1","N","2024-01-01","Old name"),("2","N","2024-02-01","New name"),("3","N","2024-03-01","")]{
        db.execute("INSERT INTO usage_history VALUES(?,?,'P','1','doc','1','2024',?,'201',?,1,'EA','','','','')",
            rusqlite::params![id,material,day,descr]).unwrap();
    }
    assert_eq!(material_name(&db,"M","A").unwrap(),"Bearing");
    assert_eq!(material_name(&db,"M","").unwrap(),"Hidden name");
    assert_eq!(material_name(&db,"N","A").unwrap(),"New name");
    assert_eq!(material_name(&db,"X","").unwrap(),"");
}

#[test]
fn forecast_uses_rolling_year_matching_units_and_visible_stock(){
    let db=Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!("schema.sql")).unwrap();
    db.execute_batch("INSERT INTO stock(material,plant,sloc,bin,qty,uom) VALUES
        ('M','P','1','A1',10,'EA'),('M','P','1','A2',5,'EA'),
        ('M','P','2','B1',45,'EA'),('M','P','1','A3',2,'KG');").unwrap();
    for (id,location,day,movement,qty) in [
        ("start","1","2023-03-01","201",-100),
        ("end","1","2024-02-29","201",20),
        ("early","1","2023-02-28","201",50),
        ("late","1","2024-03-01","201",40),
        ("in","1","2024-01-20","101",70),
        ("outside","2","2024-01-15","201",120),
    ]{
        db.execute("INSERT INTO usage_history VALUES(?,'M','P',?,'doc','1','2024',?,?,'',?,'EA','','','','')",
            rusqlite::params![id,location,day,movement,qty]).unwrap();
    }
    let today=chrono::NaiveDate::from_ymd_opt(2024,2,29).unwrap();
    let local=usage_forecast(&db,"M","A",today).unwrap();
    assert_eq!(local["from"],"2023-03-01");
    let units=&local["units"];
    assert_eq!(units[0]["uom"],"EA");
    assert_eq!(units[0]["monthly"],10.0);
    assert_eq!(units[0]["stock"],15.0);
    assert_eq!(units[0]["days"],45.75);
    assert_eq!(units[1]["monthly"],0.0);
    assert!(units[1]["days"].is_null());
    let all=usage_forecast(&db,"M","",today).unwrap();
    assert_eq!(all["units"][0]["days"],91.5);
}

#[test]
fn level_counts_match_the_reorder_filter(){
    // The balance query needs the columns and functions added at startup.
    let dir=std::env::temp_dir().join(format!("lx02-levels-{}",rand::random::<u64>()));
    std::fs::create_dir(&dir).unwrap();
    let path=dir.join("data.db");
    data::init(&path).unwrap();
    let db=data::connect(&path).unwrap();
    db.execute_batch("INSERT INTO stock(material,bin,qty) VALUES('A','1',9),('A','2',5),('A','3',2),('A','4',0),('B','1',7),('B','2',0);
        INSERT INTO material_planning(key,order_type,min_lot_size,reorder_point,part_no) VALUES('A','PD',1,5,'P');").unwrap();
    let get=|level:&str|{
        let query:Q=[("view","lookup"),("reorder",level)].iter().map(|(k,v)|(k.to_string(),v.to_string())).collect();
        stock(&db,&query,"",false).unwrap()
    };
    let all=get("");
    assert_eq!(all["levels"],json!({"all":6,"zero":2,"unset":1,"above":1,"equal":1,"below":1}));
    assert_eq!(all["sum"]["n"],6);
    for level in ["above","equal","below","zero","unset"]{
        let found=get(level);
        assert_eq!(found["levels"],all["levels"]);
        assert_eq!(found["sum"]["n"],all["levels"][level]);
        assert_eq!(found["rows"].as_array().unwrap().len() as i64,all["levels"][level].as_i64().unwrap());
    }
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}
