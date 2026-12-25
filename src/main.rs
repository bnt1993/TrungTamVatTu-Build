mod admin_log;
mod auto_import;
mod planning;
mod extras;
mod orders;
mod lan;
mod scan;
mod photos;
mod accounts;
mod recovery;
mod common;
mod data;
mod excel;
mod query;
mod push;
mod xlsx_meta;
use crate::common::*;
use axum::{body::{Body,Bytes,to_bytes},extract::{ConnectInfo,Request,State},http::{HeaderMap,HeaderValue,Method,StatusCode,header},response::{IntoResponse,Response},routing::{any,get},Json,Router};
use rusqlite::{Connection,TransactionBehavior};
use serde_json::{json,Value};
use std::{net::SocketAddr,path::PathBuf,sync::Arc,time::Duration};
use tokio::sync::Semaphore;
use percent_encoding::percent_decode_str;
const MAX_FILE:usize=30*1024*1024;
const MAX_IMPORT_BYTES:usize=60*1024*1024;
const MAX_IMPORT_FILES:usize=10;
#[derive(Clone)]
struct AppState{shutdown:tokio::sync::watch::Receiver<bool>,reset_limiter:Arc<accounts::Limiter>,changes:tokio::sync::broadcast::Sender<(String,String)>,db:PathBuf,secure:bool,origin:Option<String>,trust_proxy:bool,limiter:Arc<accounts::Limiter>,uploads:Arc<Semaphore>,inputs:Arc<Semaphore>,slots:Arc<Semaphore>,push:Option<Arc<push::Config>>}
struct Upload{files:Vec<(String,Bytes)>,fields:Q}
struct Input{json:Value,upload:Option<Upload>}
// Keeps the serialised reply so a large one can be compressed for the client.
#[derive(Clone)]
struct JsonBody(axum::body::Bytes);
fn reply(v:Value)->Result<Response>{
    let body=axum::body::Bytes::from(serde_json::to_vec(&v)?);
    let mut response=Response::new(Body::from(body.clone()));
    response.headers_mut().insert(header::CONTENT_TYPE,HeaderValue::from_static("application/json"));
    response.extensions_mut().insert(JsonBody(body));
    Ok(response)
}
fn compress(mut response:Response)->Response{
    use std::io::Write;
    let Some(JsonBody(body))=response.extensions_mut().remove::<JsonBody>() else{return response};
    if body.len()<1024{return response}
    let mut gz=flate2::write::GzEncoder::new(Vec::new(),flate2::Compression::fast());
    let Ok(packed)=gz.write_all(&body).and_then(|_|gz.finish()) else{return response};
    let headers=response.headers_mut();
    headers.insert(header::CONTENT_ENCODING,HeaderValue::from_static("gzip"));
    headers.insert(header::VARY,HeaderValue::from_static("Accept-Encoding"));
    headers.remove(header::CONTENT_LENGTH);
    *response.body_mut()=Body::from(packed);
    response
}
fn headerstr<'a>(h:&'a HeaderMap,k:&str)->&'a str{h.get(k).and_then(|v|v.to_str().ok()).unwrap_or("")}
fn cookie(h:&HeaderMap)->String{headerstr(h,"cookie").split(';').map(str::trim).find_map(|v|v.strip_prefix("sid=")).filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())).unwrap_or("").to_owned()}
fn with_cookie(mut r: Response, token: &str, secure: bool, max_age: Option<i64>) -> Result<Response> {
    let mut value = format!("sid={token}; HttpOnly; SameSite=Strict; Path=/");
    if let Some(seconds) = max_age {
        value.push_str(&format!("; Max-Age={seconds}"));
    }
    if secure {
        value.push_str("; Secure");
    }
    r.headers_mut().insert(header::SET_COOKIE,HeaderValue::from_str(&value).map_err(Error::internal)?);Ok(r)
}
fn secure_headers(mut r:Response,s:&AppState)->Response{
    let h=r.headers_mut();
    for(k,v)in [("x-content-type-options","nosniff"),("x-frame-options","DENY"),("cross-origin-resource-policy","same-origin"),("cross-origin-opener-policy","same-origin"),("permissions-policy","camera=(), microphone=(), geolocation=(), payment=(), usb=()"),("cache-control","no-store"),("referrer-policy","same-origin"),("content-security-policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")]{h.insert(k,HeaderValue::from_static(v));}
    if s.secure{h.insert("strict-transport-security",HeaderValue::from_static("max-age=31536000"));}r
}
fn origin_check(s:&AppState,method:&Method,h:&HeaderMap)->Result<()>{
    if matches!(method.as_str(),"GET"|"HEAD"|"OPTIONS"){return Ok(())}
    if matches!(headerstr(h,"sec-fetch-site"),"cross-site"|"same-site")
        || headerstr(h,"x-lx02-request")!="1" {
        return Err(Error::new(403,"Yêu cầu không đến từ ứng dụng hoặc nguồn không được phép. Hãy tải lại trang."))
    }
    let origin=headerstr(h,"origin");
    if !origin.is_empty(){
        let scheme=if s.secure{"https"}else{"http"};let default=format!("{scheme}://{}",headerstr(h,"host"));
        let expected=s.origin.as_deref().unwrap_or(&default);
        let a=url::Url::parse(origin).map_err(|_|Error::new(403,"Nguồn yêu cầu không hợp lệ"))?;
        let b=url::Url::parse(expected).map_err(|_|Error::new(403,"Nguồn yêu cầu không hợp lệ"))?;
        if a.origin()!=b.origin()||!matches!(a.scheme(),"http"|"https"){return Err(Error::new(403,"Nguồn yêu cầu không hợp lệ"))}
    }Ok(())
}
fn stock_route(path:&str)->bool{
    matches!(path,"/api/stock"|"/api/stock.csv"|"/api/stock.xlsx")
}
async fn input(req:Request)->Result<Input>{
    let content=headerstr(req.headers(),"content-type").to_owned();
    let import=req.uri().path().starts_with("/api/import")||req.uri().path().starts_with("/api/usage/import/");
    if content.to_ascii_lowercase().starts_with("multipart/form-data"){
        let boundary=multer::parse_boundary(&content).map_err(|_|Error::bad("Form tải lên không hợp lệ."))?;
        let limit=if import{MAX_IMPORT_BYTES}else{MAX_FILE};
        let bytes=to_bytes(req.into_body(),limit+64*1024).await.map_err(|_|Error::new(413,format!("Tổng dung lượng vượt {} MB.",limit/(1024*1024))))?;
        let stream=futures_util::stream::once(async move{Ok::<Bytes,std::io::Error>(bytes)});
        let mut m=multer::Multipart::new(stream,boundary);
        let mut files=Vec::new();let mut fields=Q::new();let mut total=0;
        while let Some(f)=m.next_field().await.map_err(|_|Error::bad("File tải lên không hợp lệ."))?{
            let name=f.name().unwrap_or("").to_owned();
            if name=="file"{
                if files.len()>=if import{MAX_IMPORT_FILES}else{1}{
                    return Err(Error::bad(if import{"Chọn tối đa 10 file mỗi lần."}else{"Chỉ tải một file mỗi lần."}))
                }
                let filename=f.file_name().unwrap_or("").replace('\\',"/").split('/').last().unwrap_or("").to_owned();
                if !(filename.to_ascii_lowercase().ends_with(".xlsx")||filename.to_ascii_lowercase().ends_with(".xls")){return Err(Error::bad("Chỉ chấp nhận file .xlsx hoặc .xls"))}
                let bytes=f.bytes().await.map_err(|_|Error::bad("Không đọc được file."))?;
                if bytes.len()>MAX_FILE{return Err(Error::new(413,"File quá lớn (tối đa 30 MB)."))}
                total+=bytes.len();
                if total>limit{return Err(Error::new(413,"Tổng dung lượng các file vượt giới hạn."))}
                files.push((filename,bytes));
            }else{
                if fields.len()>=6||name.len()>80||fields.contains_key(&name){return Err(Error::bad("Tham số tải lên không hợp lệ."))}
                let v=f.text().await.map_err(|_|Error::bad("Tham số tải lên không hợp lệ."))?;if v.len()>512{return Err(Error::bad("Tham số tải lên quá dài."))}fields.insert(name,v);
            }
        }
        if files.is_empty(){return Err(Error::bad("Chưa chọn file Excel"))}
        Ok(Input{json:json!({}),upload:Some(Upload{files,fields})})
    }else{
        let limit=if stock_route(req.uri().path())||req.uri().path()=="/api/search-history"{256*1024}else{100*1024};
        let bytes=to_bytes(req.into_body(),limit).await.map_err(|_|Error::new(413,"Yêu cầu quá lớn."))?;
        let json=if bytes.is_empty(){json!({})}else{serde_json::from_slice(&bytes).map_err(|_|Error::bad("Dữ liệu yêu cầu không hợp lệ."))?};
        Ok(Input{json,upload:None})
    }
}
fn file(i:&Input)->Result<&Upload>{i.upload.as_ref().ok_or_else(||Error::bad("Chưa chọn file Excel"))}
fn download(name:&str,mime:&str,body:Vec<u8>)->Result<Response>{
    let mut r=Response::new(Body::from(body));r.headers_mut().insert(header::CONTENT_TYPE,HeaderValue::from_str(mime).map_err(Error::internal)?);
    r.headers_mut().insert(header::CONTENT_DISPOSITION,HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).map_err(Error::internal)?);Ok(r)
}
fn xlsx(name:&str,h:&[&str],r:&[Vec<Value>],sheet:&str)->Result<Response>{download(&format!("{name}.xlsx"),"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",excel::excel(h,r,sheet)?)}
fn require_global(u:&Value)->Result<()>{if !text(u,"scope").is_empty(){Err(Error::new(403,"Chỉ tài khoản toàn kho được cập nhật dữ liệu bổ sung."))}else{Ok(())}}
fn shift_label(created:&str)->&'static str {
    use chrono::Timelike;
    let Ok(t)=chrono::DateTime::parse_from_rfc3339(created) else {return "—"};
    let local=t.with_timezone(&chrono::Utc)+chrono::Duration::hours(7);
    match local.hour()*60+local.minute() {
        360..=869=>"Ca 1",
        870..=1379=>"Ca 2",
        _=>"Ngoài ca",
    }
}
#[test]
fn shift_boundaries_vietnam(){
    for (utc,expected) in [("22:59","Ngoài ca"),("23:00","Ca 1"),("07:29","Ca 1"),
                           ("07:30","Ca 2"),("15:59","Ca 2"),("16:00","Ngoài ca")]{
        assert_eq!(shift_label(&format!("2026-12-15T{utc}:00Z")),expected);
    }
}
fn request_status(request:&Value)->&'static str{
    if !request["deleted_by"].is_null(){"Đã xóa"}
    else if !request["cancelled_by"].is_null(){"Đã hủy"}
    else if !request["returned_by"].is_null(){"Đã hoàn trả"}
    else if request["confirmed_by"].is_null(){"Chờ xác nhận"}
    else if request["request_type"]=="loan"{"Đang mượn"}
    else{"Đã xác nhận"}
}
fn request_fields(body:&Value)->Result<(Option<&str>,Option<&str>)>{
    let request_type=match body.get("request_type"){
        None=>None,
        Some(v)=>Some(v.as_str().filter(|s|matches!(*s,"receive"|"loan"))
            .ok_or_else(||Error::bad("Chọn Mượn hoặc Nhận."))?),
    };
    let note=match body.get("note"){
        None=>None,
        Some(v)=>Some(v.as_str().map(str::trim).filter(|s|s.chars().count()<=500)
            .ok_or_else(||Error::bad("Ghi chú tối đa 500 ký tự."))?),
    };
    Ok((request_type,note))
}
fn requester_label(name:&str,id:&str)->String{
    match name.split_whitespace().next_back(){
        Some(last) if !name.trim().eq_ignore_ascii_case(id)=>format!("{last}-{id}"),
        _=>id.to_owned()
    }
}
#[test]
fn requester_label_keeps_id(){
    assert_eq!(requester_label("  Nguyễn Văn   An  ","0012"),"An-0012");
    assert_eq!(requester_label("Ánh","NV-02"),"Ánh-NV-02");
    assert_eq!(requester_label("","0012"),"0012");
    assert_eq!(requester_label("viewer","viewer"),"viewer");
}
fn index_request(db:&Connection,row:&Value)->Result<()>{
    let key=["id","owner","owner_label","material","descr","bin","uom","note","delete_reason"].map(|k|text(row,k)).join(" ").to_lowercase();
    db.execute("UPDATE material_requests SET search_text=? WHERE id=?",rusqlite::params![key,n(row,"id")])?;
    Ok(())
}
const REQUEST_COLUMNS:&str="*,(SELECT reason FROM request_events e WHERE e.request_id=material_requests.id AND e.reason<>'' ORDER BY e.seq DESC LIMIT 1) AS last_reason";
fn request_page(db:&Connection,filter:&str,args:&[Value],wanted:&str,managed:bool)->Result<Response>{
    let total=count(db,&format!("SELECT COUNT(*) n FROM material_requests WHERE {filter}"),args)?;
    let mut result=page(total,50,wanted);
    let offset=(n(&result,"page")-1)*50;
    let columns=if managed{REQUEST_COLUMNS}else{"*"};
    result["rows"]=json!(rows(db,&format!("SELECT {columns} FROM material_requests WHERE {filter} ORDER BY id DESC LIMIT 50 OFFSET {offset}"),args)?);
    reply(result)
}
fn read_api(db:&Connection,s:&AppState,token:&str,path:&str,qv:&Q)->Result<Response>{
    let u=accounts::session(db,token,&[],path=="/api/me")?;
    let scope=text(&u,"scope");let role=text(&u,"role");
    let prices=role=="admin"||n(&u,"view_prices")==1;
    let guard=|roles:&[&str]|if roles.contains(&role.as_str()){Ok(())}else{Err(Error::new(403,"Tài khoản không đủ quyền"))};
    // The star filter always uses the signed-in account.
    let starred;
    let qv=if stock_route(path) && (qv.contains_key("starred")||qv.contains_key("starred_by")){
        let mut own=qv.clone();
        own.remove("starred_by");
        if q(qv,"starred")=="1"{own.insert("starred_by".into(),text(&u,"id"));}
        starred=own;&starred
    }else{qv};
    match path{
        "/api/notices"=>reply(extras::notices(db,&u)?),
        "/api/marks"=>reply(extras::marks(db,&u)?),
        "/api/templates"=>reply(extras::templates(db,&u)?),
        "/api/report"|"/api/report.xlsx"=>{
            guard(&["admin","keeper"])?;
            let export=path.ends_with(".xlsx");
            let hall=q(qv,"hall");
            let report=extras::report(db,q(qv,"period"),q(qv,"day"),hall,&scope,if export{10_000}else{50})?;
            if !export{return reply(report)}
            let name=format!("bao-cao-{}-{}{}{hall}.xlsx",if report["period"]=="week"{"tuan"}else{"thang"},text(&report,"from"),if hall.is_empty(){""}else{"-"});
            download(&name,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",extras::report_book(&report)?)
        },
        "/api/me"=>{let mut user=u; user["server_version"]=json!(env!("CARGO_PKG_VERSION")); user["material_requests"]=json!(true);user["password_requests"]=json!(true); reply(user)},
        "/api/requests/slip"=>reply(orders::slip(db,&u,q(qv,"id"))?),
        "/api/online"=>{guard(&["admin"])?;require_global(&u)?;reply(orders::online(db)?)},
        "/api/search-history"=>reply(json!(rows(db,"SELECT id,filters,searched,pinned,uses FROM stock_searches WHERE owner=? AND searched>? ORDER BY pinned DESC,searched DESC,id DESC LIMIT 120",&[u["id"].clone(),json!(data::search_cutoff())])?)),
        "/api/push/config"=>{
            guard(&["keeper"])?;
            reply(json!({"publicKey":s.push.as_ref().map(|config|&config.public_key)}))
        },
        "/api/requests"|"/api/requests.xlsx"|"/api/requests/list"|"/api/requests/list.xlsx"=>{
            let managed=matches!(path,"/api/requests/list"|"/api/requests/list.xlsx");
            let all=!managed && q(qv,"all")=="1";
            let (mut filter,mut args)=if managed {
                guard(&["keeper","admin"])?;
                scope_sql(&scope,"")
            }else if all {
                if n(&u,"view_all_requests")!=1{return Err(Error::new(403,"Chưa cấp quyền xem lịch sử tất cả người dùng."))}
                ("1=1".to_owned(),vec![])
            }else{
                ("owner=?".to_owned(),vec![u["id"].clone()])
            };
            let status=q(qv,"status");
            if !status.is_empty() && status!="deleted"{filter.push_str(" AND deleted_by IS NULL");}
            filter.push_str(match status{
                "deleted"=>" AND deleted_by IS NOT NULL",
                ""=>"",
                "pending"=>" AND confirmed_by IS NULL AND cancelled_by IS NULL",
                "confirmed"=>" AND request_type='receive' AND confirmed_by IS NOT NULL AND cancelled_by IS NULL",
                "loaned"=>" AND request_type='loan' AND confirmed_by IS NOT NULL AND returned_by IS NULL AND cancelled_by IS NULL",
                "overdue"=>" AND request_type='loan' AND confirmed_by IS NOT NULL AND returned_by IS NULL AND cancelled_by IS NULL AND due_date<date('now','+7 hours')",
                "returned"=>" AND returned_by IS NOT NULL AND cancelled_by IS NULL",
                "cancelled"=>" AND cancelled_by IS NOT NULL",
                _=>return Err(Error::bad("Trạng thái yêu cầu không hợp lệ.")),
            });
            match q(qv,"type"){
                ""=>{},
                kind @ ("receive"|"loan")=>{filter.push_str(" AND request_type=?");args.push(json!(kind));},
                _=>return Err(Error::bad("Loại yêu cầu không hợp lệ.")),
            }
            match q(qv,"transfer"){
                ""=>{},
                "done"=>filter.push_str(" AND transferred=1"),
                "pending"=>filter.push_str(" AND transferred=0"),
                _=>return Err(Error::bad("Trạng thái transfer không hợp lệ.")),
            }
            for (key,condition) in [
                ("from","date(created,'+7 hours')>=?"),
                ("to","date(created,'+7 hours')<=?"),
                ("id","(CAST(id AS TEXT)=? OR owner=? COLLATE NOCASE OR 'G'||cart_id=? COLLATE NOCASE)"),
                ("sap","instr(lower(material),lower(?))>0"),
                ("search","instr(search_text,?)>0")
            ] {
                let value=q(qv,key).trim();
                if !value.is_empty(){
                    filter.push_str(" AND ");filter.push_str(condition);
                    if key=="id" {
                        let code=value.strip_prefix("LX02-").unwrap_or(value);
                        args.extend([json!(code),json!(value),json!(code)]);
                    }else{args.push(if key=="search"{json!(value.to_lowercase())}else{json!(value)});}
                }
            }
            let export=path.ends_with(".xlsx");
            if !export && (qv.contains_key("page") || all){
                return request_page(db,&filter,&args,q(qv,"page"),managed)
            }
            let columns=if managed && !export{REQUEST_COLUMNS}else{"*"};
            let limit=if export{20_000}else{1_000};
            let list=rows(db,&format!("SELECT {columns} FROM material_requests WHERE {filter} ORDER BY id DESC LIMIT {}",limit+1),&args)?;
            if list.len()>limit{return Err(Error::new(413,format!("Vượt {limit} phiếu. Hãy lọc theo ngày hoặc xem từng trang.")))}
            if export{
                let name=if managed{"yeu-cau-vat-tu"}else if all{"lich-su-yeu-cau-tat-ca"}else{"lich-su-yeu-cau-cua-toi"};
                let mut values=list.iter().map(|r|vec![
                    json!(shift_label(&text(r,"created"))),r["id"].clone(),r["created"].clone(),r["owner_label"].clone(),r["material"].clone(),
                    r["bin"].clone(),r["qty"].clone(),r["uom"].clone(),json!(request_status(r)),
                    json!(if r["request_type"]=="loan"{"Mượn"}else{"Nhận"}),r["note"].clone(),
                    r["returned_by"].clone(),r["returned_at"].clone(),
                    json!(if n(r,"transferred")==1{"Đã transfer"}else{"Chưa transfer"}),
                    r["transfer_changed_by"].clone(),r["transfer_changed_at"].clone(),r["transfer_verified_by"].clone(),r["transfer_verified_at"].clone(),
                    r["delete_reason"].clone(),r["deleted_by"].clone(),r["deleted_at"].clone(),r["due_date"].clone(),r["asked_qty"].clone(),
                ]).collect::<Vec<_>>();
                let mut headers=vec!["Ca","ID","Ngày tạo (UTC)","Người yêu cầu","Mã SAP","Bin","Số lượng","ĐVT","Trạng thái","Loại yêu cầu","Ghi chú","Người nhận trả","Hoàn trả (UTC)","Transfer","Người cập nhật transfer","Cập nhật transfer (UTC)","Xác nhận transfer bởi","Ngày xác nhận transfer (UTC)","Lý do xóa","Người xóa","Ngày xóa (UTC)","Hạn trả","Số lượng xin ban đầu"];
                if managed {
                    headers.insert(5,"Tên vật tư");
                    for (line,r) in values.iter_mut().zip(&list){line.insert(5,r["descr"].clone());}
                }
                return xlsx(name,&headers,&values,"Yêu cầu")
            }
            reply(json!(list))
        },
        "/api/requests/inbox"=>{
            guard(&["keeper"])?;
            let (filter,args)=scope_sql(&scope,"");
            if q(qv,"summary")=="1" {
                let pending=format!("confirmed_by IS NULL AND cancelled_by IS NULL AND deleted_by IS NULL AND {filter}");
                let mut summary=one(db,&format!("SELECT COUNT(*) total,COALESCE(MAX(id),0) latest,owner_label FROM material_requests WHERE {pending}"),&args)?;
                let since=q(qv,"since").parse::<i64>().unwrap_or(0).max(0);
                summary["unread"]=json!(count(db,&format!("SELECT COUNT(*) n FROM material_requests WHERE {pending} AND id>{since}"),&args)?);
                summary["requests"]=json!(rows(db,&format!("SELECT id,created,owner_label,material,qty,uom,bin FROM material_requests WHERE {pending} ORDER BY id DESC LIMIT 10"),&args)?);
                return reply(summary)
            }
            let list=rows(db,&format!("SELECT * FROM material_requests WHERE confirmed_by IS NULL AND cancelled_by IS NULL AND deleted_by IS NULL AND {filter} ORDER BY id DESC LIMIT 1001"),&args)?;
            if list.len()>1000{return Err(Error::new(413,"Hơn 1.000 phiếu. Hãy xem bản tóm tắt hoặc danh sách phân trang."))}
            reply(json!(list))
        },
        "/api/storage"=>{
            guard(&["admin"])?;require_global(&u)?;
            reply(json!({"database":s.db.to_string_lossy()}))
        },
        "/api/stock/photo-folder"=>{
            guard(&["admin","keeper"])?;
            reply(photos::folder_status(&s.db,role=="admin"&&scope.is_empty())?)
        },
        "/api/stock/photos"=>photos::serve(db,&s.db,qv,&scope),
        "/api/stock"=>reply(query::stock(db,qv,&scope,prices)?),
        "/api/stock.csv"|"/api/stock.xlsx"=>{
            let mut headers=query::EXPORT_H.to_vec();
            if prices{headers.extend(["Giá/ĐVT","Tổng giá trị"]);}
            let values=query::stock_export(db,qv,&scope,prices)?;
            if path.ends_with(".csv"){
                download("lx02.csv","text/csv; charset=utf-8",query::csv(&headers,&values).into_bytes())
            }else{xlsx("lx02",&headers,&values,"Ton kho LX02")}
        },
        "/api/auto-import"=>{guard(&["admin","keeper"])?;require_global(&u)?;if q(qv,"summary")=="1"{reply(auto_import::summary(db,&s.db)?)}else{reply(auto_import::status(db,&s.db,role=="admin")?)}},
        "/api/prices/template.xlsx"=>{
            guard(&["admin","keeper"])?;require_global(&u)?;
            xlsx("mau-gia-vat-tu",excel::PRICE_H,&[],"Gia vat tu")
        },
        "/api/imports"=>{guard(&["admin","keeper"])?;let mut w=String::new();let mut a=vec![];if !scope.is_empty(){w="WHERE uid=?".into();a.push(u["id"].clone());}
            reply(json!(rows(db,&format!("SELECT id,file,rows,uid,at,scope,replaced,sheet,mode,added,updated,unchanged,zeroed,missing FROM imports {w} ORDER BY id DESC LIMIT 100"),&a)?))},
        "/api/usage/sources"=>{
            guard(&["admin","keeper"])?;require_global(&u)?;
            let mut res=json!({});
            for k in ["history","machines","total","prices"]{
                let t=excel::table(k)?;
                let fields=if k=="prices"&&!prices{"file,rows,at"}else{"file,rows,added,updated,unchanged,at,uid"};
                res[k]=json!({
                    "total":count(db,&format!("SELECT COUNT(*) n FROM {t}"),&[])?,
                    "last":one(db,&format!("SELECT {fields} FROM usage_imports WHERE kind=? ORDER BY id DESC LIMIT 1"),&[json!(k)])?
                });
            }
            reply(res)
        },
        "/api/usage/latest-dates"=>reply(query::movement_dates(db,qv,&scope)?),
        "/api/usage/material"=>reply(query::usage(db,qv,&scope)?),
        "/api/usage/history.xlsx"=>xlsx("lich-su-su-dung",query::HISTORY_EXPORT_H,&query::history_export(db,qv,&scope)?,"Lich su SAP"),
        "/api/database"=>{guard(&["admin","keeper"])?;reply(data::archive_list(db,&u,qv,s.db.file_name().and_then(|n|n.to_str()).unwrap_or("data.db"))?)},
        "/api/users/password-requests"=>{
            guard(&["admin"])?;require_global(&u)?;
            reply(json!(rows(db,"SELECT p.id,p.uid,p.created,u.name,u.active FROM password_requests p JOIN users u ON p.uid=u.id WHERE p.state='pending' ORDER BY p.id DESC",&[])?))
        },
        "/api/users"=>{guard(&["admin"])?;require_global(&u)?;reply(accounts::all(db)?)},
        "/api/users/template.xlsx"=>{guard(&["admin"])?;require_global(&u)?;xlsx("mau-nhan-vien",excel::USER_H,&[vec![json!("kho.a"),json!("Trần Văn A"),json!("Nhân viên kho"),json!("0101,0102"),json!("Thủ kho"),json!("")],vec![json!("bt.01"),json!("Nguyễn Văn B"),json!("Kỹ thuật viên"),json!("TOÀN KHO"),json!("Người dùng"),json!("")]],"Nhan vien")},
        "/api/request-events"=>{guard(&["admin"])?;require_global(&u)?;reply(admin_log::list(db,qv,true)?)},
        "/api/audit"=>{guard(&["admin"])?;require_global(&u)?;reply(admin_log::list(db,qv,false)?)},
        p if p.starts_with("/api/database/batch/")=>{guard(&["admin","keeper"])?;let id=p.trim_start_matches("/api/database/batch/").strip_suffix(".xlsx").and_then(|i|i.parse::<i64>().ok()).filter(|i|*i>0).ok_or_else(||Error::new(404,"Phiên lưu không hợp lệ."))?;
            let (k,rs)=data::archive_export(db,&u,id)?;xlsx(&format!("LX02-phien-{id}-{k}"),excel::headers(&k)?,&rs,"Du lieu phien")},
        _=>Err(Error::new(404,"Không tìm thấy chức năng"))
    }
}
// single: a request sent on its own. A cart checks all its balances beforehand.
fn apply_line(tx:&Connection,user:&Value,s:&AppState,body:&Value,events:&mut Vec<(String,String)>,single:bool)->Result<Value>{
    let owner=text(user,"id");
    let scope=text(user,"scope");
    let id=body["id"].as_i64().unwrap_or(0);
    let quantity=|| body["qty"].as_f64().filter(|n|n.is_finite() && *n>0.0)
        .ok_or_else(||Error::bad("Số lượng phải lớn hơn 0."));
    let action=body["action"].as_str();
    let snapshot=|key:i64|one(tx,"SELECT * FROM material_requests WHERE id=?",&[json!(key)]);
    let before=if action==Some("create"){Value::Null}else{snapshot(id)?};
    // The write transaction already holds the SQLite writer lock.
    let check_revision=||->Result<()>{
        if body["revision"].as_i64()!=before["revision"].as_i64() || before.is_null(){
            return Err(Error::new(409,"Yêu cầu đã thay đổi. Vui lòng tải lại trước khi xử lý."))
        }
        Ok(())
    };
    let keeper=user["role"]=="keeper";
    let confirmed=!before["confirmed_by"].is_null();
    let verified=!before["transfer_verified_by"].is_null();
    if !before["deleted_by"].is_null(){
        return Err(Error::new(409,"Yêu cầu không còn khả dụng. Hãy tải lại."))
    }
    // A 3.7.3 transfer could be verified while still awaiting approval.
    let finish_pending = !confirmed && action==Some("confirm");
    let self_approval = keeper && matches!(action,Some("confirm"|"confirm_part")) && !before.is_null() && text(&before,"owner")==owner;
    if keeper && verified && !finish_pending && action!=Some("delete") && in_scope(&text(&before,"bin"),&scope){
        return Err(Error::new(409,"Kho đã xác nhận transfer. Chỉ có thể xóa kèm lý do."))
    }
    let mut reason="";
    let mut receipt=None;
    let changed=match action {
        Some("create")=>{
            let material=text(body,"material");
            let bin=text(body,"bin");
            let unit=text(body,"uom");
            if !in_scope(&bin,&scope){return Err(Error::new(403,"Bin ngoài phạm vi."))}
            let (kind,note)=request_fields(body)?;
            let (qty,kind,note)=(quantity()?,kind.unwrap_or("receive"),note.unwrap_or(""));
            let due=planning::due_date(body)?.flatten().filter(|_|kind=="loan");
            // Older clients omit client_id. The immediate transaction serializes
            // concurrent retries before any audit, notification or stock lookup.
            if let Some(value)=body.get("client_id"){
                use sha2::{Digest,Sha256};
                let client_id=value.as_str().filter(|s|s.len()==32 && s.bytes().all(|b|b.is_ascii_hexdigit()))
                    .ok_or_else(||Error::bad("Mã gửi phiếu không hợp lệ."))?;
                let mut payload=vec![json!(material),json!(bin),json!(unit),json!(qty),json!(kind),json!(note)];
                if let Some(day)=&due{payload.push(json!(day));}
                let payload=Value::Array(payload).to_string();
                let hash=hex::encode(Sha256::digest(payload.as_bytes()));
                let prior=one(tx,"SELECT request_id,payload_hash FROM request_receipts WHERE owner=? AND client_id=?",
                    &[json!(owner),json!(client_id)])?;
                if !prior.is_null(){
                    if text(&prior,"payload_hash")!=hash{
                        return Err(Error::new(409,"Phiếu đã được ghi với nội dung khác. Hãy kiểm tra lịch sử yêu cầu."))
                    }
                    let key=n(&prior,"request_id");
                    let prior_row=snapshot(key)?;
                    if prior_row.is_null() || !prior_row["deleted_by"].is_null(){
                        return Err(Error::new(409,"Phiếu đã được tạo rồi xóa. Hãy kiểm tra lịch sử trước khi lập phiếu mới."))
                    }
                    return Ok(json!({"ok":true,"id":key,"replayed":true}))
                }
                receipt=Some((client_id,hash));
            }
            if single{
                if let Some(available)=planning::available(tx,&material,&bin,&unit)?{
                    // The acknowledgement counts only for the balance shown to the operator.
                    let accepted=body["accept_over"]==true && body["balance"].as_f64()==Some(available);
                    if qty>available && !accepted{
                        return Err(Error(StatusCode::CONFLICT,json!({
                            "error":format!("Số lượng vượt tồn khả dụng tại Bin này ({available})."),"available":available
                        })))
                    }
                }
            }
            tx.execute("INSERT INTO material_requests(owner,owner_label,material,bin,uom,qty,created,request_type,note,due_date,descr)
                SELECT ?,?,material,bin,COALESCE(uom,''),?,?,?,?,?,COALESCE(descr,'') FROM stock
                WHERE material=? AND bin=? AND COALESCE(uom,'')=?
                ORDER BY COALESCE(trim(descr),'')<>'' DESC,rowid LIMIT 1",
                rusqlite::params![owner,requester_label(&text(user,"name"),&owner),qty,now(),kind,note,due,material,bin,unit])?
        },
        Some(action @ ("edit"|"delete"))=>{
            let request=before.clone();
            let owns_request=text(&request,"owner")==owner;
            let manages_bin=text(user,"role")=="keeper" && in_scope(&text(&request,"bin"),&scope);
            if request.is_null() || !(manages_bin||(!keeper && owns_request && !confirmed)){
                return Err(Error::new(409,"Yêu cầu hoặc vật tư đã thay đổi. Hãy tải lại."))
            }
            check_revision()?;
            if !verified && !confirmed && n(&before,"transferred")==1{return Err(Error::new(409,"Hãy hoàn tác transfer trước khi sửa hoặc xóa."))}
            if !verified && n(&before,"transferred")==1 && action=="delete"{return Err(Error::new(409,"Hãy hoàn tác transfer trước khi xóa."))}
            if action=="edit" {
                let (kind,note)=request_fields(body)?;
                if !before["returned_by"].is_null() && kind==Some("receive"){
                    return Err(Error::bad("Yêu cầu đã hoàn trả phải giữ loại Mượn."))
                }
                let loan=kind.map_or(before["request_type"]=="loan",|k|k=="loan");
                let old=before["due_date"].as_str().map(str::to_owned);
                // An overdue loan keeps its date when another field is edited.
                let due=if !loan{None}
                    else if body["due_date"].is_string() && body["due_date"].as_str()==old.as_deref(){old}
                    else{planning::due_date(body)?.unwrap_or(old)};
                tx.execute("UPDATE material_requests SET qty=?,transfer_verified_by=NULL,transfer_verified_at=NULL,request_type=COALESCE(?,request_type),note=COALESCE(?,note),due_date=? WHERE id=? AND cancelled_by IS NULL",
                    rusqlite::params![quantity()?,kind,note,due,id])?
            }else if manages_bin{
                reason=body["reason"].as_str().map(str::trim)
                    .filter(|v|!v.is_empty() && v.chars().count()<=500 && !v.contains('\0'))
                    .ok_or_else(||Error::bad("Nhập lý do xóa từ 1 đến 500 ký tự."))?;
                tx.execute("UPDATE material_requests SET deleted_by=?,deleted_at=?,delete_reason=? WHERE id=? AND cancelled_by IS NULL AND deleted_by IS NULL",
                    rusqlite::params![owner,now(),reason,id])?
            }else{
                tx.execute("DELETE FROM material_requests WHERE id=? AND cancelled_by IS NULL",[id])?
            }
        },
        Some(action @ ("transfer_on"|"transfer_off"|"receive_loan"))=>{
            if keeper && action!="receive_loan" {
                if before.is_null() || !in_scope(&text(&before,"bin"),&scope){
                    return Err(Error::new(404,"Không tìm thấy yêu cầu."))
                }
            }else if text(&before,"owner")!=owner{
                return Err(Error::new(403,"Chỉ chủ phiếu được thực hiện thao tác này."))
            }
            check_revision()?;
            if action=="receive_loan"{
                tx.execute("UPDATE material_requests SET request_type='receive',due_date=NULL,transfer_verified_by=NULL,transfer_verified_at=NULL
                    WHERE id=? AND request_type='loan' AND confirmed_by IS NOT NULL AND returned_by IS NULL AND cancelled_by IS NULL",[id])?
            }else{
                let enabled=action=="transfer_on";
                tx.execute("UPDATE material_requests SET transferred=?1, transfer_changed_by=?2,transfer_changed_at=?3,transfer_verified_by=NULL,transfer_verified_at=NULL
                    WHERE id=?4 AND transferred<>?1 AND (?1=0 OR cancelled_by IS NULL)",
                    rusqlite::params![enabled,owner,now(),id])?
            }
        },
        Some(action @ ("confirm"|"confirm_part"|"cancel"|"return"|"verify_transfer"))=>{
            if text(user,"role")!="keeper"{return Err(Error::new(403,"Chỉ thủ kho được xử lý yêu cầu."))}
            let row=one(tx,"SELECT bin FROM material_requests WHERE id=?",&[json!(id)])?;
            if row.is_null() || !in_scope(&text(&row,"bin"),&scope){return Err(Error::new(404,"Không tìm thấy yêu cầu."))}
            check_revision()?;
            if action=="verify_transfer" && !confirmed{return Err(Error::new(409,"Hãy xác nhận yêu cầu trước khi xác nhận transfer."))}
            if action=="cancel" && n(&before,"transferred")==1{return Err(Error::new(409,"Hãy hoàn tác transfer trước khi hủy."))}
            if self_approval{
                reason=body["reason"].as_str().map(str::trim)
                    .filter(|v|!v.is_empty() && v.chars().count()<=500 && !v.contains('\0'))
                    .ok_or_else(||Error(StatusCode::BAD_REQUEST,json!({
                        "error":"Bạn đang duyệt phiếu của chính mình. Nhập lý do từ 1 đến 500 ký tự.","self_approval":true
                    })))?;
            }
            if action=="confirm_part"{
                if confirmed || !before["cancelled_by"].is_null(){return Err(Error::new(409,"Yêu cầu đã được xử lý. Hãy tải lại."))}
                if n(&before,"transferred")==1{return Err(Error::new(409,"Hãy hoàn tác transfer trước khi cấp một phần."))}
                if quantity()?>=before["qty"].as_f64().unwrap_or(0.){return Err(Error::bad("Số lượng cấp phải nhỏ hơn số lượng yêu cầu."))}
                // Keep the first requested amount visible on the approved line.
                tx.execute("UPDATE material_requests SET asked_qty=COALESCE(asked_qty,qty),qty=? WHERE id=?",rusqlite::params![quantity()?,id])?;
            }
            let sql=match action{
                "confirm"|"confirm_part"=>"UPDATE material_requests SET confirmed_by=?,confirmed_at=? WHERE id=? AND cancelled_by IS NULL",
                "cancel"=>"UPDATE material_requests SET cancelled_by=?,cancelled_at=? WHERE id=? AND cancelled_by IS NULL",
                "return"=>"UPDATE material_requests SET returned_by=?,returned_at=? WHERE id=? AND request_type='loan' AND confirmed_by IS NOT NULL AND cancelled_by IS NULL AND returned_by IS NULL",
                "verify_transfer"=>"UPDATE material_requests SET transfer_verified_by=?,transfer_verified_at=? WHERE id=? AND cancelled_by IS NULL AND transferred=1 AND transfer_verified_by IS NULL AND owner<>?1",
                _=>unreachable!(),
            };
            tx.execute(sql,rusqlite::params![owner,now(),id])?
        },
        _=>return Err(Error::bad("Thao tác không hợp lệ.")),
    };
    if changed!=1{return Err(Error::new(409,"Yêu cầu hoặc vật tư đã thay đổi. Hãy tải lại."))}
    let key=if before.is_null(){tx.last_insert_rowid()}else{id};
    if let Some((client_id,hash))=receipt{
        tx.execute("INSERT INTO request_receipts(owner,client_id,payload_hash,request_id) VALUES(?,?,?,?)",
            rusqlite::params![owner,client_id,hash,key])?;
    }
    if !before.is_null() && (keeper || action!=Some("delete")){
        tx.execute("UPDATE material_requests SET revision=revision+1 WHERE id=?",[key])?;
    }
    let after=snapshot(key)?;
    if !after.is_null(){index_request(tx,&after)?;}
    let row=if after.is_null(){&before}else{&after};
    let bin=text(row,"bin");
    if before.is_null()&&s.push.is_some(){push::enqueue(tx,key,&bin)?;}
    let label=match action{
        Some("confirm_part")=>"Cấp một phần",
        Some("create")=>"Tạo",Some("edit")=>"Sửa",Some("delete")=>"Xóa",Some("cancel")=>"Hủy",
        Some("confirm") if self_approval=>"Tự xác nhận",Some("confirm") if confirmed=>"Xác nhận lại",Some("confirm")=>"Xác nhận",Some("return")=>"Hoàn trả",Some("transfer_on")=>"Đã transfer",Some("verify_transfer")=>"Xác nhận transfer",Some("receive_loan")=>"Nhận luôn",_=>"Chưa transfer"
    };
    let detail=|r:&Value|if r.is_null(){None}else{Some(json!({"qty":r["qty"],"type":r["request_type"],"note":r["note"],"due":r["due_date"],"transfer":r["transferred"],"verified_by":r["transfer_verified_by"],"status":request_status(r),"revision":r["revision"],"owner":r["owner_label"],"material":r["material"],"bin":r["bin"],"unit":r["uom"]}).to_string())};
    tx.execute("INSERT INTO request_events(request_id,actor,operation,at,previous,current,reason) VALUES(?,?,?,?,?,?,?)",
        rusqlite::params![key,owner,label,now(),detail(&before),detail(&after),reason])?;
    audit(tx,&owner,&format!("{label} yêu cầu"),&format!("#{key} · {} · {bin} · {} → {} {}",text(row,"material"),text(&before,"qty"),text(&after,"qty"),text(row,"uom")))?;
    if !after.is_null() && !before.is_null() && text(&after,"owner")!=owner{
        extras::tell_owner(tx,&before,&after,action.unwrap_or(""),reason)?;
    }
    let mut rest=Value::Null;
    if action==Some("confirm_part"){
        // The missing amount waits as its own line on the same slip.
        let missing=planning::free(before["qty"].as_f64().unwrap_or(0.),after["qty"].as_f64().unwrap_or(0.));
        tx.execute("INSERT INTO material_requests(owner,owner_label,material,bin,uom,qty,created,request_type,note,due_date,descr,cart_id,split_from)
            SELECT owner,owner_label,material,bin,uom,?,?,request_type,note,due_date,descr,cart_id,id FROM material_requests WHERE id=?",
            rusqlite::params![missing,now(),id])?;
        let line=snapshot(tx.last_insert_rowid())?;
        index_request(tx,&line)?;
        tx.execute("INSERT INTO request_events(request_id,actor,operation,at,previous,current,reason) VALUES(?,?,'Tạo phần thiếu',?,NULL,?,'')",
            rusqlite::params![n(&line,"id"),owner,now(),detail(&line)])?;
        rest=line["id"].clone();
    }
    events.push((bin,text(row,"owner")));
    Ok(if rest.is_null(){json!({"ok":true,"id":key})}else{json!({"ok":true,"id":key,"rest":rest})})
}
fn dispatch(s:&AppState,method:&Method,path:&str,qv:&Q,token:&str,ip:&str,i:Input)->Result<Response>{
    let mut db=data::connect(&s.db)?;
    // Long pasted lists can exceed the URL limit. POST uses the same
    // read-only routing, scope checks, sorting and export filters as GET.
    let posted;
    let qv=if method==Method::POST && stock_route(path){
        posted=serde_json::from_value::<Q>(i.json.clone())
            .map_err(|_|Error::bad("Bộ lọc tồn kho không hợp lệ."))?;
        &posted
    }else{qv};
    if method==Method::GET || (method==Method::POST && stock_route(path)){
        let tx=db.transaction_with_behavior(TransactionBehavior::Deferred)?;
        let r=read_api(&tx,s,token,path,qv)?;tx.commit()?;return Ok(r)
    }
    if method==Method::POST && path=="/api/search-history" {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user=accounts::session(&tx,token,&[],false)?;
        let owner=text(&user,"id");
        data::purge_searches(&tx)?;
        if let Some(action)=i.json.get("action"){
            let id=n(&i.json,"id");
            let changed=match action.as_str(){
                Some("clear")=>tx.execute("DELETE FROM stock_searches WHERE owner=? AND pinned=0",[&owner])?,
                Some("delete")=>tx.execute("DELETE FROM stock_searches WHERE owner=? AND id=?",rusqlite::params![owner,id])?,
                Some("pin"|"unpin")=>{
                    let pin=action=="pin";
                    if pin && count(&tx,"SELECT COUNT(*) n FROM stock_searches WHERE owner=? AND pinned=1",&[json!(owner)])?>=20{
                        return Err(Error::bad("Có thể ghim tối đa 20 lượt tìm kiếm."))
                    }
                    tx.execute("UPDATE stock_searches SET pinned=? WHERE owner=? AND id=?",rusqlite::params![pin,owner,id])?
                },
                _=>return Err(Error::bad("Thao tác lịch sử không hợp lệ.")),
            };
            if changed==0 && action!="clear"{return Err(Error::new(404,"Không tìm thấy lượt tìm kiếm."))}
            tx.commit()?;
            return reply(json!({"ok":true}))
        }
        let mut filters=json!({});
        for key in ["sap","name","part_no","equipment","plant","sloc","stype","qty","reorder"] {
            if let Some(value)=i.json[key].as_str().map(str::trim).filter(|v|!v.is_empty()) {
                filters[key]=json!(value);
            }
        }
        if filters==json!({}){return Err(Error::bad("Chưa nhập điều kiện tra cứu."))}
        filters["exact"]=json!(i.json["exact"]==true);
        let encoded=filters.to_string();
        if encoded.len()>256*1024{return Err(Error::bad("Điều kiện tra cứu quá dài."))}
        tx.execute("INSERT INTO stock_searches(owner,filters,searched) VALUES(?,?,?) ON CONFLICT(owner,filters) DO UPDATE SET searched=excluded.searched,uses=uses+1",rusqlite::params![owner,encoded,now()])?;
        tx.execute("DELETE FROM stock_searches WHERE owner=?1 AND pinned=0 AND id NOT IN (SELECT id FROM stock_searches WHERE owner=?1 AND pinned=0 ORDER BY searched DESC,id DESC LIMIT 100)",[owner])?;
        tx.commit()?;
        return reply(json!({"ok":true}))
    }
    if method==Method::POST && path=="/api/push/device"{
        let user=accounts::session(&db,token,&["keeper"],false)?;
        return reply(push::configure_device(&mut db,&text(&user,"id"),&i.json,s.push.is_some())?)
    }
    if method==Method::POST && matches!(path,"/api/requests"|"/api/requests/cart"|"/api/requests/confirm-cart") {
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user=accounts::session(&tx,token,&[],false)?;
        let mut events=Vec::new();
        let mut apply=|body:&Value|apply_line(&tx,&user,s,body,&mut events,path=="/api/requests");
        let result=match path {
            "/api/requests/cart"=>orders::create(&tx,&user,&i.json,&mut apply)?,
            "/api/requests/confirm-cart"=>orders::confirm(&tx,&user,&i.json,&mut apply)?,
            _=>apply(&i.json)?,
        };
        tx.commit()?;
        for event in events {let _=s.changes.send(event);}
        return reply(result)
    }
    if method==Method::POST && path=="/api/auto-import"{
        // Authorize before reading any file. decide() checks again when it writes.
        let user=accounts::session(&db,token,&["admin","keeper"],false)?;require_global(&user)?;
        return reply(auto_import::decide(&mut db,&s.db,token,&i.json)?)
    }
    if method==Method::POST && matches!(path,"/api/presence"|"/api/online/end"){
        return reply(orders::presence(&mut db,token,path,&i.json)?)
    }
    if method==Method::POST && matches!(path,"/api/notices"|"/api/marks"|"/api/templates"){
        return reply(extras::write(&mut db,token,path,&i.json)?)
    }
    if method==Method::POST&&path=="/api/password-request"{
        return reply(accounts::request_reset(&db,&s.reset_limiter,ip,&i.json)?)
    }
    if method == Method::POST && path == "/api/login" {
        let (session, max_age) = accounts::login(&mut db, &s.limiter, ip, token, &i.json)?;
        return with_cookie(Json(json!({"ok":1})).into_response(), &session, s.secure, max_age)
    }
    if method==Method::POST&&path=="/api/logout"{
        if let (Some(endpoint),Ok(user))=(i.json["pushEndpoint"].as_str(),accounts::session(&db,token,&[],true)){
            push::remove_device(&db,&text(&user,"id"),endpoint)?;
        }
        accounts::logout(&db,token)?;
        return with_cookie(Json(json!({"ok":1})).into_response(),"",s.secure,Some(0))
    }
    if method==Method::POST&&path=="/api/password"{
        let u=accounts::session(&db,token,&[],true)?;
        let replacement=accounts::password(&mut db,&u,token,&i.json)?;
        return with_cookie(Json(json!({"ok":1})).into_response(),&replacement,s.secure,None)
    }
    if method==Method::POST&&(path=="/api/import"||path=="/api/import/preview"){
        let u=accounts::session(&db,token,&["admin","keeper"],false)?;let f=file(&i)?;
        return reply(data::import(&mut db,&u,token,"stock",&f.files,&f.fields,path.ends_with("/preview"))?)
    }
    if method==Method::POST&&path.starts_with("/api/usage/import/"){
        let u=accounts::session(&db,token,&["admin","keeper"],false)?;require_global(&u)?;
        let raw=path.trim_start_matches("/api/usage/import/");let k=raw.strip_suffix("/preview").unwrap_or(raw);excel::usage_kind(k)?;
        let f=file(&i)?;return reply(data::import(&mut db,&u,token,k,&f.files,&f.fields,path.ends_with("/preview"))?)
    }
    if path.starts_with("/api/users"){
        let u=accounts::session(&db,token,&["admin"],false)?;require_global(&u)?;
        match(method.as_str(),path){
            ("POST","/api/users/password-requests/reject")=>return reply(accounts::reject_reset(&mut db,&u,token,&i.json)?),
            ("POST","/api/users")=>return reply(accounts::create(&mut db,&u,token,&i.json)?),
            ("POST","/api/users/upload")=>return reply(accounts::upload(&mut db,&u,token,&file(&i)?.files[0].1)?),
            ("DELETE",p) if p.starts_with("/api/users/")=>{
                let id=percent_decode_str(&p["/api/users/".len()..]).decode_utf8().map_err(|_|Error::bad("ID không hợp lệ"))?;
                if !accounts::valid_id(&id){return Err(Error::new(404,"Không có tài khoản này"))}
                return reply(accounts::remove(&mut db,&u,token,&id)?)
            },
            ("PUT",p) if p.starts_with("/api/users/")=>{let id=percent_decode_str(p.trim_start_matches("/api/users/")).decode_utf8().map_err(|_|Error::bad("ID không hợp lệ"))?;if !accounts::valid_id(&id){return Err(Error::new(404,"Không có tài khoản này"))}return reply(accounts::update(&mut db,&u,token,&id,&i.json)?)},
            ("POST",p) if p.starts_with("/api/users/")&&p.ends_with("/reset")=>{let id=percent_decode_str(p.trim_start_matches("/api/users/").trim_end_matches("/reset")).decode_utf8().map_err(|_|Error::bad("ID không hợp lệ"))?;if !accounts::valid_id(&id){return Err(Error::new(404,"Không có tài khoản này"))}return reply(accounts::reset(&mut db,&u,token,&id,&i.json)?)},
            _=>{}
        }
    }
    Err(Error::new(404,"Không tìm thấy chức năng"))
}
fn request_stream(s:&AppState,user:Value,rx:tokio::sync::broadcast::Receiver<(String,String)>)->Response{
    use axum::response::{Sse,sse::{Event,KeepAlive}};
    use tokio::sync::broadcast::error::RecvError;
    let until=tokio::time::Instant::now()+Duration::from_secs(300);
    let stream=futures_util::stream::unfold((rx,user,true,s.shutdown.clone()),move |(mut rx,user,initial,mut shutdown)|async move{
        if *shutdown.borrow(){return None}
        if !initial {
            loop {
                let change=tokio::select!{
                    _=shutdown.changed()=>return None,
                    event=tokio::time::timeout_at(until,rx.recv())=>event.ok()?,
                };
                match change{
                    Ok((bin,owner)) if (n(&user,"view_all_requests")==1 || user["id"]==owner) ||
                        (user["role"]!="viewer" && in_scope(&bin,&text(&user,"scope")))=>break,
                    Ok(_)=>continue,
                    Err(RecvError::Lagged(_))=>break,
                    Err(RecvError::Closed)=>return None,
                }
            }
        }
        Some((Ok::<_,std::convert::Infallible>(Event::default().data("refresh")),(rx,user,false,shutdown)))
    });
    let mut response=Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    response.headers_mut().insert("x-accel-buffering",HeaderValue::from_static("no"));
    secure_headers(response,s)
}
async fn api(State(s):State<AppState>,ConnectInfo(addr):ConnectInfo<SocketAddr>,req:Request)->Response{
    let method=req.method().clone();let path=req.uri().path().to_owned();let qv:Q=url::form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes()).into_owned().collect();
    if let Err(e)=origin_check(&s,&method,req.headers()){return secure_headers(e.into_response(),&s)}
    let token=cookie(req.headers());let ip=if s.trust_proxy{headerstr(req.headers(),"x-forwarded-for").rsplit(',').next().unwrap_or("").trim().parse::<std::net::IpAddr>().map(|a|a.to_string()).unwrap_or_else(|_|addr.ip().to_string())}else{addr.ip().to_string()};
    if method==Method::GET && path=="/api/requests/events" {
    let permit=match tokio::time::timeout(Duration::from_secs(4),s.slots.clone().acquire_owned()).await{Ok(Ok(p))=>p,_=>return secure_headers(Error::new(503,"Máy chủ đang bận. Vui lòng thử lại.").into_response(),&s)};

        let rx=s.changes.subscribe();
        let path=s.db.clone();
        let auth=tokio::task::spawn_blocking(move||{let _slot=permit;accounts::session(&data::connect(&path)?,&token,&[],false)}).await;
        return match auth {
            Ok(Ok(user))=>request_stream(&s,user,rx),
            Ok(Err(e))=>secure_headers(e.into_response(),&s),
            Err(e)=>secure_headers(Error::internal(e).into_response(),&s)
        }
    }
    let gzip=accepts_gzip(req.headers());
    let upload=headerstr(req.headers(),"content-type").to_ascii_lowercase().starts_with("multipart/form-data");
    let busy=||secure_headers(Error::new(503,"Máy chủ đang bận. Vui lòng thử lại.").into_response(),&s);
    let mut bulk=None;
    if upload {
        if method!=Method::POST || token.is_empty(){
            return secure_headers(Error::new(401,"Cần đăng nhập để tải tệp.").into_response(),&s)
        }
        let (db,credential,route)=(s.db.clone(),token.clone(),path.clone());
        let Ok(slot)=s.slots.clone().try_acquire_owned() else{return busy()};
        let auth=tokio::task::spawn_blocking(move||->Result<()>{
            let _slot=slot;
            let (admin,global)=match route.as_str(){
                "/api/users/upload"=>(true,true),
                "/api/import"|"/api/import/preview"=>(false,false),
                _ if route.starts_with("/api/usage/import/")=>{
                    let k=&route["/api/usage/import/".len()..];
                    excel::usage_kind(k.strip_suffix("/preview").unwrap_or(k))?;
                    (false,true)
                },
                _=>return Err(Error::new(404,"Tuyến tải tệp không hợp lệ.")),
            };
            let roles:&[&str]=if admin{&["admin"]}else{&["admin","keeper"]};
            let u=accounts::session(&data::connect(&db)?,&credential,roles,false)?;
            if global{require_global(&u)?}
            Ok(())
        }).await;
        match auth{
            Ok(Ok(()))=>{},
            Ok(Err(e))=>return secure_headers(e.into_response(),&s),
            Err(e)=>return secure_headers(Error::internal(e).into_response(),&s),
        }
        let Ok(slot)=s.uploads.clone().try_acquire_owned() else{return busy()};
        bulk=Some(slot);
    }
    let Ok(input_slot)=s.inputs.clone().try_acquire_owned() else{return busy()};
    let timeout=Duration::from_secs(if upload{120}else{15});
    let i=match tokio::time::timeout(timeout,input(req)).await{
        Ok(Ok(i))=>i,
        Ok(Err(e))=>return secure_headers(e.into_response(),&s),
        Err(_)=>return secure_headers(Error::new(408,"Hết thời gian nhận dữ liệu. Vui lòng thử lại.").into_response(),&s),
    };
    drop(input_slot);
    let permit=match tokio::time::timeout(Duration::from_secs(4),s.slots.clone().acquire_owned()).await{Ok(Ok(p))=>p,_=>return secure_headers(Error::new(503,"Máy chủ đang bận. Vui lòng thử lại.").into_response(),&s)};
    let copy=s.clone();
    let r=tokio::task::spawn_blocking(move||{let _permits=(permit,bulk);dispatch(&copy,&method,&path,&qv,&token,&ip,i).map(|r|if gzip{compress(r)}else{r})}).await;
    let response=match r{Ok(Ok(v))=>v,Ok(Err(e))=>e.into_response(),Err(e)=>Error::internal(e).into_response()};
    secure_headers(response,&s)
}
fn accepts_gzip(h:&HeaderMap)->bool{
    headerstr(h,"accept-encoding").split(',').any(|item|{
        let mut fields=item.trim().split(';');
        fields.next().unwrap_or("").trim().eq_ignore_ascii_case("gzip") &&
        fields.all(|param|param.trim().split_once('=').is_some_and(|(k,v)|k.trim().eq_ignore_ascii_case("q") &&
            v.trim().parse::<f32>().is_ok_and(|q|q>0. && q<=1.)))
    })
}
macro_rules! asset {
    ($handler:ident,$file:literal,$mime:literal)=>{
        async fn $handler(State(s):State<AppState>,headers:HeaderMap)->Response{
            use std::sync::LazyLock;
            const RAW:&[u8]=include_bytes!($file);
            static ETAG:LazyLock<String>=LazyLock::new(||format!("W/\"{}\"",sha(RAW)));
            static GZIP:LazyLock<Vec<u8>>=LazyLock::new(||{
                use std::io::Write;
                let mut gz=flate2::write::GzEncoder::new(Vec::new(),flate2::Compression::fast());
                gz.write_all(RAW).expect("in-memory compression");
                gz.finish().expect("in-memory gzip")
            });
            let cached=headerstr(&headers,"if-none-match").split(',').any(|v|v.trim()==*ETAG || v.trim()=="*");
            let gzip=!$mime.starts_with("image/") && !$mime.starts_with("font/") && accepts_gzip(&headers);
            let mut response=secure_headers(Response::new(if cached{Body::empty()}else if gzip{Body::from(GZIP.as_slice())}else{Body::from(RAW)}),&s);
            if cached{*response.status_mut()=StatusCode::NOT_MODIFIED;}
            let h=response.headers_mut();
            h.insert(header::CONTENT_TYPE,HeaderValue::from_static($mime));
            h.insert(header::ETAG,HeaderValue::from_str(&ETAG).unwrap());
            h.insert(header::CACHE_CONTROL,HeaderValue::from_static("no-cache"));
            h.insert(header::VARY,HeaderValue::from_static("Accept-Encoding"));
            if gzip{h.insert(header::CONTENT_ENCODING,HeaderValue::from_static("gzip"));}
            response
        }
    }
}
asset!(index,"../public/index.html","text/html; charset=utf-8");
asset!(css,"../public/styles.css","text/css; charset=utf-8");
asset!(operations,"../public/operations.js","application/javascript; charset=utf-8");
asset!(extra_tools,"../public/extras.js","application/javascript; charset=utf-8");
asset!(js,"../public/app.js","application/javascript; charset=utf-8");
asset!(login_scene,"../public/login-3d.js","application/javascript; charset=utf-8");
asset!(login_warehouse,"../public/login-warehouse.webp","image/webp");
asset!(font_400,"../public/fonts/be-vietnam-pro-400.woff","font/woff");
asset!(font_600,"../public/fonts/be-vietnam-pro-600.woff","font/woff");
asset!(font_700,"../public/fonts/be-vietnam-pro-700.woff","font/woff");
asset!(favicon,"../public/app.ico","image/vnd.microsoft.icon");
asset!(app_icon_192,"../public/app-192.png","image/png");
asset!(app_icon_512,"../public/app-512.png","image/png");
asset!(manifest,"../public/manifest.webmanifest","application/manifest+json; charset=utf-8");
asset!(push_worker_js,"../public/push-sw.js","application/javascript; charset=utf-8");
async fn health()->Json<Value>{Json(json!({"ok":true,"edition":"rust","version":env!("CARGO_PKG_VERSION")}))}
async fn not_found(State(s):State<AppState>)->Response{secure_headers((StatusCode::NOT_FOUND,"Không tìm thấy trang").into_response(),&s)}
#[tokio::main]
async fn main()->std::result::Result<(),Box<dyn std::error::Error>>{
    let args:Vec<String>=std::env::args().collect();
    if args.get(1).map(String::as_str)==Some("--generate-web-push-key"){
        let path=args.get(2).ok_or("Dùng --generate-web-push-key <file>")?;
        push::generate_key(std::path::Path::new(path))?;
        println!("Đã tạo file khóa Web Push.");
        return Ok(())
    }
    let exe=std::env::current_exe()?;let default=exe.parent().unwrap_or(std::path::Path::new(".")).join("data.db");
    let db=std::env::var_os("DB_FILE").map(PathBuf::from).unwrap_or(default);
    if args.get(1).map(String::as_str)==Some("--admin-maintenance"){
        // Native local input only. No HTTP handler, password arguments or web logs.
        match recovery::run(&db).await {
            Ok(result) => println!("{result}"),
            Err(e) => { println!("{}",e.1); std::process::exit(1); }
        }
        return Ok(())
    }
    if args.get(1).map(String::as_str)==Some("--backup"){
        let dest=args.get(2).ok_or("Dùng --backup <file.db>")?;
        if !db.exists(){return Err("Không tìm thấy database nguồn".into())}
        data::backup(&db,&PathBuf::from(dest)).map_err(|e|format!("{:?}",e))?;println!("Đã sao lưu database vào {dest}");return Ok(())
    }
    if args.get(1).map(String::as_str)==Some("--prepare-restore"){
        let copy=args.get(2).ok_or("Dùng --prepare-restore <file.db>")?;
        data::prepare_restore(&PathBuf::from(copy)).map_err(|e|format!("{:?}",e))?;
        println!("Bản sao hợp lệ.");
        return Ok(())
    }
    if let Some(p)=db.parent(){if !p.as_os_str().is_empty(){std::fs::create_dir_all(p)?;}}
    let lan=args.get(1).map(String::as_str)==Some("--desktop-host");
    let smoke=args.get(1).map(String::as_str)==Some("--desktop-test");
    let desktop=lan || smoke || args.get(1).map(String::as_str)==Some("--desktop");
    // Reserve the local port before creating a database or issuing a password.
    let host=std::env::var("HOST").unwrap_or_else(|_|"127.0.0.1".into());
    if !desktop && !host.parse::<std::net::IpAddr>()?.is_loopback(){
        return Err("Máy chủ chỉ lắng nghe loopback. Dùng proxy HTTPS để chia sẻ qua LAN.".into())
    }
    let private_listener=if desktop{
        Some(tokio::net::TcpListener::bind(if lan{("127.0.0.1",3000)}else{("127.0.0.1",if smoke{38199}else{31734})}).await?)
    }else{None};
    let secure=std::env::var("COOKIE_SECURE").as_deref()==Ok("1");let trust_proxy=std::env::var("TRUST_PROXY").as_deref()==Ok("1");
    let origin=std::env::var("APP_ORIGIN").ok().filter(|x|!x.is_empty());
    if let Some(o)=&origin{let url=url::Url::parse(o)?;if (secure && url.scheme()!="https")|| !url.username().is_empty() || url.password().is_some() || !matches!(url.scheme(),"https"|"http")||url.host_str().is_none()||url.path()!="/"||url.query().is_some()||url.fragment().is_some(){return Err("APP_ORIGIN phải là origin hợp lệ (không có path)".into())}}
    if trust_proxy && (!secure || origin.is_none()){return Err("TRUST_PROXY cần APP_ORIGIN HTTPS và COOKIE_SECURE=1".into())}
    let web_listener = if desktop && !lan && !secure && !trust_proxy &&
        args.get(2).map(String::as_str) == Some("--lan-browser") {
        let tls_port = args.get(3).ok_or("Thiếu cổng TLS nội bộ")?.parse::<u16>()?;
        if tls_port < 1024 || matches!(tls_port, 3000 | 31734 | 38199) {
            return Err("Cổng TLS không hợp lệ.".into());
        }
        match lan::BrowserListener::bind(smoke, tls_port).await {
            Ok(socket) => Some(socket),
            Err(e) => {
                println!("DESKTOP_WEB_BIND_FAILED");
                return Err(e.into());
            }
        }
    } else { None };
    data::init(&db).map_err(|e|format!("{e:?}"))?;
    let push=push::Config::from_env(secure,origin.as_deref())?.map(Arc::new);
    let (shutdown,signal)=tokio::sync::watch::channel(false);
    let s=AppState{shutdown:signal,reset_limiter:Arc::new(accounts::Limiter::new().map_err(|e|format!("{e:?}"))?),changes:tokio::sync::broadcast::channel(128).0,push:push.clone(),db:db.clone(),secure,origin,trust_proxy,limiter:Arc::new(accounts::Limiter::new().map_err(|e|format!("{:?}",e))?),uploads:Arc::new(Semaphore::new(2)),inputs:Arc::new(Semaphore::new(32)),slots:Arc::new(Semaphore::new(8))};
    let port=std::env::var("PORT").unwrap_or_else(|_|"3000".into()).parse::<u16>()?;
    let routes: Router<AppState> = Router::new().route("/",get(index)).route("/index.html",get(index)).route("/styles.css",get(css)).route("/app.js",get(js)).route("/operations.js",get(operations)).route("/extras.js",get(extra_tools))
        .route("/login-3d.js",get(login_scene))
        .route("/login-warehouse.webp",get(login_warehouse))
        .route("/fonts/be-vietnam-pro-400.woff",get(font_400))
        .route("/fonts/be-vietnam-pro-600.woff",get(font_600)).route("/fonts/be-vietnam-pro-700.woff",get(font_700))
        .route("/app.ico",get(favicon)).route("/favicon.ico",get(favicon))
        .route("/app-192.png",get(app_icon_192)).route("/app-512.png",get(app_icon_512))
        .route("/manifest.webmanifest",get(manifest)).route("/push-sw.js",get(push_worker_js)).route("/health",get(health)).route("/api/{*path}",any(api)).fallback(not_found);
    let mut browser_task = None;
    let mut app: Router = routes.clone().with_state(s.clone());
    if let Some(socket) = web_listener {
        let mut web_state = s;
        web_state.origin = None; // lan::guard validates the destination IP and Origin.
        let mut stop = web_state.shutdown.clone();
        let web: Router = routes.with_state(web_state)
            .layer(axum::middleware::from_fn(lan::guard));
        browser_task = Some(tokio::spawn(async move {
            axum::serve(socket, web.into_make_service_with_connect_info::<lan::BrowserPeer>())
                .with_graceful_shutdown(async move { let _ = stop.changed().await; }).await
        }));
        app = app.route("/desktop/lan-status", get(lan::status));
        println!("DESKTOP_WEB_PORT 3000");
    }
    let listener=match private_listener{
        Some(socket)=>socket,
        None=>tokio::net::TcpListener::bind((host.as_str(),port)).await?,
    };
    if let Some(config)=push{tokio::spawn(push::worker(db.clone(),config));}
    let import_db=db.clone();
    let scan_ms=std::env::var("LX02_IMPORT_SCAN_MS").ok().and_then(|v|v.parse::<u64>().ok()).unwrap_or(60_000).max(100);
    tokio::spawn(async move {
        let scanner=Arc::new(std::sync::Mutex::new(auto_import::Scanner::default()));
        loop {
            tokio::time::sleep(Duration::from_millis(scan_ms)).await;
            let (path,scanner)=(import_db.clone(),scanner.clone());
            let result=tokio::task::spawn_blocking(move || {
                scanner.lock().unwrap_or_else(|e|e.into_inner()).tick(&path)
            }).await;
            if !matches!(result,Ok(Ok(()))){
                eprintln!("Chưa kiểm tra được thư mục tự nhập LX02. Sẽ thử lại sau.");
            }
        }
    });
    // Also expire old searches when the warehouse stays online with no users.
    let history_db=db.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(3600)).await;
            let path=history_db.clone();
            let cleanup=tokio::task::spawn_blocking(move || {
                let conn=data::connect(&path)?;
                data::purge_searches(&conn)
            }).await;
            if !matches!(cleanup,Ok(Ok(_))){
                eprintln!("Chưa dọn được lịch sử tìm kiếm. Sẽ thử lại sau.");
            }
        }
    });
    println!("Trung tâm Vật tư Rust V{} | {} | {}",env!("CARGO_PKG_VERSION"),listener.local_addr()?,db.display());
    if desktop{println!("DESKTOP_READY");}
    axum::serve(listener,app.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(async move{
        if desktop{
            // EOF also stops the server if the parent window exits unexpectedly.
            let _=tokio::task::spawn_blocking(||std::io::stdin().read_line(&mut String::new())).await;
        }else{
            let _=tokio::signal::ctrl_c().await;
        }
        let _=shutdown.send(true);
    }).await?;
    if let Some(task) = browser_task { task.await??; }
    Ok(())
}
