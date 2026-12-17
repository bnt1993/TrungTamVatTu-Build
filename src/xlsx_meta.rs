// Calamine returns typed values but does not retain ordinary numeric display
// formatting. Preserve SAP IDs stored as numeric cells with 000... Excel masks.
use crate::common::*;
use calamine::Data;
use quick_xml::{events::{Event,BytesStart},Reader};
use std::{collections::HashMap,io::{Cursor,Read}};
type Archive<'a>=zip::ZipArchive<Cursor<&'a [u8]>>;
fn xml(zip:&mut Archive<'_>,name:&str)->Result<String>{
    let mut z=zip.by_name(name).map_err(|_|Error::bad(format!("Thiếu thành phần Excel: {name}")))?;
    if z.size()>256*1024*1024{return Err(Error::new(413,"Trang Excel quá lớn"))}
    let mut s=String::new();z.by_ref().take(256*1024*1024+1).read_to_string(&mut s)?;
    if s.len()>256*1024*1024{return Err(Error::new(413,"Trang Excel quá lớn"))}Ok(s)
}
fn attr(e:&BytesStart<'_>,key:&[u8],rd:&Reader<&[u8]>)->Option<String>{
    e.attributes().flatten().find(|a|a.key.as_ref()==key).and_then(|a|a.decode_and_unescape_value(rd.decoder()).ok()).map(|s|s.into_owned())
}
fn resolve_target(target:&str)->Result<String>{
    let mut parts=if target.starts_with('/') {vec![]} else {vec!["xl"]};
    for part in target.split('/') {
        match part {
            "."|""=>continue,
            ".."=>{parts.pop().ok_or_else(||Error::bad("Đường dẫn trang tính ngoài workbook."))?;},
            p if p.contains('\\')||p.contains(':')=>return Err(Error::bad("Đường dẫn trang tính không hợp lệ.")),
            p=>parts.push(p),
        }
    }
    Ok(parts.join("/"))
}

#[test]
fn workbook_relationships() {
    for path in ["worksheets/./sheet1.xml","../xl/worksheets/sheet1.xml","/xl/worksheets/sheet1.xml"]{
        assert_eq!(resolve_target(path).unwrap(),"xl/worksheets/sheet1.xml");
    }
    assert_eq!(resolve_target("../worksheets/sheet1.xml").unwrap(),"worksheets/sheet1.xml");
    assert!(resolve_target("../../outside.xml").is_err());
}
fn coord(s:&str)->Option<(usize,usize)>{
    let mut col=0usize;let mut n=0usize;for b in s.bytes(){if !b.is_ascii_uppercase(){break}col=col.checked_mul(26)?.checked_add((b-b'A'+1)as usize)?;n+=1}
    let row=s.get(n..)?.parse::<usize>().ok()?;Some((row.checked_sub(1)?,col.checked_sub(1)?))
}
pub struct Meta{pub date1904:bool,pub formats:HashMap<String,HashMap<(usize,usize),usize>>,pub texts:HashMap<String,HashMap<(usize,usize),Data>>}
impl Meta{
    pub fn empty()->Self{Self{date1904:false,formats:HashMap::new(),texts:HashMap::new()}}
    pub fn load(buf:&[u8])->Result<Self>{
        if !buf.starts_with(b"PK"){return Ok(Self::empty())}
        let mut z=zip::ZipArchive::new(Cursor::new(buf)).map_err(|_|Error::bad("File Excel không hợp lệ"))?;
        let book=xml(&mut z,"xl/workbook.xml")?;let rel=xml(&mut z,"xl/_rels/workbook.xml.rels")?;
        let mut meta=Self::empty();let mut sheets=vec![];let mut rd=Reader::from_str(&book);
        loop{match rd.read_event().map_err(Error::internal)?{
            Event::Start(e)|Event::Empty(e)=>match e.local_name().as_ref(){
                b"sheet"=>if let(Some(name),Some(id))=(attr(&e,b"name",&rd),attr(&e,b"r:id",&rd)){sheets.push((name,id))},
                b"workbookPr"=>meta.date1904=matches!(attr(&e,b"date1904",&rd).as_deref(),Some("1"|"true")),
                _=>{}
            },Event::Eof=>break,_=>{}
        }}
        let mut targets=HashMap::new();let mut rd=Reader::from_str(&rel);
        loop{match rd.read_event().map_err(Error::internal)?{
            Event::Start(e)|Event::Empty(e) if e.local_name().as_ref()==b"Relationship"=>if let(Some(id),Some(target))=(attr(&e,b"Id",&rd),attr(&e,b"Target",&rd)){if attr(&e,b"TargetMode",&rd).as_deref()!=Some("External"){targets.insert(id,resolve_target(&target)?);}},
            Event::Eof=>break,_=>{}
        }}
        let mut masks=HashMap::new();let mut xf=vec![];let mut in_xfs=false;
        if z.index_for_name("xl/styles.xml").is_some(){let styles=xml(&mut z,"xl/styles.xml")?;let mut rd=Reader::from_str(&styles);
            loop{match rd.read_event().map_err(Error::internal)?{
                Event::Start(e)|Event::Empty(e)=>match e.local_name().as_ref(){
                    b"numFmt"=>if let(Some(id),Some(f))=(attr(&e,b"numFmtId",&rd),attr(&e,b"formatCode",&rd)){if f.len()<=80&&f.bytes().all(|c|c==b'0')&&!f.is_empty(){masks.insert(id,f.len());}},
                    b"cellXfs"=>in_xfs=true,
                    b"xf" if in_xfs=>xf.push(attr(&e,b"numFmtId",&rd).unwrap_or_default()),_=>{}
                },Event::End(e) if e.local_name().as_ref()==b"cellXfs"=>in_xfs=false,Event::Eof=>break,_=>{}
            }}
        }
        for(name,id)in sheets{let target=targets.get(&id).ok_or_else(||Error::bad("Không tìm thấy trang tính"))?;
            let content=xml(&mut z,target)?;let mut rd=Reader::from_str(&content);let mut map=HashMap::new();let mut texts=HashMap::new();let mut text_cell=None;let mut in_value=false;let mut raw_text=String::new();let(mut min_r,mut min_c,mut max_r,mut max_c)=(usize::MAX,usize::MAX,0usize,0usize);
            loop{match rd.read_event().map_err(Error::internal)?{
                Event::Start(e)|Event::Empty(e) if e.local_name().as_ref()==b"c"=>{
                    text_cell=None;in_value=false;raw_text.clear();
                    if let Some((r,c))=attr(&e,b"r",&rd).and_then(|v|coord(&v)){
                        if attr(&e,b"t",&rd).as_deref()==Some("str"){text_cell=Some((r,c));}
                        min_r=min_r.min(r);min_c=min_c.min(c);max_r=max_r.max(r);max_c=max_c.max(c);
                        if max_r.saturating_sub(min_r)>150080||max_c.saturating_sub(min_c)>1000||(max_r-min_r+1).saturating_mul(max_c-min_c+1)>12_000_000{return Err(Error::new(413,"Phạm vi ô Excel quá lớn; hãy xóa các dòng/cột trống hoặc chia báo cáo."))}
                        if let Some(w)=attr(&e,b"s",&rd).and_then(|v|v.parse::<usize>().ok()).and_then(|i|xf.get(i)).and_then(|id|masks.get(id)){map.insert((r,c),*w);}
                    }
                },
                Event::Start(e) if e.local_name().as_ref()==b"v"&&text_cell.is_some()=>in_value=true,
                Event::Text(t) if in_value=>raw_text.push_str(&t.unescape().map_err(Error::internal)?),
                Event::End(e) if e.local_name().as_ref()==b"v"=>in_value=false,
                Event::End(e) if e.local_name().as_ref()==b"c"=>{if let Some(pos)=text_cell.take(){texts.insert(pos,Data::String(std::mem::take(&mut raw_text)));}in_value=false;},
                Event::Eof=>break,_=>{}
            }}
            meta.texts.insert(name.clone(),texts);meta.formats.insert(name,map);
        }Ok(meta)
    }
}
#[cfg(test)]mod tests{use super::*;#[test]fn coords(){assert_eq!(coord("A1"),Some((0,0)));assert_eq!(coord("AA19"),Some((18,26)));assert_eq!(coord("AA0"),None);}}
