// Only exact SAP basenames from the server's configured photo directory are exposed.
use crate::common::*;
use axum::{http::header, response::{IntoResponse, Response}, Json};
use rusqlite::Connection;
use serde_json::json;
use std::{collections::HashMap, fs, io::Read, path::{Path, PathBuf}, sync::Mutex, time::Instant};

const LIMIT: u64 = 16 * 1024 * 1024;
struct Index {
    root: PathBuf,
    loaded: Instant,
    names: HashMap<String, Vec<(u32, String)>>,
}
static INDEX: Mutex<Option<Index>> = Mutex::new(None);

fn parse(name: &str) -> Option<(&str, u32)> {
    let (stem, ext) = name.rsplit_once('.')?;
    if !ext.eq_ignore_ascii_case("jpg") && !ext.eq_ignore_ascii_case("jpeg") { return None; }
    let (sap, number) = stem.rsplit_once('_')?;
    if sap.is_empty() || number.len()<2 || !number.bytes().all(|b| b.is_ascii_digit()) { return None; }
    number.parse().ok().filter(|n| *n>0).map(|n| (sap,n))
}

fn unavailable() -> Error { Error::new(503,"Không đọc được thư mục ảnh trên máy chính.") }
fn files(root: &Path, sap: &str) -> Result<Vec<String>> {
    let mut cache = INDEX.lock().map_err(|_| unavailable())?;
    if !matches!(&*cache, Some(i) if i.root==root && i.loaded.elapsed().as_secs()<30) {
        let mut names=HashMap::<String,Vec<(u32,String)>>::new();
        let entries=match fs::read_dir(root) {
            Ok(entries)=>entries,
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(vec![]),
            Err(_)=>return Err(unavailable()),
        };
        for entry in entries {
            let entry=entry.map_err(|_|unavailable())?;
            let Ok(name)=entry.file_name().into_string() else {continue};
            if let Some((key,n))=parse(&name) {
                if !entry.file_type().is_ok_and(|t|t.is_file()) {continue}
                names.entry(key.to_string()).or_default().push((n,name));
            }
        }
        for photos in names.values_mut() { photos.sort_unstable(); }
        *cache=Some(Index{root:root.to_owned(),loaded:Instant::now(),names});
    }
    Ok(cache.as_ref().and_then(|i|i.names.get(sap)).into_iter().flatten().map(|(_,name)|name.clone()).collect())
}

// Keep only reduced images in memory. The caller must pass the Bin check on every hit.
type ThumbKey=(PathBuf,std::time::SystemTime,u64);
static THUMBS: Mutex<Option<HashMap<ThumbKey,Vec<u8>>>>=Mutex::new(None);
fn thumbnail(bytes:&[u8])->Result<Vec<u8>>{
    let invalid=||Error::bad("Không đọc được ảnh thu nhỏ.");
    let mut decoder=jpeg_decoder::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_max_decoding_buffer_size(32*1024*1024);
    decoder.scale(192,128).map_err(|_|invalid())?;
    let pixels=decoder.decode().map_err(|_|invalid())?;
    let info=decoder.info().ok_or_else(invalid)?;
    let (channels,color)=match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24=>(3,jpeg_encoder::ColorType::Rgb),
        jpeg_decoder::PixelFormat::L8=>(1,jpeg_encoder::ColorType::Luma),
        _=>return Err(invalid()),
    };
    let (w,h)=(info.width as usize,info.height as usize);
    let step=w.div_ceil(224).max(h.div_ceil(160)).max(1);
    let mut small=Vec::new();
    for y in (0..h).step_by(step){
        for x in (0..w).step_by(step){
            let pos=(y*w+x)*channels;
            small.extend_from_slice(&pixels[pos..pos+channels]);
        }
    }
    let mut out=Vec::new();
    jpeg_encoder::Encoder::new(&mut out,80).encode(&small,w.div_ceil(step) as u16,h.div_ceil(step) as u16,color).map_err(|_|invalid())?;
    Ok(out)
}

fn photo_root(db_path:&Path)->Result<(PathBuf,bool)>{
    let home=db_path.parent().unwrap_or(Path::new("."));
    match fs::read_to_string(home.join("photo-folder.txt")){
        Ok(s) if Path::new(s.trim()).is_absolute()=>Ok((PathBuf::from(s.trim()),true)),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok((home.join("AnhVatTu"),false)),
        _=>Err(unavailable()),
    }
}

// Only the machine hosting the database may write its config via the local chooser.
pub fn folder_status(db_path:&Path,admin:bool)->Result<serde_json::Value>{
    let (path,custom)=photo_root(db_path)?;
    let readable=fs::read_dir(&path).and_then(|mut files|files.next().transpose()).is_ok();
    let mut status=json!({"readable":readable,"custom":custom});
    if admin {status["path"]=json!(path.to_string_lossy());}
    Ok(status)
}

pub fn serve(db:&Connection, db_path:&Path, query:&Q, scope:&str) -> Result<Response> {
    let sap=q(query,"material");
    let (filter,mut args)=scope_sql(scope,"");
    args.push(json!(sap));
    if sap.is_empty() || one(db,&format!("SELECT 1 FROM stock WHERE {filter} AND material=? LIMIT 1"),&args)?.is_null() {
        return Err(Error::new(404,"Không tìm thấy vật tư."));
    }
    let (root,_)=photo_root(db_path)?;
    let names=files(&root,sap)?;
    let Some(name)=query.get("file") else {return Ok(Json(json!({"photos":names})).into_response())};
    let missing=||Error::new(404,"Không tìm thấy ảnh.");
    if !names.contains(name) {return Err(missing())}
    let path=root.join(name);
    let meta=path.symlink_metadata().map_err(|_|missing())?;
    if !meta.is_file(){return Err(missing())}
    let key=(path.clone(),meta.modified().map_err(|_|missing())?,meta.len());
    let reduced=q(query,"thumb")=="1";
    if reduced {
        if let Some(hit)=THUMBS.lock().map_err(|_|unavailable())?.as_ref().and_then(|m|m.get(&key)).cloned(){
            return Ok(([(header::CONTENT_TYPE,"image/jpeg")],hit).into_response())
        }
    }
    let mut data=Vec::new();
    fs::File::open(path).map_err(|_|missing())?.take(LIMIT+1).read_to_end(&mut data).map_err(|_|unavailable())?;
    if data.len() as u64>LIMIT || !data.starts_with(&[255,216,255]) {return Err(Error::bad("Ảnh JPG không hợp lệ hoặc vượt 16 MB."))}
    if reduced {
        data=thumbnail(&data)?;
        let mut guard=THUMBS.lock().map_err(|_|unavailable())?;
        let map=guard.get_or_insert_with(HashMap::new);
        if map.len()>=512 {map.clear()}
        map.insert(key,data.clone());
    }
    Ok(([(header::CONTENT_TYPE,"image/jpeg")],data).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_is_checked_before_reading_an_image() {
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE stock(material TEXT,bin TEXT); INSERT INTO stock VALUES('0001','A01')").unwrap();
        let query=Q::from([("material".to_string(),"0001".to_string())]);
        let denied=serve(&db,Path::new("test.db"),&query,"B02").unwrap_err();
        assert_eq!(denied.0.as_u16(),404);
    }
    #[test]
    fn exact_names() {
        assert_eq!(parse("001_A_03.JPG"),Some(("001_A",3)));
        for n in ["001.jpg","001_1.jpg","001_00.jpg","001_01.jpg.exe","001_+2.jpg"] {assert_eq!(parse(n),None);}
    }
}
