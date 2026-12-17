use crate::common::{Error, Result};

pub fn check(buf: &[u8]) -> Result<()> {
    decide(scan(buf), std::env::var("BNT_REQUIRE_AMSI").as_deref() == Ok("1"))
}

fn decide(result: Option<u32>, required: bool) -> Result<()> {
    match result {
        Some(0x4000..=0x4fff | 0x8000..) => Err(Error::bad("Hệ thống bảo mật đã chặn tệp này.")),
        None if required => Err(Error::new(503, "Không quét được tệp. Hãy kiểm tra dịch vụ chống mã độc trên máy chính.")),
        _ => Ok(()),
    }
}

#[cfg(not(windows))]
fn scan(_: &[u8]) -> Option<u32> { None }

#[cfg(windows)]
fn scan(buf: &[u8]) -> Option<u32> {
    use std::{ffi::c_void, ptr::null_mut};
    #[link(name = "amsi")]
    extern "system" {
        fn AmsiInitialize(app: *const u16, ctx: *mut *mut c_void) -> i32;
        fn AmsiScanBuffer(ctx: *mut c_void, buf: *const u8, len: u32, name: *const u16,
                          session: *mut c_void, result: *mut u32) -> i32;
        fn AmsiUninitialize(ctx: *mut c_void);
    }
    let len = u32::try_from(buf.len()).ok()?;
    let app: Vec<_> = "TrungTamVatTu\0".encode_utf16().collect();
    let name: Vec<_> = if buf.starts_with(b"PK") {"import.xlsx\0"} else {"import.xls\0"}.encode_utf16().collect();
    let mut ctx = null_mut();
    let mut result = 0;
    // All buffers live until the synchronous scan returns. Release each initialized context once.
    unsafe {
        if AmsiInitialize(app.as_ptr(), &mut ctx) < 0 || ctx.is_null() {return None;}
        let status = AmsiScanBuffer(ctx, buf.as_ptr(), len, name.as_ptr(), null_mut(), &mut result);
        AmsiUninitialize(ctx);
        (status >= 0).then_some(result)
    }
}

#[test]
fn scanner_policy() {
    assert!(decide(Some(0), true).is_ok());
    assert!(decide(Some(0x4000), false).is_err());
    assert!(decide(Some(0x8000), false).is_err());
    assert!(decide(None, true).is_err());
    assert!(decide(None, false).is_ok());
}
