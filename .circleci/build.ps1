# Windows x64, CircleCI cloud only. All test data stays outside the artifact folder.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:CIRCLECI -ne 'true') {
    throw 'Run only in the CircleCI Windows job.'
}
Set-Location (Split-Path $PSScriptRoot -Parent)
$root = (Get-Location).Path
$temp = Join-Path $env:TEMP ("bnt375-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Invoke-Checked {
    param([string]$Command, [string[]]$Arguments)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE" }
}
function Get-VerifiedDownload {
    param([string]$Url, [string]$Output, [string]$Hash)
    if ($Hash -notmatch '^[0-9a-fA-F]{64}$') { throw 'Invalid upstream checksum' }
    Invoke-WebRequest -Uri $Url -UseBasicParsing -OutFile $Output
    if ((Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash -ne $Hash) {
        throw "Unexpected hash for $Output"
    }
}
function Get-WebText {
    # Invoke-WebRequest .Content can be [Byte[]] when the server omits a text
    # content-type (e.g. application/octet-stream for .sha256 files).  Decode
    # to a string so callers never have to handle both types.
    param([string]$Url)
    $r = Invoke-WebRequest $Url -UseBasicParsing
    if ($r.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($r.Content) } else { $r.Content }
}
Write-Host 'Checking source files'
$manifest = Get-Content .circleci/source.json -Raw | ConvertFrom-Json
foreach ($file in $manifest.files.PSObject.Properties) {
    $hash = (Get-FileHash -LiteralPath $file.Name -Algorithm SHA256).Hash
    if ($hash -ne $file.Value) { throw "Source mismatch in $($file.Name)" }
}
Write-Host "Source snapshot $($manifest.revision)"
$env:Path = "$env:USERPROFILE\.cargo\bin;C:\Strawberry\perl\bin;$env:Path"
if (!(Get-Command rustup.exe -ErrorAction SilentlyContinue)) {
    $url = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe'
    $sha = ((Get-WebText "$url.sha256").Trim() -split '\s+')[0]
    $setup = Join-Path $temp 'rustup-init.exe'
    Get-VerifiedDownload $url $setup $sha
    Invoke-Checked $setup @('-y','--profile','minimal','--default-host','x86_64-pc-windows-msvc','--default-toolchain','none')
}
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-msvc'
Invoke-Checked rustup.exe @('toolchain','install',$env:RUSTUP_TOOLCHAIN,'--profile','minimal','--no-self-update')
Invoke-Checked rustc.exe @('-Vv')
if (!(Get-Command perl.exe -ErrorAction SilentlyContinue) -or !(perl.exe -MIPC::Cmd -e 'print 1')) {
    Invoke-Checked choco.exe @('install','strawberryperl','-y','--no-progress')
}
Invoke-Checked perl.exe @('-MIPC::Cmd','-e','exit')
if (!(Get-Command dotnet.exe -ErrorAction SilentlyContinue) -or !(dotnet.exe --list-sdks | Where-Object { $_ -match '^8\.' })) {
    Invoke-Checked choco.exe @('install','dotnet-8.0-sdk','-y','--no-progress')
}
$env:Path = "$env:ProgramFiles\dotnet;$env:Path"
Invoke-Checked dotnet.exe @('--list-sdks')

# Use the Node 22 ABI supported by the locked better-sqlite3 package.
if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or (node.exe -v) -notmatch '^v22\.') {
    $base = 'https://nodejs.org/dist/latest-v22.x'
    $sums = Get-WebText "$base/SHASUMS256.txt"
    $match = [regex]::Match($sums,'(?m)^([a-f0-9]{64})\s+(node-v22\.\d+\.\d+-win-x64\.zip)\s*$')
    if (!$match.Success) { throw 'No checksum listing for Node 22 x64' }
    $name = $match.Groups[2].Value
    $zip = Join-Path $temp $name
    Get-VerifiedDownload "$base/$name" $zip $match.Groups[1].Value
    Expand-Archive -LiteralPath $zip -DestinationPath $temp
    $env:Path = (Join-Path $temp ([IO.Path]::GetFileNameWithoutExtension($name))) + ';' + $env:Path
}
Invoke-Checked node.exe @('-v')
Invoke-Checked npm.cmd @('ci','--no-audit','--no-fund')
Invoke-Checked npm.cmd @('run','check')
Invoke-Checked cargo.exe @('test','--release','--locked')
Invoke-Checked cargo.exe @('build','--release','--locked')
$env:RUST_SERVER_BIN = (Resolve-Path 'target\release\lx02-server.exe').Path
Invoke-Checked node.exe @('--test','test/api.test.js')

$dist = Join-Path $temp 'publish'
Invoke-Checked dotnet.exe @('publish','desktop/TrungTamVatTu.Desktop.csproj','-c','Release','-o',$dist,"-p:ServerExe=$env:RUST_SERVER_BIN")
$exe = Join-Path $dist 'TrungTamVatTu.Desktop.exe'
foreach ($file in @($env:RUST_SERVER_BIN,$exe)) {
    $meta = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    if ($meta.CompanyName -ne 'BNT Works' -or $meta.FileVersion -notmatch '^3\.7\.5(\.|$)') {
        throw "Invalid publisher or version in $file"
    }
}
$edge = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application"
if (!(Test-Path "$edge\*\msedgewebview2.exe")) {
    $setup = Join-Path $temp 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setup
    $sig = Get-AuthenticodeSignature $setup
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
        throw 'Invalid WebView2 installer signature'
    }
    $install = Start-Process -FilePath $setup -ArgumentList '/silent','/install' -Wait -PassThru
    if ($install.ExitCode -ne 0 -and !(Test-Path "$edge\*\msedgewebview2.exe")) { throw 'WebView2 setup failed' }
}
$env:INVENTORY_TEST_HOME = Join-Path $temp 'test-data'
$env:INVENTORY_TEST_HOST = '0'
foreach ($attempt in 1,2) {
    $proc = Start-Process -FilePath $exe -ArgumentList '--smoke-test' -PassThru
    if (!$proc.WaitForExit(180000)) { $proc.Kill(); throw 'Desktop startup timed out' }
    if ($proc.ExitCode -ne 0) {
        Get-Content "$env:INVENTORY_TEST_HOME\startup-error.txt" -ErrorAction SilentlyContinue
        throw "Desktop test failed on attempt $attempt"
    }
    if (!(Test-Path "$env:INVENTORY_TEST_HOME\data.db")) { throw 'Missing test database' }
}
# Publish the executable, checksum and operator guide after all tests pass.
$release = Join-Path $root 'release'
New-Item -ItemType Directory -Path $release | Out-Null
Copy-Item -LiteralPath $exe -Destination $release
Copy-Item -LiteralPath RECOVERY-374.md -Destination $release
Copy-Item -LiteralPath docs/Huong-dan-User-Trung-Tam-Vat-Tu-V3.7.2.pdf -Destination $release
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
"$hash  TrungTamVatTu.Desktop.exe" | Set-Content -Path "$release\SHA256.txt" -Encoding ASCII
Write-Host "BNT Works Desktop v3.7.5 x64 SHA256 $hash"
