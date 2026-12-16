use std::{env, fs, io, path::{Path, PathBuf}, process::Command};

fn main() -> io::Result<()> {
    println!("cargo:rerun-if-changed=public/app.ico");
    println!("cargo:rerun-if-env-changed=RC");
    println!("cargo:rerun-if-env-changed=WindowsSdkDir");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return Ok(());
    }

    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
    let script = out.join("warehouse.rc");
    let resource = out.join("warehouse.res");
    let version = env!("CARGO_PKG_VERSION");
    let major = env!("CARGO_PKG_VERSION_MAJOR");
    let minor = env!("CARGO_PKG_VERSION_MINOR");
    let patch = env!("CARGO_PKG_VERSION_PATCH");

    fs::write(&script, format!(r#"
#pragma code_page(65001)
LANGUAGE 9, 1
101 ICON "public/app.ico"
1 VERSIONINFO
FILEVERSION {major},{minor},{patch},0
PRODUCTVERSION {major},{minor},{patch},0
FILEFLAGSMASK 0x3fL
FILEFLAGS 0
FILEOS 0x40004L
FILETYPE 1
FILESUBTYPE 0
BEGIN
    BLOCK "StringFileInfo"
    BEGIN
        BLOCK "040904B0"
        BEGIN
            VALUE "CompanyName", "BNT Works\0"
            VALUE "FileDescription", "Trung tâm Vật tư\0"
            VALUE "FileVersion", "{version}\0"
            VALUE "ProductName", "Trung tâm Vật tư\0"
            VALUE "ProductVersion", "{version}\0"
            VALUE "OriginalFilename", "TrungTamVatTu.exe\0"
        END
    END
    BLOCK "VarFileInfo"
    BEGIN
        VALUE "Translation", 0x0409, 1200
    END
END
"#))?;

    let rc = find_rc().ok_or_else(|| {
        io::Error::new(io::ErrorKind::NotFound, "Cần Windows SDK có rc.exe để nhúng biểu tượng và tên nhà phát hành.")
    })?;
    let status = Command::new(rc).args(["/nologo", "/fo"])
        .arg(&resource).arg(&script)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .status()?;
    if !status.success() {
        return Err(io::Error::other("rc.exe không biên dịch được tài nguyên ứng dụng."));
    }
    println!("cargo:rustc-link-arg-bin=lx02-server={}", resource.display());
    Ok(())
}

fn find_rc() -> Option<PathBuf> {
    if let Some(rc) = env::var_os("RC") {
        return Some(PathBuf::from(rc));
    }
    if let Some(path) = env::var_os("PATH") {
        if let Some(candidate) = env::split_paths(&path).map(|dir| dir.join("rc.exe")).find(|path| path.is_file()) {
            return Some(candidate);
        }
    }
    let sdk = env::var_os("WindowsSdkDir").map(PathBuf::from).or_else(|| {
        Some(PathBuf::from(env::var_os("ProgramFiles(x86)")?).join("Windows Kits").join("10"))
    })?;
    let host = match env::var("HOST").ok()?.split('-').next()? {
        "aarch64" => "arm64",
        "i686" => "x86",
        _ => "x64",
    };
    newest_sdk_rc(&sdk.join("bin"), host)
}

fn newest_sdk_rc(bin: &Path, host: &str) -> Option<PathBuf> {
    fs::read_dir(bin).ok()?.flatten()
        .map(|entry| entry.path().join(host).join("rc.exe"))
        .filter(|path| path.is_file()).max()
}
