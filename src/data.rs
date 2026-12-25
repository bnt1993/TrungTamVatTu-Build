use crate::{common::*,excel::*};
use rusqlite::{Connection,TransactionBehavior,params};
use serde_json::{json,Value};
use std::{collections::{HashMap,HashSet,VecDeque},io::{Read,Write},path::Path,time::Duration};
use flate2::{read::GzDecoder,write::GzEncoder,Compression};
const MAX_BYTES:usize=256*1024*1024;
pub fn connect(path:&Path)->Result<Connection>{let db=Connection::open(path)?;db.busy_timeout(Duration::from_secs(5))?;db.pragma_update(None,"foreign_keys","ON")?;
    db.create_scalar_function("vn_lower",1,rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,|ctx|{
        Ok(ctx.get::<Option<String>>(0)?.unwrap_or_default().to_lowercase())
    })?;
    db.create_scalar_function("bin_in_scope",2,rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,|ctx|{
        let bin=ctx.get::<Option<String>>(0)?.unwrap_or_default();
        let scope=ctx.get::<Option<String>>(1)?.unwrap_or_default();
        Ok(in_scope(&bin,&scope))
    })?;
    // The needle list is constant for a filter. Split once per connection,
    // then lowercase the candidate once per row even for 100 search terms.
    let mut lists = HashMap::<Vec<u8>, Vec<String>>::new();
    db.create_scalar_function("stock_contains",2,rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,move |ctx|{
        let Some(value)=ctx.get::<Option<String>>(0)? else {return Ok(false)};
        let rusqlite::types::ValueRef::Text(key)=ctx.get_raw(1) else {return Ok(false)};
        if !lists.contains_key(key){
            lists.insert(key.to_vec(),String::from_utf8_lossy(key).lines().map(str::to_owned).collect());
        }
        let value=value.to_lowercase();
        Ok(lists[key].iter().any(|term| value.contains(term.as_str())))
    })?;
    Ok(db)}
// searched uses the same UTC, millisecond RFC 3339 format as now().
// Pinning affects order and manual clearing, never the retention deadline.
pub fn search_cutoff()->String{
    (chrono::Utc::now()-chrono::Duration::days(30))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis,true)
}
pub fn purge_searches(db:&Connection)->Result<usize>{
    Ok(db.execute("DELETE FROM stock_searches WHERE searched<=?",[search_cutoff()])?)
}

pub fn init(path:&Path)->Result<()>{
    let mut db=connect(path)?;db.pragma_update(None,"journal_mode","WAL")?;db.execute_batch(include_str!("schema.sql"))?;
    for(t,c,d)in [("stock_searches","pinned","INTEGER NOT NULL DEFAULT 0"),
        ("stock_searches","uses","INTEGER NOT NULL DEFAULT 1"),
        ("material_requests","descr","TEXT"),
        ("material_requests","deleted_by","TEXT"),
        ("material_requests","deleted_at","TEXT"),
        ("material_requests","delete_reason","TEXT"),
        ("material_requests","cart_id","INTEGER"),
        ("material_requests","due_date","TEXT"),
        ("material_requests","asked_qty","REAL"),
        ("material_requests","split_from","INTEGER"),
        ("material_requests","revision","INTEGER NOT NULL DEFAULT 1"),
        ("material_requests","search_text","TEXT"),("material_requests","owner_label","TEXT"),
        ("users","view_prices","INTEGER NOT NULL DEFAULT 0"),
        ("users","view_all_requests","INTEGER NOT NULL DEFAULT 0"),
        ("material_requests","transfer_verified_by","TEXT"),
        ("material_requests","transfer_verified_at","TEXT"),
        ("users","activation_hash","TEXT"),("users","temp_until","INTEGER"),
        ("material_requests","cancelled_by","TEXT"),("material_requests","cancelled_at","TEXT"),
        ("material_requests","request_type","TEXT NOT NULL DEFAULT 'receive'"),
        ("material_requests","note","TEXT NOT NULL DEFAULT ''"),
        ("material_requests","returned_by","TEXT"),
        ("material_requests","returned_at","TEXT"),
        ("material_requests","transferred","INTEGER NOT NULL DEFAULT 0 CHECK(transferred IN (0,1))"),
        ("material_requests","transfer_changed_by","TEXT"),
        ("material_requests","transfer_changed_at","TEXT"),("users","title","TEXT NOT NULL DEFAULT ''"),("users","defhash","TEXT NOT NULL DEFAULT ''"),("users","must","INTEGER NOT NULL DEFAULT 0"),("imports","scope","TEXT NOT NULL DEFAULT ''"),("imports","replaced","INTEGER NOT NULL DEFAULT 0"),("imports","sheet","TEXT NOT NULL DEFAULT ''"),("imports","mode","TEXT NOT NULL DEFAULT ''"),("imports","added","INTEGER NOT NULL DEFAULT 0"),("imports","updated","INTEGER NOT NULL DEFAULT 0"),("imports","unchanged","INTEGER NOT NULL DEFAULT 0"),("imports","zeroed","INTEGER NOT NULL DEFAULT 0"),("imports","missing","INTEGER NOT NULL DEFAULT 0")]{
        if !rows(&db,&format!("PRAGMA table_info({t})"),&[])?.iter().any(|r|r["name"]==c){db.execute_batch(&format!("ALTER TABLE {t} ADD COLUMN {c} {d}"))?;}
    }
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch("CREATE INDEX IF NOT EXISTS ix_cart_id ON material_requests(cart_id) WHERE cart_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS ix_open_requests ON material_requests(id DESC,bin) WHERE confirmed_by IS NULL AND cancelled_by IS NULL;
        CREATE TABLE IF NOT EXISTS request_events(seq INTEGER PRIMARY KEY, request_id INTEGER NOT NULL, actor TEXT NOT NULL, operation TEXT NOT NULL, at TEXT NOT NULL, previous TEXT, current TEXT);
        CREATE INDEX IF NOT EXISTS ix_request_events ON request_events(request_id,seq);")?;
    if !rows(&tx,"PRAGMA table_info(request_events)",&[])?.iter().any(|r|r["name"]=="reason"){
        tx.execute_batch("ALTER TABLE request_events ADD COLUMN reason TEXT NOT NULL DEFAULT ''")?;
    }
    tx.execute_batch("CREATE INDEX IF NOT EXISTS ix_recent_search ON stock_searches(owner,pinned DESC,searched DESC,id DESC)")?;
    tx.execute_batch("CREATE INDEX IF NOT EXISTS ix_search_expiry ON stock_searches(searched)")?;
    purge_searches(&tx)?;
    // Snapshot names on legacy requests without changing their revision or status.
    tx.execute("UPDATE material_requests SET descr=COALESCE((
        SELECT s.descr FROM stock s WHERE s.material=material_requests.material
        AND s.bin=material_requests.bin AND COALESCE(s.uom,'')=material_requests.uom
        AND trim(s.descr)<>'' ORDER BY s.rowid LIMIT 1
    ),''), search_text=NULL WHERE descr IS NULL",[])?;
    // Backfill existing rows in bounded batches without changing their revision.
    let mut cursor=0;
    loop {
        let batch=rows(&tx,"SELECT r.*,u.name AS requester_name FROM material_requests r LEFT JOIN users u ON u.id=r.owner WHERE r.id>? AND (r.search_text IS NULL OR r.owner_label IS NULL) ORDER BY r.id LIMIT 500",&[json!(cursor)])?;
        if batch.is_empty(){break}
        for mut row in batch {
            cursor=n(&row,"id");
            if row["owner_label"].is_null(){
                let label=crate::requester_label(&text(&row,"requester_name"),&text(&row,"owner"));
                tx.execute("UPDATE material_requests SET owner_label=? WHERE id=?",params![label,cursor])?;
                row["owner_label"]=json!(label);
            }
            crate::index_request(&tx,&row)?;
        }
    }
    // Discard obsolete V3.6 activation data without extending the original deadline.
    tx.execute("UPDATE users SET activation_hash=NULL WHERE activation_hash IS NOT NULL",[])?;
    crate::accounts::retire_legacy_sessions(&tx)?;
    if one(&tx,"SELECT 1 FROM database_meta WHERE key='archive_v1'",&[])?.is_null(){
        let at=now();
        for kind in ["stock","history","machines"]{let mut pos=i64::MIN;let mut part=0;let c=cols(kind)?;let table=table(kind)?;loop{
            let r=rows(&tx,&format!("SELECT rowid archive_rowid,{} FROM {table} WHERE rowid>? ORDER BY rowid LIMIT 10000",c.join(",")),&[json!(pos)])?;
            if r.is_empty(){break}pos=n(r.last().unwrap(),"archive_rowid");part+=1;
            append_batch(&tx,kind,&r,&format!("Dữ liệu trước khi nâng cấp · phần {part}"),"migration","",&at,&json!({}),true)?;
        }}
        exec(&tx,"INSERT INTO database_meta(key,value) VALUES('archive_v1',?)",&[json!(at)])?;
    }
    crate::recovery::initialize(&tx)?;
    crate::planning::initialize(&tx)?;
    tx.execute("UPDATE users SET defhash='' WHERE defhash<>''",[])?;
    let mut password=None;
    if count(&tx,"SELECT COUNT(*) n FROM users",&[])?==0{
        let pw=hex::encode(rand::random::<[u8;12]>());let h=bcrypt::hash(&pw,10).map_err(Error::internal)?;
        exec(&tx,"INSERT INTO users(id,name,hash,defhash,must,role,scope,active) VALUES('admin','Quản trị',?,?,1,'admin','',1)",&[json!(h),json!("")])?;password=Some(pw);
    }
    tx.commit()?;if let Some(pw)=password{println!("Tài khoản đầu tiên -> ID: admin | Mật khẩu: {pw} (bắt buộc đổi khi đăng nhập)");}
    Ok(())
}
pub fn latest(db:&Connection)->Result<Value>{let r=one(db,"SELECT id,at FROM imports ORDER BY id DESC LIMIT 1",&[])?;Ok(if r.is_null(){json!({"id":0,"at":null})}else{r})}
pub fn revision(db:&Connection,k:&str)->Result<i64>{usage_kind(k)?;Ok(n(&one(db,"SELECT COALESCE(MAX(id),0) id FROM usage_imports WHERE kind=?",&[json!(k)])?,"id"))}
pub fn append_batch(db:&Connection,k:&str,data:&[Value],file:&str,uid:&str,scope:&str,at:&str,stats:&Value,baseline:bool)->Result<i64>{
    let c=cols(k)?;if data.len()>MAX_ROWS{return Err(Error::new(413,"Phiên dữ liệu quá lớn."))}
    let raw=serde_json::to_vec(&json!({"version":1,"source":k,"fields":c,"rows":data.iter().map(|r|arr(r,c)).collect::<Vec<_>>()}))?;
    if raw.len()>MAX_BYTES{return Err(Error::new(413,"Phiên dữ liệu quá lớn để lưu."))}let hash=sha(&raw);
    if one(db,"SELECT 1 FROM database_payloads WHERE hash=?",&[json!(hash)])?.is_null(){
        let mut gz=GzEncoder::new(Vec::new(),Compression::new(6));gz.write_all(&raw)?;let packed=gz.finish()?;
        db.execute("INSERT INTO database_payloads(hash,payload,bytes,raw_bytes) VALUES(?,?,?,?)",params![hash,packed,packed.len() as i64,raw.len() as i64])?;
    }
    exec(db,"INSERT INTO database_batches(source,file,uid,scope,at,rows,added,updated,unchanged,zeroed,missing,baseline,payload_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",&[json!(k),json!(file),json!(uid),json!(scope),json!(at),json!(data.len()),json!(n(stats,"added")),json!(n(stats,"updated")),json!(n(stats,"unchanged")),json!(n(stats,"zeroed")),json!(n(stats,"missing")),json!(baseline),json!(hash)])?;
    Ok(db.last_insert_rowid())
}
fn equals(a:&Value,b:&Value,c:&[&str])->bool{c.iter().all(|k|if *k=="qty"{a[*k].as_f64()==b[*k].as_f64()}else{val(&a[*k])==val(&b[*k])})}
fn identity(r:&Value)->Vec<String>{["material","plant","sloc","stype","bin","cat","batch","sp","spno"].iter().map(|k|text(r,k).trim().to_uppercase()).collect()}
fn receipt(r:&Value)->Vec<String>{vec![text(r,"gr"),text(r,"uom").trim().to_uppercase()]}
pub fn stock_plan(db:&Connection,data:&[Value],scope:&str,apply:bool)->Result<Value>{
    let (s,a)=scope_sql(scope,"");let current=rows(db,&format!("SELECT rowid id,{} FROM stock WHERE {s} ORDER BY rowid",STOCK.join(",")),&a)?;
    let mut groups:HashMap<Vec<String>,VecDeque<usize>>=HashMap::new();let mut by_receipt:HashMap<(Vec<String>,Vec<String>),VecDeque<usize>>=HashMap::new();
    for(i,r)in current.iter().enumerate(){let key=identity(r);groups.entry(key.clone()).or_default().push_back(i);by_receipt.entry((key,receipt(r))).or_default().push_back(i)}
    let mut used=HashSet::new();let(mut added,mut updated,mut unchanged,mut zeroed,mut missing)=(0,0,0,0,0);
    fn next(q:Option<&mut VecDeque<usize>>,used:&HashSet<usize>)->Option<usize>{let q=q?;while let Some(i)=q.pop_front(){if !used.contains(&i){return Some(i)}}None}
    let insert=format!("INSERT INTO stock({}) VALUES({})",STOCK.join(","),marks(STOCK.len()));
    let update=format!("UPDATE stock SET {} WHERE rowid=?",STOCK.iter().map(|k|format!("{k}=?")).collect::<Vec<_>>().join(","));
    for r in data{let key=identity(r);let old=next(by_receipt.get_mut(&(key.clone(),receipt(r))),&used).or_else(||next(groups.get_mut(&key),&used));
        if let Some(i)=old{used.insert(i);if equals(&current[i],r,STOCK){unchanged+=1}else{updated+=1;if apply{let mut args=arr(r,STOCK);args.push(current[i]["id"].clone());exec(db,&update,&args)?;}}}else{added+=1;if apply{exec(db,&insert,&arr(r,STOCK))?;}}
    }
    for(i,r)in current.iter().enumerate(){if !used.contains(&i){missing+=1;if r["qty"].as_f64()!=Some(0.){zeroed+=1;if apply{exec(db,"UPDATE stock SET qty=0 WHERE rowid=?",&[r["id"].clone()])?;}}}}
    Ok(json!({"added":added,"updated":updated,"unchanged":unchanged,"zeroed":zeroed,"missing":missing,"matched":used.len(),"current":current.len()}))
}
pub fn usage_plan(db:&Connection,k:&str,data:&[Value],apply:bool)->Result<Value>{
    usage_kind(k)?;let c=cols(k)?;let t=table(k)?;
    let find=format!("SELECT {} FROM {t} WHERE key=?",c.join(","));
    let upsert=format!("INSERT INTO {t}({}) VALUES({}) ON CONFLICT(key) DO UPDATE SET {}",c.join(","),marks(c.len()),c[1..].iter().map(|f|format!("{f}=excluded.{f}")).collect::<Vec<_>>().join(","));
    let(mut added,mut updated,mut unchanged)=(0,0,0);
    for r in data{let old=one(db,&find,&[r["key"].clone()])?;if old.is_null(){added+=1}else if equals(&old,r,c){unchanged+=1;continue}else{updated+=1}if apply{exec(db,&upsert,&arr(r,c))?;}}
    Ok(json!({"added":added,"updated":updated,"unchanged":unchanged}))
}
pub fn stock_token(u:&Value)->String{sha(format!("{}\0{}",text(u,"id"),text(u,"scope")).as_bytes())}
fn parse_import_files(files:&[(String,axum::body::Bytes)],kind:&str,scope:&str,skip_invalid:bool)->Result<Parsed>{
    let mut parts=files.iter().map(|(name,bytes)|{
        parse_rows(bytes,kind,scope,skip_invalid).map_err(|mut err|{
            err.1["error"]=json!(format!("{name}: {}",text(&err.1,"error")));
            err
        })
    });
    let mut parsed=parts.next().ok_or_else(||Error::bad("Chưa chọn file Excel"))??;
    if files.len()==1{return Ok(parsed)}
    let stock=kind=="stock";
    let mut stock_keys:HashSet<_>=if stock{parsed.data.iter().map(identity).collect()}else{HashSet::new()};
    let mut usage_keys:HashMap<_,_>=if stock{HashMap::new()}else{
        parsed.data.iter().enumerate().map(|(index,row)|(text(row,"key"),index)).collect()
    };
    let mut duplicates=0;
    let mut row_count=parsed.data.len();
    for (part,(filename,_)) in parts.zip(files.iter().skip(1)){
        let part=part?;
        row_count+=part.data.len();
        if row_count>MAX_ROWS{return Err(Error::bad("Tổng số dòng của các file vượt 150.000."))}
        if stock{
            let keys:HashSet<_>=part.data.iter().map(identity).collect();
            if !stock_keys.is_disjoint(&keys){return Err(Error::bad(format!("{filename}: Có dòng tồn kho trùng khóa giữa các file. Kiểm tra lại để tránh ghi trùng tồn.")))}
            stock_keys.extend(keys);
            parsed.data.extend(part.data);
        }else{
            for row in part.data{
                let key=text(&row,"key");
                if let Some(index)=usage_keys.get(&key){
                    if parsed.data[*index]!=row{return Err(Error::bad(format!("{filename}: Cùng một khóa có dữ liệu khác nhau giữa các file.")))}
                    duplicates+=1;
                }else{
                    usage_keys.insert(key,parsed.data.len());
                    parsed.data.push(row);
                }
            }
        }
        parsed.error_count+=part.error_count;
        for mut err in part.errors.into_iter().take(30usize.saturating_sub(parsed.errors.len())){
            err["msg"]=json!(format!("{filename}: {}",text(&err,"msg")));
            parsed.errors.push(err);
        }
        parsed.warnings.extend(part.warnings.into_iter().map(|w|format!("{filename}: {w}")));
    }
    if duplicates>0{parsed.warnings.push(format!("Gộp {duplicates} dòng giống nhau giữa các file."))}
    parsed.sheet=format!("{} file",files.len());
    Ok(parsed)
}
pub fn import(db:&mut Connection,u:&Value,token:&str,k:&str,files:&[(String,axum::body::Bytes)],fields:&Q,preview:bool)->Result<Value>{
    let scope=text(u,"scope");let uid=text(u,"id");let stock=k=="stock";if !stock{usage_kind(k)?;if !scope.is_empty(){return Err(Error::new(403,"Chỉ tài khoản toàn kho được cập nhật dữ liệu bổ sung."))}}
    let fingerprints=files.iter().map(|(_,bytes)|sha(bytes)).collect::<Vec<_>>();
    let digest=if fingerprints.len()==1{fingerprints[0].clone()}else{sha(fingerprints.join(":").as_bytes())};
    let scope_token=stock_token(u);
    let direct=!preview && q(fields,"mode")=="direct";
    let expected_revision=if direct {
        Some(if stock{n(&latest(db)?,"id")}else{revision(db,k)?})
    }else{q(fields,"revision").parse::<i64>().ok()};
    if !preview&&!direct&&(q(fields,"digest")!=digest||(stock&&q(fields,"scopeToken")!=scope_token)||q(fields,"revision").parse::<i64>().is_err()){return Err(Error::new(409,"File hoặc phạm vi đã thay đổi. Hãy kiểm tra lại trước khi cập nhật."))}
    let parsed=parse_import_files(files,k,&scope,direct&&!stock&&k!="prices")?;
    let tx=db.transaction_with_behavior(if preview{TransactionBehavior::Deferred}else{TransactionBehavior::Immediate})?;
    // Revalidate principal after Excel parsing; do not allow a concurrent role/scope change to authorize a stale import.
    let principal=crate::accounts::session(&tx,token,&["admin","keeper"],false)?;
    if principal.is_null()||principal["role"]!=u["role"]||principal["scope"]!=u["scope"]||n(&principal,"must")!=0{return Err(Error::new(403,"Quyền hoặc phiên đã thay đổi. Vui lòng đăng nhập lại."))}
    let rev=if stock{n(&latest(&tx)?,"id")}else{revision(&tx,k)?};
    if !preview&&expected_revision!=Some(rev){return Err(Error::new(409,"Nguồn dữ liệu đã được cập nhật. Hãy kiểm tra lại file."))}
    let stats=if stock{stock_plan(&tx,&parsed.data,&scope,!preview)?}else{usage_plan(&tx,k,&parsed.data,!preview)?};
    if direct && stock && n(&stats,"zeroed")>0 {
        return Err(Error::new(409,"Có dòng tồn sẽ về 0. Cần xem trước và xác nhận phiên nhập."));
    }
    // Write-only price access must not disclose existing values via
    // a preview or by comparing changed/unchanged counts.
    let blind=k=="prices" && principal["role"]!="admin" && n(&principal,"view_prices")!=1;
    let mut res=if preview&&!blind{parsed.preview()}else{json!({"rows":parsed.data.len()})};
    if !blind{
        for(a,b)in stats.as_object().unwrap(){res[a]=b.clone();}
    }
    if direct && !stock {
        res["errorCount"]=json!(parsed.error_count);
        res["errors"]=json!(parsed.errors);
        res["warnings"]=json!(parsed.warnings);
    }
    res["scope"]=json!(scope);res["kind"]=json!(k);
    if preview{res["revision"]=json!(rev);res["digest"]=json!(digest);if stock{res["scopeToken"]=json!(scope_token)}}else{
        let filename=files.iter().map(|(name,_)|name.as_str()).collect::<Vec<_>>().join(" · ").chars().take(260).collect::<String>();let at=now();
        let batch=append_batch(&tx,k,&parsed.data,&filename,&uid,&scope,&at,&stats,false)?;
        if stock{exec(&tx,"INSERT INTO imports(file,rows,uid,at,scope,replaced,sheet,mode,added,updated,unchanged,zeroed,missing) VALUES(?,?,?,?,?,0,?,'merge',?,?,?,?,?)",&[json!(filename),json!(parsed.data.len()),json!(uid),json!(at),json!(scope),json!(parsed.sheet),stats["added"].clone(),stats["updated"].clone(),stats["unchanged"].clone(),stats["zeroed"].clone(),stats["missing"].clone()])?;}
        else{exec(&tx,"INSERT INTO usage_imports(kind,file,rows,added,updated,unchanged,uid,at) VALUES(?,?,?,?,?,?,?,?)",&[json!(k),json!(filename),json!(parsed.data.len()),stats["added"].clone(),stats["updated"].clone(),stats["unchanged"].clone(),json!(uid),json!(at)])?;}
        audit(&tx,&uid,if stock{"Nhập LX02"}else if k=="history"{"Nhập History"}else if k=="prices"{"Nhập giá vật tư"}else if k=="total"{"Nhập Database"}else{"Nhập BM No"},&format!("{filename} · phiên {batch}"))?;res["batch"]=json!(batch);
    }tx.commit()?;Ok(res)
}
fn archive_access(u:&Value)->(String,Vec<Value>){if text(u,"scope").is_empty(){
    let filter=if u["role"]=="admin"{"1=1"}else{"b.source<>'prices'"};
    (filter.into(),vec![])
}else{("b.source='stock' AND b.uid=? AND b.scope=?".into(),vec![u["id"].clone(),u["scope"].clone()])}}
pub fn archive_list(db:&Connection,u:&Value,qv:&Q,file:&str)->Result<Value>{
    let(mut w,mut a)=archive_access(u);let source=q(qv,"source");if !source.is_empty(){cols(source)?;w.push_str(" AND b.source=?");a.push(json!(source));}
    let mut sum=one(db,&format!("SELECT COUNT(*) batches,COALESCE(SUM(b.rows),0) rows FROM database_batches b WHERE {w}"),&a)?;
    let storage=one(db,&format!("SELECT COUNT(*) payloads,COALESCE(SUM(p.bytes),0) bytes FROM database_payloads p WHERE EXISTS (SELECT 1 FROM database_batches b WHERE {w} AND b.payload_hash=p.hash)"),&a)?;
    sum["payloads"]=storage["payloads"].clone();sum["bytes"]=storage["bytes"].clone();
    let pg=page(n(&sum,"batches"),50,q(qv,"page"));let mut b=a.clone();b.push(json!(50));b.push(json!((n(&pg,"page")-1)*50));
    let list=rows(db,&format!("SELECT b.id,b.source,b.file,b.uid,b.scope,b.at,b.rows,b.added,b.updated,b.unchanged,b.zeroed,b.missing,b.baseline,p.bytes FROM database_batches b JOIN database_payloads p ON p.hash=b.payload_hash WHERE {w} ORDER BY b.id DESC LIMIT ? OFFSET ?"),&b)?;
    Ok(json!({"rows":list,"sum":sum,"page":pg["page"],"pages":pg["pages"],"size":50,"restricted":!text(u,"scope").is_empty(),"file":file}))
}
pub fn archive_export(db:&Connection,u:&Value,id:i64)->Result<(String,Vec<Vec<Value>>)>{
    let(w,a)=archive_access(u);let mut args=vec![json!(id)];args.extend(a);
    let req=format!("SELECT b.source,b.rows,b.payload_hash,p.payload,p.raw_bytes FROM database_batches b JOIN database_payloads p ON p.hash=b.payload_hash WHERE b.id=? AND {w}");
    let mut stmt=db.prepare(&req)?;let mut cursor=stmt.query(rusqlite::params_from_iter(args.iter().map(bind)))?;
    let row=cursor.next()?.ok_or_else(||Error::new(404,"Không tìm thấy phiên lưu trong phạm vi được cấp."))?;
    let k:String=row.get(0)?;let count:i64=row.get(1)?;let hash:String=row.get(2)?;let payload:Vec<u8>=row.get(3)?;let raw_bytes:i64=row.get(4)?;
    if raw_bytes<0||raw_bytes as usize>MAX_BYTES{return Err(Error::internal("archive size"))}
    let mut raw=vec![];GzDecoder::new(payload.as_slice()).take((MAX_BYTES+1)as u64).read_to_end(&mut raw)?;
    if raw.len()!=raw_bytes as usize||sha(&raw)!=hash{return Err(Error::internal("archive checksum"))}
    let data:Value=serde_json::from_slice(&raw)?;let c=cols(&k)?;
    if data["version"]!=1||data["source"]!=k||data["fields"]!=json!(c){return Err(Error::internal("archive schema"))}
    let arr=data["rows"].as_array().ok_or_else(||Error::internal("archive rows"))?;if arr.len()!=count as usize||arr.len()>MAX_ROWS{return Err(Error::internal("archive count"))}
    let mut out=vec![];for r in arr{let r=r.as_array().filter(|r|r.len()==c.len()).ok_or_else(||Error::internal("archive row"))?;out.push(if matches!(k.as_str(),"stock"|"total"|"prices"){r.clone()}else{r[1..].to_vec()});}Ok((k,out))
}
// Consistent SQLite backup while readers remain active. A failed backup aborts
// startup migration only when explicitly invoked as part of maintenance.
pub fn backup(path: &Path, dest: &Path) -> Result<()> {
    use rusqlite::OpenFlags;
    use std::fs::OpenOptions;

    let src = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    src.busy_timeout(Duration::from_secs(5))?;
    let reserved = OpenOptions::new().write(true).create_new(true).open(dest)
        .map_err(|err| match err.kind() {
            std::io::ErrorKind::AlreadyExists => Error::bad("File sao lưu đã tồn tại."),
            _ => Error::internal(err),
        })?;

    let result = (|| -> Result<()> {
        let mut dst = Connection::open_with_flags(dest, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let copy = rusqlite::backup::Backup::new(&src, &mut dst)?;
        copy.run_to_completion(128, Duration::from_millis(10), None)?;
        drop(copy);
        let check:String=dst.query_row("PRAGMA quick_check(1)",[],|r|r.get(0))?;
        if check!="ok"{return Err(Error::internal("SQLite backup check failed"))}
        Ok(())
    })();
    drop(reserved);
    if result.is_err() {
        std::fs::remove_file(dest).map_err(Error::internal)?;
    }
    result
}

// Runs on a private copy of a backup before the desktop swaps it in. Sessions
// and queued notifications belong to the past, so they are discarded.
pub fn prepare_restore(path: &Path) -> Result<()> {
    use rusqlite::OpenFlags;
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let _: String = db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
    let check: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if check != "ok" { return Err(Error::internal("restore check failed")) }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let exists = |table: &str| count(&tx, "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name=?", &[json!(table)]).map(|n| n == 1);
    for table in ["users", "stock", "material_requests", "audit", "sessions"] {
        if !exists(table)? { return Err(Error::internal("not a warehouse backup")) }
    }
    if count(&tx, "SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND scope=''", &[])? == 0 {
        return Err(Error::internal("backup has no active administrator"))
    }
    for table in ["push_outbox", "session_presence", "sessions"] {
        if exists(table)? { tx.execute(&format!("DELETE FROM {table}"), [])?; }
    }
    // An old copy must not reopen the one-time Windows recovery path.
    if exists("database_meta")? {
        tx.execute("UPDATE database_meta SET value='closed' WHERE key='legacy_recovery'", [])?;
    }
    audit(&tx, "(máy chính)", "Khôi phục bản sao lưu", "")?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
#[test]
fn restore_accepts_only_warehouse_backups() {
    let dir = std::env::temp_dir().join(format!("lx02-restore-{}", rand::random::<u64>()));
    std::fs::create_dir(&dir).unwrap();
    let (junk, copy) = (dir.join("junk.db"), dir.join("copy.db"));
    std::fs::write(&junk, b"not a database").unwrap();
    assert!(prepare_restore(&junk).is_err());
    assert!(prepare_restore(&dir.join("missing.db")).is_err());
    let source = dir.join("data.db");
    init(&source).unwrap();
    let db = connect(&source).unwrap();
    db.execute("INSERT INTO sessions(token,uid,exp) VALUES('s','admin',9)", []).unwrap();
    backup(&source, &copy).unwrap();
    prepare_restore(&copy).unwrap();
    let restored = Connection::open(&copy).unwrap();
    assert_eq!(count(&restored, "SELECT COUNT(*) n FROM sessions", &[]).unwrap(), 0);
    assert_eq!(count(&restored, "SELECT COUNT(*) n FROM users", &[]).unwrap(), 1);
    drop(restored);
    db.execute("UPDATE users SET active=0", []).unwrap();
    let locked = dir.join("locked.db");
    backup(&source, &locked).unwrap();
    assert!(prepare_restore(&locked).is_err());
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(test)]
#[test]
fn concurrent_backups_preserve_the_first_copy() {
    let dir = std::env::temp_dir().join(format!("lx02-backup-{}", rand::random::<u64>()));
    std::fs::create_dir(&dir).unwrap();
    let source = dir.join("source.db");
    let dest = dir.join("backup.db");
    let db = Connection::open(&source).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE stock(qty INTEGER); INSERT INTO stock VALUES (7)").unwrap();

    let barrier = std::sync::Barrier::new(2);
    let run = || {
        barrier.wait();
        backup(&source, &dest).is_ok()
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(&run);
        let second = scope.spawn(&run);
        assert_ne!(first.join().unwrap(), second.join().unwrap());
    });
    db.execute("UPDATE stock SET qty=0", []).unwrap();
    assert!(backup(&source, &dest).is_err());
    let restored = Connection::open(&dest).unwrap();
    let qty: i64 = restored.query_row("SELECT qty FROM stock", [], |row| row.get(0)).unwrap();
    assert_eq!(qty, 7);
    drop(restored);
    drop(db);
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(test)]mod tests{
use super::*;
fn s(material:&str,bin:&str,qty:f64)->Value{let mut a=obj(STOCK,&vec![json!("");STOCK.len()]);a["material"]=json!(material);a["bin"]=json!(bin);a["qty"]=json!(qty);a}
#[test]fn reconciliation(){let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();let old=vec![s("A","01",10.),s("B","02",8.),s("A","03",4.)];stock_plan(&db,&old,"",true).unwrap();let new=vec![s("A","01",7.),s("C","04",5.)];let p=stock_plan(&db,&new,"",true).unwrap();assert_eq!(p["updated"],1);assert_eq!(p["added"],1);assert_eq!(p["zeroed"],2);assert_eq!(count(&db,"SELECT COUNT(*) n FROM stock",&[]).unwrap(),4);assert_eq!(stock_plan(&db,&new,"",false).unwrap()["unchanged"],2);}
#[test]fn scope(){let db=Connection::open_in_memory().unwrap();db.execute_batch(include_str!("schema.sql")).unwrap();stock_plan(&db,&[s("A","01",10.),s("A","02",8.)],"",true).unwrap();stock_plan(&db,&[s("A","01",7.)],"01",true).unwrap();assert_eq!(one(&db,"SELECT qty FROM stock WHERE bin='02'",&[]).unwrap()["qty"].as_f64(),Some(8.));}
}
