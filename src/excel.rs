use crate::common::*;
use calamine::{open_workbook_auto_from_rs, Data, Reader};
use chrono::{NaiveDate,Duration};
use regex::Regex;
use serde_json::{json, Value};
use std::{io::Cursor,collections::HashMap};
pub const MAX_ROWS:usize=150_000;
pub const STOCK:&[&str]=&["material","plant","sloc","cat","batch","sp","spno","descr","stype","bin","qty","uom","gr"];
pub const HISTORY:&[&str]=&["key","material","plant","sloc","doc","item","year","posting","movement","descr","qty","uom","cost","order_no","po","text"];
pub const MACHINES:&[&str]=&["key","material","equipment","model","repair","cost","closed","qty","repair_text","location"];
pub const STOCK_H:&[&str]=&["Material","Plant","Storage Location","Stock Category","Batch","Special Stock","Special Stock Number","Material Description","Storage Type","Storage Bin","Available Stock","Base Unit of Measure","GR Date"];
pub const HISTORY_H:&[&str]=&["Material","Plant","Storage Location","Material Document","Material Doc.Item","Material Document Year","Posting Date","Movement Type","Material Description","Qty in unit of entry","Unit of Entry","Cost Center","Order","Purchase order","Movement Type Text"];
pub const MACHINES_H:&[&str]=&["MATERIAL","EQUIPMENT","MAIN_NO_DESC","REPAIR_ID","COST_CENTER","CLOSED_ON","QUANTITY","REPAIR_TEXT","LOCATION"];
pub const PRICES:&[&str]=&["key","unit_price"];
pub const PRICE_H:&[&str]=&["Mã SAP","Giá"];
const PRICE_ALIAS:&[(&str,&str)]=&[
    ("material","Material|Material Number|Material Code|Mã SAP|SAP|Mã vật tư"),
    ("price","Giá/ĐVT|Giá|Đơn giá|Đơn giá/ĐVT|Unit Price|Price|Giá đơn vị"),
];
pub const TOTAL:&[&str]=&["key","order_type","min_lot_size","reorder_point","part_no"];
pub const TOTAL_H:&[&str]=&["Material","Type order","Min lot size","Reorder point","Part No"];
pub const USER_H:&[&str]=&["ID","Tên","Chức danh","Khu vực","Phân quyền","Mật khẩu mặc định"];
pub fn cols(k:&str)->Result<&'static [&'static str]>{match k{"stock"=>Ok(STOCK),"history"=>Ok(HISTORY),"machines"=>Ok(MACHINES),"prices"=>Ok(PRICES),"total"=>Ok(TOTAL),_=>Err(Error::new(404,"Nguồn dữ liệu không hợp lệ."))}}
pub fn table(k:&str)->Result<&'static str>{match k{"stock"=>Ok("stock"),"history"=>Ok("usage_history"),"machines"=>Ok("repair_usage"),"prices"=>Ok("material_prices"),"total"=>Ok("material_planning"),_=>Err(Error::new(404,"Nguồn dữ liệu không hợp lệ."))}}
pub fn headers(k:&str)->Result<&'static [&'static str]>{match k{"stock"=>Ok(STOCK_H),"history"=>Ok(HISTORY_H),"machines"=>Ok(MACHINES_H),"prices"=>Ok(PRICE_H),"total"=>Ok(TOTAL_H),_=>Err(Error::bad("Nguồn dữ liệu không hợp lệ."))}}
pub fn usage_kind(k:&str)->Result<&str>{if matches!(k,"history"|"machines"|"total"|"prices"){Ok(k)}else{Err(Error::new(404,"Nguồn dữ liệu không hợp lệ."))}}
const STOCK_ALIAS:&[(&str,&str)]=&[
("material","Material|Mã SAP|Mã vật tư|Material number|Material code"),("plant","Plant|Nhà máy"),("sloc","Storage Location|Sloc|Kho|Mã kho"),("cat","Stock Category|Loại tồn"),("batch","Batch|Lô"),("sp","Special Stock|Tồn đặc biệt"),("spno","Special Stock Number|Số tồn đặc biệt"),("descr","Material Description|Description|Short Text|Mô tả vật tư|Mô tả|Tên vật tư"),("stype","Storage Type|Loại kho"),("bin","Storage Bin|Bin|Vị trí bin|Vị trí lưu kho"),("qty","Available Stock|Available Quantity|Quantity|Qty|Số lượng|Tồn kho"),("uom","Base Unit of Measure|Base Unit|Unit of Measure|UOM|Đơn vị|Đơn vị tính"),("gr","GR Date|Goods Receipt Date|Ngày nhập (GR)|Ngày nhập")];
const HISTORY_ALIAS:&[(&str,&str)]=&[("material","Material|Mã SAP|Material number"),("plant","Plant|Nhà máy"),("sloc","Storage Location|Kho"),("doc","Material Document|Chứng từ vật tư"),("item","Material Doc.Item|Material Document Item"),("year","Material Document Year|Material Doc. Year|Document Year"),("posting","Posting Date|Ngày hạch toán"),("movement","Movement Type|Loại dịch chuyển"),("descr","Material Description"),("qty","Qty in unit of entry|Quantity|Qty"),("uom","Unit of Entry|UoM"),("cost","Cost Center"),("order_no","Order"),("po","Purchase order"),("text","Movement Type Text")];
const MACHINES_ALIAS:&[(&str,&str)]=&[("material","MATERIAL|Material number|Mã SAP"),("equipment","EQUIPMENT|Mã máy|BM No"),("model","MAIN_NO_DESC|Equipment description"),("repair","REPAIR_ID"),("cost","COST_CENTER"),("closed","CLOSED_ON"),("qty","QUANTITY"),("repair_text","REPAIR_TEXT"),("location","LOCATION")];
const TOTAL_ALIAS:&[(&str,&str)]=&[
    ("material","Material|Material number|Material code|Material No|SAP|SAP code|Mã SAP"),
    ("order_type","Type order|Order type|Type order(Z1 orPD)|Type order (Z1 or PD)|Type order (Z1/PD)|MRP type|Typ|Kiểu đặt hàng"),
    ("min_lot_size","Min lot size|Minimum lot size|Minimum lot sizing|Min. Lot Sze|Lô đặt hàng tối thiểu"),
    ("reorder_point","Reorder point|Re-order point|Reorder Poi|Điểm đặt hàng lại"),
    ("part_no","Part No|Part number|Manufacturer part number|MPN|Mã vật tư|Mã phụ tùng"),
];
pub const USER_ALIAS:&[(&str,&str)]=&[("id","ID|Mã NV|Username"),("name","Tên|Họ tên|Name"),("title","Chức danh|Title"),("scope","Khu vực|Area|Scope"),("role","Phân quyền|Vai trò|Role"),("pw","Mật khẩu mặc định|Mật khẩu|Password")];
fn cell_text(d:&Data)->String{match d{Data::Empty=>String::new(),Data::Float(n) if n.fract()==0.=>format!("{n:.0}"),Data::DateTime(v)=>v.as_datetime().map(|x|x.format("%Y-%m-%d").to_string()).unwrap_or_default(),_=>d.to_string().replace("\r\n","\n").replace('\r',"\n").trim().to_owned()}}
fn valid_date(s:&str)->Option<String>{
    let s=s.trim();
    if s.is_empty(){return Some(String::new())}
    for fmt in ["%Y-%m-%d","%d/%m/%Y","%d.%m.%Y","%d-%m-%Y"]{if let Ok(d)=NaiveDate::parse_from_str(s,fmt){if d>=NaiveDate::from_ymd_opt(1900,1,1)?{return Some(d.format("%Y-%m-%d").to_string())}}}
    if s.len()>=10&&s.is_char_boundary(10)&&(s.as_bytes().get(10)==Some(&b'T')||s.as_bytes().get(10)==Some(&b' ')){return valid_date(&s[..10])}
    None
}
pub fn date_param(s:&str)->bool{valid_date(s).as_deref()==Some(s)}
fn date(d:&Data,date1904:bool)->Option<String>{match d{
    Data::DateTime(v)=>v.as_datetime().map(|x|x.format("%Y-%m-%d").to_string()),
    Data::Float(n)=>serial_date(*n,date1904),Data::Int(n)=>serial_date(*n as f64,date1904),
    _=>valid_date(&cell_text(d))
}}
fn serial_date(n:f64,date1904:bool)->Option<String>{if !n.is_finite()||n<0.||n>2_960_000.||(!date1904&&n.floor()==60.){return None}let base=if date1904{NaiveDate::from_ymd_opt(1904,1,1)?}else if n<60.{NaiveDate::from_ymd_opt(1899,12,31)?}else{NaiveDate::from_ymd_opt(1899,12,30)?};let s=base.checked_add_signed(Duration::days(n.floor() as i64))?.format("%Y-%m-%d").to_string();valid_date(&s)}
pub fn quantity(input:&str)->Option<f64>{
    let mut s=input.trim().replace('\u{a0}'," ");let mut neg=false;
    if s.starts_with('(')&&s.ends_with(')'){neg=true;s=s[1..s.len()-1].trim().to_owned()}else if s.ends_with('-'){neg=true;s.pop();s=s.trim().into()}else if s.starts_with('-')||s.starts_with('+'){neg=s.starts_with('-');s.remove(0);}
    // Cache the fixed patterns. Keep number parsing independent of workbook size.
    macro_rules! pattern {
        ($re:literal) => {{
            static RE: std::sync::LazyLock<Regex>=std::sync::LazyLock::new(||Regex::new($re).expect("fixed number regex"));
            &*RE
        }};
    }
    let spaced=pattern!(r"^\d{1,3}( \d{3})+([.,]\d+)?$");
    let numeric=pattern!(r"^\d+([.,]\d+)*$");
    let commas=pattern!(r"^\d{1,3}(,\d{3})+$");
    let dots=pattern!(r"^\d{1,3}(\.\d{3})+$");
    if s.contains(' '){if !spaced.is_match(&s){return None}s=s.replace(' ',"")}
    if !numeric.is_match(&s){return None}
    // Text like 1,250 and 1.250 has two plausible scales. Require a numeric cell.
    if ambiguous(&s){return None}
    match(s.rfind(','),s.rfind('.')){
        (Some(c),Some(d))=>{let (decimal,group)=if c>d{(',', '.')}else{('.', ',')};let p:Vec<_>=s.split(decimal).collect();let pat=if group=='.'{dots}else{commas};if p.len()!=2||!pat.is_match(p[0]){return None}s=format!("{}.{}",p[0].replace(group,""),p[1]);}
        (Some(_),None)=>{if commas.is_match(&s)&&!s.starts_with("0,"){s=s.replace(',',"")}else if s.matches(',').count()==1{s=s.replace(',',".")}else{return None}},
        (None,Some(_)) if s.matches('.').count()>1=>{if !dots.is_match(&s){return None}s=s.replace('.',"")},_=>{}
    }
    let n=s.parse::<f64>().ok()? * if neg{-1.}else{1.};if n.is_finite()&&n.abs()<=1e15{Some(n)}else{None}
}
fn ambiguous(raw:&str)->bool{
    let v=raw.trim_matches(|c:char|c.is_whitespace()||matches!(c,'+'|'-'|'('|')'));
    let Some((a,b))=v.split_once([',','.']) else{return false};
    (1..=3).contains(&a.len()) && a.bytes().all(|c|c.is_ascii_digit()) && a.bytes().any(|c|c!=b'0')
        && b.len()==3 && b.bytes().all(|c|c.is_ascii_digit())
}
fn qty(d:&Data)->Option<f64>{match d{Data::Int(x)=>Some(*x as f64),Data::Float(x)=>Some(*x),_=>quantity(&cell_text(d))}.filter(|x|x.is_finite()&&x.abs()<=1e15)}
// Bound decompressed ZIP size BEFORE loading an XLSX; legacy XLS is still size-limited.
fn validate_archive<R:std::io::Read+std::io::Seek>(z:&mut zip::ZipArchive<R>,mut budget:u64)->Result<()> {
    use std::io::{Read,copy,sink};
    let too_large=||Error::new(413,"File Excel sau giải nén quá lớn.");
    let mut names=std::collections::HashSet::new();
    let mut types=false;
    for i in 0..z.len(){
        let f=z.by_index(i).map_err(|_|Error::bad("Không đọc được thành phần Excel."))?;
        let name=f.name().to_ascii_lowercase();
        if f.enclosed_name().is_none() || name.contains('\\') || !names.insert(name.clone())
            || name.split('/').any(|p|matches!(p,".."|"."|"activex"|"embeddings"|"macrosheets"))
            || name.ends_with("vbaproject.bin") || name.ends_with(".exe") || name.ends_with(".dll") {
            return Err(Error::bad("Chỉ nhận bảng Excel dữ liệu, không có macro hoặc đối tượng nhúng."));
        }
        types |= name=="[content_types].xml";
        let expected=f.size();
        if expected>budget {return Err(too_large())}
        // Count bytes produced by the decoder, including the shared string table.
        let n=copy(&mut f.take(budget+1),&mut sink()).map_err(|_|Error::bad("Thành phần Excel bị lỗi."))?;
        budget=budget.checked_sub(n).ok_or_else(too_large)?;
        if n!=expected{return Err(Error::bad("Kích thước thành phần Excel không khớp."))}
    }
    if !types || !names.contains("xl/workbook.xml"){return Err(Error::bad("Thiếu cấu trúc XLSX."))}
    Ok(())
}

fn check_book(buf:&[u8])->Result<()>{
    if buf.len()<8||buf.len()>30*1024*1024{return Err(Error::bad("File trống hoặc vượt 30 MB."))}
    crate::scan::check(buf)?;
    if buf.starts_with(b"PK"){
        let mut z=zip::ZipArchive::new(Cursor::new(buf)).map_err(|_|Error::bad("File Excel không hợp lệ."))?;
        if z.len()>5000{return Err(Error::bad("File Excel quá phức tạp."))}
        validate_archive(&mut z,256*1024*1024)?;
        Ok(())
    }else if buf.starts_with(&[0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]){Ok(())}
    else{Err(Error::bad("Chỉ chấp nhận Excel .xlsx hoặc .xls hợp lệ."))}
}
pub struct Parsed{pub sheet:String,pub header:usize,pub data:Vec<Value>,pub warnings:Vec<String>,pub errors:Vec<Value>,pub error_count:usize}
impl Parsed{pub fn preview(&self)->Value{json!({"sheet":self.sheet,"header":self.header,"rows":self.data.len(),"warnings":self.warnings,"sample":self.data.iter().take(5).collect::<Vec<_>>()})}}
fn aliases(def:&[(&str,&str)])->HashMap<String,String>{def.iter().flat_map(|(key,items)|items.split('|').map(move|s|(plain(s),key.to_string()))).collect()}
pub fn parse(buf:&[u8],kind:&str,scope:&str)->Result<Parsed>{
    parse_rows(buf,kind,scope,false)
}

pub fn parse_rows(buf:&[u8],kind:&str,scope:&str,skip_invalid:bool)->Result<Parsed>{
    struct SeenRow {
        index: usize,
        line: usize,
        copies: usize,
    }

    check_book(buf)?;
    let metadata=crate::xlsx_meta::Meta::load(buf)?;let date1904=metadata.date1904;
    let mut wb=open_workbook_auto_from_rs(Cursor::new(buf)).map_err(|_|Error::bad("Không đọc được file Excel. Kiểm tra file hoặc mật khẩu."))?;
    let (def,required,limit):(&[(&str,&str)],&[&str],usize)=match kind{
        "prices"=>(PRICE_ALIAS,&["material","price"],80),"stock"=>(STOCK_ALIAS,&["material","bin","qty"],20),"history"=>(HISTORY_ALIAS,&["material","plant","doc","item","posting","movement","qty","uom"],80),"machines"=>(MACHINES_ALIAS,&["material","equipment","repair","closed","qty"],80),"total"=>(TOTAL_ALIAS,&["material","order_type","min_lot_size","reorder_point","part_no"],80),"users"=>(USER_ALIAS,&["id","role"],1),_=>return Err(Error::bad("Nguồn dữ liệu không hợp lệ."))};
    let mapping=aliases(def);
    let mut combined:Option<Parsed>=None;
    let mut workbook_keys=HashMap::<String,usize>::new();
    let mut stock_keys=std::collections::HashSet::new();
    for name in wb.sheet_names().to_owned(){
        let range=wb.worksheet_range(&name).map_err(|_|Error::bad("Không đọc được trang tính."))?;
        let start=range.start().map(|x|x.0 as usize).unwrap_or(0);let start_col=range.start().map(|x|x.1 as usize).unwrap_or(0);
        if range.height()>MAX_ROWS+80||range.width()>1000{return Err(Error::new(413,"File vượt giới hạn dữ liệu."))}
        let mut found=None;
        for (idx,r) in range.rows().take(limit).enumerate(){let mut map=HashMap::new();for(i,c)in r.iter().take(200).enumerate(){if let Some(k)=mapping.get(&plain(&cell_text(c))){map.entry(k.clone()).or_insert(i);}}if required.iter().all(|k|map.contains_key(*k)){found=Some((idx,map));break}}
        let Some((header,map))=found else{continue};
        if kind=="users" && combined.is_some(){
            return Err(Error::bad(format!("Có nhiều sheet nhân viên hợp lệ, gồm cả {name}. Hãy tách từng sheet để xác nhận phân quyền.")))
        }
        let mut data:Vec<Value>=vec![];let mut seen:HashMap<String,SeenRow>=HashMap::new();let mut errors=vec![];let mut errors_count=0;let mut skipped=0;let mut duplicates=0;let mut missing_date=0;let mut missing_unit=0;
        let mut record_error=|line:usize,msg:Value|{
            if errors.len()<30 {errors.push(json!({"line":line,"msg":msg}));}
        };
        if range.height().saturating_sub(header+1)>if kind=="users"{2000}else{MAX_ROWS}{return Err(Error::bad("File vượt giới hạn số dòng."))}
        for (index,r) in range.rows().enumerate().skip(header+1){
            let blank=Data::Empty;let get=|key:&str|->&Data{map.get(key).and_then(|i|metadata.texts.get(&name).and_then(|m|m.get(&(start+index,start_col+*i))).or_else(||r.get(*i))).unwrap_or(&blank)};
            let st=|key:&str|{
                let d=get(key);let width=map.get(key).and_then(|c|metadata.formats.get(&name).and_then(|m|m.get(&(start+index,start_col+*c))));
                if let Some(w)=width{let v=match d{Data::Int(n)=>Some(*n as f64),Data::Float(n)=>Some(*n),_=>None};if let Some(n)=v.filter(|n|n.is_finite()&&*n>=0.&&n.fract()==0.&&*n<=1e15){return format!("{:0width$}",n as u64,width=*w);}}
                cell_text(d)
            };
            if def.iter().all(|(k,_)|st(k).is_empty()){continue}
            let line=start+index+1;
            for key in ["qty","price","min_lot_size","reorder_point"]{
                let cell=get(key);
                if !matches!(cell,Data::Int(_)|Data::Float(_)) && ambiguous(&cell_text(cell)){
                    return Err(Error::bad(format!("Sheet {name}, dòng {line}: số “{}” có dấu phân cách không rõ. Chuyển ô thành kiểu số Excel rồi nhập lại.",cell_text(cell))))
                }
            }
            let res=(||->Result<Option<Value>>{
                if kind=="users"{let mut o=Obj::new();for(k,_)in def{if map.contains_key(*k){o.insert(k.to_string(),json!(st(k)));}}o.insert("_line".into(),json!(line));return Ok(Some(Value::Object(o)))}
                let material=st("material");if material.is_empty(){return if matches!(kind,"stock"|"total"|"prices"){Err(Error::bad("Thiếu mã SAP."))}else{Ok(None)}}
                if material.chars().count()>80{return Err(Error::bad("Mã SAP quá dài."))}
                if kind=="prices"{
                    let price=qty(get("price")).filter(|v|*v>=0.0)
                        .ok_or_else(||Error::bad("Giá phải là số không âm, không để trống."))?;
                    return Ok(Some(json!({"key":material,"unit_price":price})))
                }
                if kind=="total"{
                    let order_type=st("order_type").to_ascii_uppercase();
                    if !matches!(order_type.as_str(),""|"Z1"|"PD"){
                        return Err(Error::bad("Type order chỉ nhận Z1 hoặc PD."));
                    }
                    let optional_amount=|key:&str,label:&str|->Result<Option<f64>>{
                        if st(key).is_empty(){return Ok(None)}
                        qty(get(key)).filter(|amount|*amount>=0.0).map(Some)
                            .ok_or_else(||Error::bad(format!("{label} phải là số không âm.")))
                    };
                    let part_no=st("part_no");
                    if part_no.chars().count()>200{return Err(Error::bad("Part No quá dài."))}
                    return Ok(Some(json!({
                        "key":material,
                        "order_type":order_type,
                        "min_lot_size":optional_amount("min_lot_size","Min lot size")?,
                        "reorder_point":optional_amount("reorder_point","Reorder point")?,
                        "part_no":part_no,
                    })))
                }
                let mut o=Obj::new();for(k,_)in def{o.insert(k.to_string(),json!(st(k).chars().take(1000).collect::<String>()));}
                let amount=qty(get("qty")).ok_or_else(||Error::bad("Số lượng không hợp lệ."))?;o.insert("qty".into(),json!(amount));
                if kind=="stock"{
                    let bin=st("bin");if bin.is_empty()||bin.chars().count()>80||!in_scope(&bin,scope){return Err(Error::bad(format!("Bin {bin} không hợp lệ hoặc ngoài phạm vi.")))}
                    let gr=date(get("gr"),date1904).ok_or_else(||Error::bad("Ngày GR không hợp lệ."))?;if gr.is_empty(){missing_date+=1}if st("uom").is_empty(){missing_unit+=1}o.insert("gr".into(),json!(gr));
                }else if kind=="history"{
                    let posting=date(get("posting"),date1904).filter(|d|!d.is_empty()).ok_or_else(||Error::bad("Ngày hạch toán không hợp lệ."))?;
                    let year=if st("year").is_empty(){posting.chars().take(4).collect()}else{st("year")};
                    let mv=st("movement");
                    if ["plant","doc","item","uom"].iter().any(|k|st(k).is_empty()||st(k).chars().count()>80)||st("sloc").chars().count()>80||mv.len()!=3||!mv.bytes().all(|b|b.is_ascii_digit())||year.len()!=4||!year.bytes().all(|b|b.is_ascii_digit()){return Err(Error::bad("Thiếu hoặc sai chứng từ, plant, movement, năm hoặc ĐVT."))}
                    o.insert("posting".into(),json!(posting));o.insert("year".into(),json!(year));o.insert("key".into(),json!(json!([st("plant"),year,st("doc"),st("item")]).to_string()));
                }else{
                    let closed=date(get("closed"),date1904).filter(|d|!d.is_empty()).ok_or_else(||Error::bad("Ngày đóng sửa chữa không hợp lệ."))?;
                    if ["equipment","repair"].iter().any(|k|st(k).is_empty()||st(k).chars().count()>80){return Err(Error::bad("Thiếu hoặc sai mã máy / mã sửa chữa."))}
                    o.insert("closed".into(),json!(closed));o.insert("key".into(),json!(json!([st("repair"),st("equipment"),material]).to_string()));
                }
                Ok(Some(Value::Object(o)))
            })();
            match res {
                Ok(Some(row))=>{
                    if kind=="stock" {
                        let key=["material","plant","sloc","stype","bin","cat","batch","sp","spno","gr","uom"]
                            .map(|k|text(&row,k).trim().to_uppercase());
                        if !stock_keys.insert(key){
                            return Err(Error::bad(format!("Sheet {name}, dòng {line}: trùng mã SAP, Bin, lô và thông tin tồn. Chưa ghi dữ liệu.")))
                        }
                    }
                    if matches!(kind,"history"|"machines"|"total"|"prices"){
                        let key=text(&row,"key");
                        if let Some(first)=seen.get_mut(&key){
                            if data[first.index]==row{
                                first.copies+=1;
                                duplicates+=1;
                            }else{
                                let reason=json!(if kind=="prices"{"Cùng mã SAP có nhiều đơn giá."}else if kind=="total"{"Mã SAP trùng nhưng thông tin Database khác nhau."}else{"Khóa giao dịch trùng nhưng dữ liệu khác nhau."});
                                if skip_invalid && !data[first.index].is_null(){
                                    // Reject every occurrence of a conflicting key, including earlier identical copies.
                                    errors_count+=first.copies;
                                    duplicates-=first.copies-1;
                                    record_error(first.line,reason.clone());
                                    data[first.index]=Value::Null;
                                }
                                errors_count+=1;
                                record_error(line,reason);
                            }
                            continue;
                        }
                        seen.insert(key,SeenRow{index:data.len(),line,copies:1});
                    }
                    data.push(row);
                },
                Ok(None)=>skipped+=1,
                Err(e)=>{
                    errors_count+=1;
                    record_error(line,e.1["error"].clone());
                }
            }
        }
        data.retain(|row|!row.is_null());
        if errors_count>0 && (!skip_invalid||data.is_empty()){
            return Err(Error(axum::http::StatusCode::BAD_REQUEST,json!({
                "error":format!("Có {errors_count} dòng không hợp lệ. Chưa thay đổi dữ liệu."),
                "errors":errors,"errorCount":errors_count
            })))
        }
        if data.is_empty(){return Err(Error::bad("File không có dòng dữ liệu hợp lệ. Dữ liệu hiện tại được giữ nguyên."))}
        let mut warnings=vec![];if skipped>0{warnings.push(format!("Bỏ qua {skipped} dòng không có mã SAP."))}if duplicates>0{warnings.push(format!("Bỏ qua {duplicates} dòng trùng hoàn toàn."))}if missing_date>0{warnings.push(format!("{missing_date} dòng thiếu ngày GR."))}if missing_unit>0{warnings.push(format!("{missing_unit} dòng thiếu đơn vị tính."))}
        let parsed=Parsed{sheet:name,header:start+header+1,data,warnings,errors,error_count:errors_count};
        if let Some(first)=combined.as_mut(){
            if first.data.len()+parsed.data.len()>MAX_ROWS {return Err(Error::bad("Tổng số dòng các sheet vượt 150.000."))}
            if first.error_count>0 || parsed.error_count>0 {
                return Err(Error::bad(format!("Nhiều sheet có dòng không hợp lệ ({} · {}). Hãy sửa hoặc tách sheet rồi nhập lại.", first.sheet,parsed.sheet)))
            }
            let mut repeated=0;
            for row in parsed.data {
                if kind!="stock"{
                    let key=text(&row,"key");
                    if let Some(&index)=workbook_keys.get(&key){
                        if first.data[index]!=row{
                            return Err(Error::bad(format!("Sheet {}: khóa {key} có dữ liệu khác nhau giữa các sheet. Chưa lưu.",parsed.sheet)))
                        }
                        repeated+=1;
                        continue
                    }
                    workbook_keys.insert(key,first.data.len());
                }
                first.data.push(row);
            }
            if repeated>0{first.warnings.push(format!("Gộp {repeated} dòng trùng giữa các sheet."))}
            first.warnings.extend(parsed.warnings);
            first.sheet.push_str(&format!(" · {}",parsed.sheet));
        }else{
            if kind!="stock" && kind!="users"{
                for (index,row) in parsed.data.iter().enumerate(){workbook_keys.insert(text(row,"key"),index);}
            }
            combined=Some(parsed)
        }
    }
    if let Some(parsed)=combined {return Ok(parsed)
    }Err(Error::bad(if kind=="prices"{"File giá cần hai cột Mã SAP và Giá."}else if kind=="total"{
        "File Database cần các cột Material, MPN, Typ, Reorder Point và Min. Lot Sze."
    }else{"Không tìm thấy tiêu đề Excel bắt buộc. Kiểm tra file nguồn."}))
}
pub fn excel(headers:&[&str],rows:&[Vec<Value>],sheet:&str)->Result<Vec<u8>>{
    let mut book=rust_xlsxwriter::Workbook::new();let ws=book.add_worksheet();ws.set_name(sheet)?;let header=rust_xlsxwriter::Format::new().set_bold().set_background_color(0xE2E8F0);
    for(c,h)in headers.iter().enumerate(){ws.write_string_with_format(0,c as u16,*h,&header)?;ws.set_column_width(c as u16,if c==7 || (sheet=="Yêu cầu" && *h=="Tên vật tư"){44.}else{20.})?;}
    for(r,row)in rows.iter().enumerate(){for(c,v)in row.iter().enumerate(){if let Some(n)=v.as_f64(){ws.write_number((r+1)as u32,c as u16,n)?;}else if !v.is_null(){ws.write_string((r+1)as u32,c as u16,val(v).chars().take(32767).collect::<String>())?;}}}
    if !headers.is_empty(){ws.autofilter(0,0,rows.len() as u32,(headers.len()-1) as u16)?;}Ok(book.save_to_buffer()?)
}
#[cfg(test)]mod tests{use super::*;#[test]fn qty_formats(){assert_eq!(quantity("1.250"),None);assert_eq!(quantity("1,250"),None);assert_eq!(qty(&Data::Float(1.25)),Some(1.25));assert_eq!(quantity("1.234,50"),Some(1234.5));assert_eq!(quantity("123-"),Some(-123.));assert_eq!(quantity("1,23,45"),None);assert_eq!(quantity("0,125"),Some(0.125));}#[test]fn newline_normalization(){assert_eq!(cell_text(&Data::String("A\r\nB".into())),"A\nB");}#[test]fn dates(){assert_eq!(valid_date("31/12/2025").as_deref(),Some("2025-12-31"));assert_eq!(valid_date("31/02/2025"),None);}}

#[test]
fn archive_budget_and_active_content(){
    use std::io::Write;
    for (part,limit,ok) in [("xl/sharedStrings.xml",12,true),("xl/sharedStrings.xml",11,false),("xl/vbaProject.bin",12,false)]{
        let mut z=zip::ZipWriter::new(Cursor::new(Vec::new()));
        for path in ["[Content_Types].xml","xl/workbook.xml",part]{
            z.start_file(path,zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"test").unwrap();
        }
        let mut book=zip::ZipArchive::new(z.finish().unwrap()).unwrap();
        assert_eq!(validate_archive(&mut book,limit).is_ok(),ok);
    }
}
