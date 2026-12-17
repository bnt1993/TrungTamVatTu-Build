use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};
use rusqlite::{Connection, params_from_iter, types::{ValueRef, Value as SqlValue}};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use chrono::{Utc, FixedOffset, Duration};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
use sha2::{Digest, Sha256};

pub type Obj = Map<String, Value>;
pub type Q = HashMap<String,String>;
pub type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
pub struct Error(pub StatusCode,pub Value);
impl Error {
    pub fn new(status:u16, msg:impl Into<String>)->Self { Self(StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),json!({"error":msg.into()})) }
    pub fn bad(msg:impl Into<String>)->Self { Self::new(400,msg) }
    pub fn internal(e:impl std::fmt::Debug)->Self { eprintln!("LX02: {:?}", e); Self::new(500,"Lỗi hệ thống. Vui lòng thử lại hoặc liên hệ quản trị.") }
}
impl IntoResponse for Error { fn into_response(self)->Response {(self.0,Json(self.1)).into_response()} }
impl From<rusqlite::Error> for Error { fn from(e:rusqlite::Error)->Self{Self::internal(e)} }
impl From<serde_json::Error> for Error { fn from(e:serde_json::Error)->Self{Self::internal(e)} }
impl From<std::io::Error> for Error { fn from(e:std::io::Error)->Self{Self::internal(e)} }
impl From<rust_xlsxwriter::XlsxError> for Error { fn from(e:rust_xlsxwriter::XlsxError)->Self{Self::internal(e)} }
pub fn val(v:&Value)->String { match v { Value::Null=>String::new(),Value::String(s)=>s.clone(),_=>v.to_string()} }
pub fn text(o:&Value,k:&str)->String{val(&o[k])}
pub fn q<'a>(o:&'a Q,k:&str)->&'a str{o.get(k).map(String::as_str).unwrap_or("")}
pub fn field(v:&Value,n:usize)->String{val(v).trim().chars().take(n).collect()}
pub fn sha(b:&[u8])->String{hex::encode(Sha256::digest(b))}
pub fn now()->String{Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true)}
pub fn ms()->i64{Utc::now().timestamp_millis()}
pub fn cutoff(days:i64)->String{(Utc::now().with_timezone(&FixedOffset::east_opt(7*3600).unwrap()).date_naive()-Duration::days(days)).format("%Y-%m-%d").to_string()}
pub fn plain(s:&str)->String{s.nfd().filter(|c|!is_combining_mark(*c)).map(|c|if c=='đ'||c=='Đ'{'d'}else{c.to_ascii_lowercase()}).filter(|c|c.is_ascii_alphanumeric()).collect()}
pub fn bind(v:&Value)->SqlValue{match v{Value::Null=>SqlValue::Null,Value::Bool(b)=>SqlValue::Integer(if *b{1}else{0}),Value::Number(n)=>n.as_i64().map(SqlValue::Integer).unwrap_or_else(||SqlValue::Real(n.as_f64().unwrap_or(0.))),_=>SqlValue::Text(val(v))}}
pub fn rows(db:&Connection,sql:&str,a:&[Value])->Result<Vec<Value>>{
    let mut stmt=db.prepare_cached(sql)?;
    let cols:Vec<String>=stmt.column_names().into_iter().map(str::to_owned).collect();
    let mut cursor=stmt.query(params_from_iter(a.iter().map(bind)))?;
    let mut out=Vec::new();
    while let Some(row)=cursor.next()?{
        let mut obj=Obj::new();
        for (i,k) in cols.iter().enumerate(){let v=match row.get_ref(i)?{ValueRef::Null=>Value::Null,ValueRef::Integer(n)=>json!(n),ValueRef::Real(n)=>json!(n),ValueRef::Text(t)=>json!(String::from_utf8_lossy(t)),ValueRef::Blob(_)=>return Err(Error::internal("unexpected binary column"))};obj.insert(k.clone(),v);}
        out.push(Value::Object(obj));
    } Ok(out)
}
pub fn one(db:&Connection,sql:&str,a:&[Value])->Result<Value>{Ok(rows(db,sql,a)?.into_iter().next().unwrap_or(Value::Null))}
pub fn count(db:&Connection,sql:&str,a:&[Value])->Result<i64>{Ok(one(db,sql,a)?["n"].as_i64().unwrap_or(0))}
pub fn exec(db:&Connection,sql:&str,a:&[Value])->Result<usize>{Ok(db.prepare_cached(sql)?.execute(params_from_iter(a.iter().map(bind)))?)}
pub fn n(o:&Value,k:&str)->i64{o[k].as_i64().unwrap_or(0)}
pub fn arr(v:&Value,cols:&[&str])->Vec<Value>{cols.iter().map(|k|v[*k].clone()).collect()}
#[cfg(test)]
pub fn obj(cols:&[&str],a:&[Value])->Value{Value::Object(cols.iter().zip(a).map(|(k,v)|(k.to_string(),v.clone())).collect())}
pub fn marks(n:usize)->String{vec!["?";n].join(",")}
pub fn like(s:&str)->String{s.replace('\\',"\\\\").replace('%',"\\%").replace('_',"\\_")}
pub fn scope_parse(s:&str)->Result<String>{
    let s=s.trim();if s.is_empty(){return Ok(String::new())}
    let mut p=Vec::new();
    for part in s.split(','){let x=part.trim().to_ascii_uppercase();if x.is_empty()||x.len()>40||!x.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b)){return Err(Error::bad("Khu vực không hợp lệ. Nhập các tiền tố bin, cách nhau bằng dấu phẩy."))}if !p.contains(&x){p.push(x)}}
    if s.split(',').count()>50{return Err(Error::bad("Tối đa 50 tiền tố bin."))}Ok(p.join(","))
}
pub fn in_scope(bin:&str,scope:&str)->bool{scope.is_empty()||scope.split(',').any(|p|bin.to_ascii_uppercase().starts_with(p))}
pub fn scope_sql(scope:&str,alias:&str)->(String,Vec<Value>){if scope.is_empty(){return("1=1".to_owned(),vec![])}let bin=if alias.is_empty(){"bin".into()}else{format!("{alias}.bin")};let arr:Vec<_>=scope.split(',').map(|s|json!(format!("{}%",like(s)))).collect();(format!("({})",vec![format!("{bin} LIKE ? ESCAPE '\\'");arr.len()].join(" OR ")),arr)}
pub fn page(total:i64,size:i64,wanted:&str)->Value{let pages=((total+size-1)/size).max(1);json!({"total":total,"size":size,"pages":pages,"page":wanted.parse::<i64>().unwrap_or(1).clamp(1,pages)})}
pub fn size(s:&str,valid:&[i64],default:i64)->i64{s.parse().ok().filter(|n|valid.contains(n)).unwrap_or(default)}
pub fn audit(db:&Connection,uid:&str,action:&str,target:&str)->Result<()>{exec(db,"INSERT INTO audit(uid,action,target,at) VALUES(?,?,?,?)",&[json!(uid),json!(action),json!(target.chars().take(300).collect::<String>()),json!(now())])?;Ok(())}
