// The elevated process can only approve a local request. It never opens the
// database, reads a password, or executes anything from the warehouse folder.
use super::{deny, Approval};
use crate::common::{Error, Result};
use std::{ffi::c_void, io::{self,Write}, path::Path, ptr, time::Duration};
use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::windows::named_pipe::{NamedPipeServer,ServerOptions}};

#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}
#[link(name = "advapi32")]
extern "system" {
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        text: *const u16, revision: u32, output: *mut *mut c_void, size: *mut u32
    ) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(block: *mut c_void) -> *mut c_void;
}

fn create(name: &str) -> io::Result<NamedPipeServer> {
    // OWNER RIGHTS has read-control only. Only an enabled Administrators SID
    // can open a data channel. No remote clients, duplicate instances or inheritance.
    let sddl: Vec<_> = "D:P(A;;RC;;;OW)(A;;GA;;;BA)\0".encode_utf16().collect();
    let mut attrs = SecurityAttributes {
        length: std::mem::size_of::<SecurityAttributes>() as u32,
        descriptor: ptr::null_mut(), inherit: 0,
    };
    // SAFETY: SDDL is terminated. Windows owns the parsed descriptor until
    // LocalFree. CreateNamedPipe copies the descriptor during the call.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(), 1, &mut attrs.descriptor, ptr::null_mut()
        ) == 0 { return Err(io::Error::last_os_error()) }
        let result = ServerOptions::new().first_pipe_instance(true).max_instances(1)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, ptr::addr_of_mut!(attrs).cast());
        LocalFree(attrs.descriptor);
        result
    }
}

pub(super) async fn confirm(path: &Path) -> Result<Approval> {
    let name = format!("BNT.Admin.{}", hex::encode(rand::random::<[u8;24]>()));
    let mut pipe = create(&format!(r"\\.\pipe\{name}"))?;
    let full = path.canonicalize()?;
    let display = full.to_str().ok_or_else(deny)?;
    let display = display.strip_prefix(r"\\?\").unwrap_or(display);
    if display.starts_with(r"\\") || display.starts_with("UNC\\") ||
        display.chars().any(char::is_control) { return Err(deny()) }
    let question = format!("{display}\n");
    println!("APPROVE {name}");
    io::stdout().flush()?;
    tokio::time::timeout(Duration::from_secs(180), async {
        pipe.connect().await?;
        pipe.write_all(question.as_bytes()).await?;
        let len = pipe.read_u16_le().await? as usize;
        if !(1..=512).contains(&len) {return Err(deny())}
        let mut answer = vec![0;len];
        pipe.read_exact(&mut answer).await?;
        let actor = String::from_utf8(answer).map_err(|_|deny())?;
        if actor.chars().any(char::is_control) {return Err(deny())}
        pipe.write_all(&[1]).await?;
        Ok(Approval(actor))
    }).await.map_err(|_|Error::bad("Quá 3 phút chờ IT xác nhận. Chưa thay đổi dữ liệu."))?
}

#[cfg(test)]
#[tokio::test]
async fn protected_pipe_can_be_created() {
    let name=format!(r"\\.\pipe\BNT.Test.{}",rand::random::<u64>());
    let _pipe = create(&name).unwrap();
    assert!(create(&name).is_err());
}
