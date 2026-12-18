# Windows x64, CircleCI cloud only. All test data stays outside the artifact folder.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:CIRCLECI -ne 'true') {
    throw 'Run only in the CircleCI Windows job.'
}
Set-Location (Split-Path $PSScriptRoot -Parent)
$root = (Get-Location).Path
$temp = Join-Path $env:TEMP ("bnt379-" + [guid]::NewGuid().ToString('N'))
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
function Set-ReleaseSignature {
    param([string]$File)
    $thumb = $env:BNT_SIGN_THUMBPRINT
    if (!$thumb) {
        if ($env:BNT_REQUIRE_SIGNATURE -eq '1') { throw 'Missing release certificate' }
        Write-Host 'Unsigned build. Verify the digest with IT before installation.'
        return
    }
    if ($thumb -notmatch '^[a-fA-F0-9]{40}$') { throw 'Invalid certificate thumbprint' }
    $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
        Where-Object { $_.Thumbprint -eq $thumb -and $_.HasPrivateKey } | Select-Object -First 1
    if (!$cert) { throw 'Code signing certificate unavailable' }
    $sig = Set-AuthenticodeSignature -FilePath $File -Certificate $cert -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com'
    $check = Get-AuthenticodeSignature $File
    if ($sig.Status -ne 'Valid' -or $check.Status -ne 'Valid' -or !$check.TimeStamperCertificate -or $check.SignerCertificate.Thumbprint -ne $thumb) {
        throw 'Release signature verification failed'
    }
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
    $url = 'https://static.rust-lang.org/rustup/archive/1.29.3/x86_64-pc-windows-msvc/rustup-init.exe'
    $sha = '38027d51d69a5d05493627a0634dbea52d6cd793c8f072d2373d3f4163eec7db'
    $setup = Join-Path $temp 'rustup-init.exe'
    Get-VerifiedDownload $url $setup $sha
    Invoke-Checked $setup @('-y','--profile','minimal','--default-host','x86_64-pc-windows-msvc','--default-toolchain','none')
}
$env:RUSTUP_TOOLCHAIN = '1.100.1-x86_64-pc-windows-msvc'
Invoke-Checked rustup.exe @('toolchain','install',$env:RUSTUP_TOOLCHAIN,'--profile','minimal','--no-self-update')
Invoke-Checked rustc.exe @('-Vv')
if (!(Get-Command perl.exe -ErrorAction SilentlyContinue) -or !(perl.exe -MIPC::Cmd -e 'print 1')) {
    Invoke-Checked choco.exe @('install','strawberryperl','--version=5.40.2.1','-y','--no-progress')
}
Invoke-Checked perl.exe @('-MIPC::Cmd','-e','exit')
# Use exactly the SDK whose Windows self-contained runtime was tested.
if (!(Get-Command dotnet.exe -ErrorAction SilentlyContinue) -or (dotnet.exe --version) -ne '8.0.428') {
    $sdk = Join-Path $temp 'dotnet'
    $archive = Join-Path $temp 'dotnet.zip'
    Invoke-WebRequest 'https://dotnetcli.blob.core.windows.net/dotnet/Sdk/8.0.428/dotnet-sdk-8.0.428-win-x64.zip' -UseBasicParsing -OutFile $archive
    if ((Get-FileHash $archive -Algorithm SHA512).Hash -ne 'cce1dc5cfb2c5b73ddd9d3658f6009deb85be3a58dbec44a6dfe3910bb32b044ad2fc6bb28c77aded70c73270a204d207fe790dcb82ffca6c7b42c1335b51c21') {
        throw 'SDK checksum mismatch'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive,$sdk)
    $env:DOTNET_ROOT = $sdk
    $env:Path = "$sdk;$env:Path"
}
if ((dotnet.exe --version) -ne '8.0.428') { throw 'Unexpected .NET SDK' }
Invoke-Checked dotnet.exe @('--list-sdks')

if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or (node.exe -v) -ne 'v22.24.0') {
    $name = 'node-v22.24.0-win-x64.zip'
    $zip = Join-Path $temp $name
    Get-VerifiedDownload "https://nodejs.org/dist/v22.24.0/$name" $zip '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366'
    Expand-Archive -LiteralPath $zip -DestinationPath $temp
    $env:Path = (Join-Path $temp ([IO.Path]::GetFileNameWithoutExtension($name))) + ';' + $env:Path
}
if ((node.exe -v) -ne 'v22.24.0') { throw 'Unexpected Node version' }
Invoke-Checked node.exe @('-v')
Invoke-Checked npm.cmd @('ci','--include=dev','--no-audit','--no-fund')
Invoke-Checked npm.cmd @('run','check')
Invoke-Checked cargo.exe @('test','--release','--locked')
Invoke-Checked cargo.exe @('build','--release','--locked')
$env:RUST_SERVER_BIN = (Resolve-Path 'target\release\lx02-server.exe').Path
Set-ReleaseSignature $env:RUST_SERVER_BIN
Invoke-Checked node.exe @('--test','test/api.test.js')

$dist = Join-Path $temp 'publish'
Invoke-Checked dotnet.exe @('publish','desktop/TrungTamVatTu.Desktop.csproj','-c','Release','-o',$dist,"-p:ServerExe=$env:RUST_SERVER_BIN")
$exe = Join-Path $dist 'TrungTamVatTu.Desktop.exe'
Set-ReleaseSignature $exe
foreach ($file in @($env:RUST_SERVER_BIN,$exe)) {
    $meta = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    if ($meta.CompanyName -ne 'BNT Works' -or $meta.FileVersion -notmatch '^3\.7\.9(\.|$)') {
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
    $install = Start-Process -WindowStyle Hidden -FilePath $setup -ArgumentList '/silent','/install' -Wait -PassThru
    if ($install.ExitCode -ne 0 -and !(Test-Path "$edge\*\msedgewebview2.exe")) { throw 'WebView2 setup failed' }
}
foreach ($attempt in 1,2,3) {
    $env:INVENTORY_TEST_HOST = if ($attempt -eq 3) { '1' } else { '0' }
    $env:INVENTORY_TEST_HOME = Join-Path $temp ("test-data-" + $env:INVENTORY_TEST_HOST)
    # Attempt 2 reopens only the disposable SQLite database made by attempt 1.
    # A Users metadata rule triggered the old broad-ACL check even without data access.
    if ($attempt -eq 2) {
        $fixture = Join-Path $env:INVENTORY_TEST_HOME 'data.db'
        $users = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545')
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
            $users, [System.Security.AccessControl.FileSystemRights]::ReadAttributes,
            [System.Security.AccessControl.AccessControlType]::Allow)
        $acl = Get-Acl -LiteralPath $fixture
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $fixture -AclObject $acl
        $expectedAcl = (Get-Acl -LiteralPath $fixture).Sddl
    }
    Write-Host "Desktop test $attempt host=$env:INVENTORY_TEST_HOST"
    $proc = Start-Process -WindowStyle Hidden -FilePath $exe -ArgumentList '--smoke-test' -PassThru
    if (!$proc.WaitForExit(180000)) { $proc.Kill(); throw 'Desktop startup timed out' }
    if ($proc.ExitCode -ne 0) {
        Get-Content "$env:INVENTORY_TEST_HOME\startup-error.txt" -ErrorAction SilentlyContinue
        throw "Desktop test failed on attempt $attempt"
    }
    if ($attempt -eq 2 -and (Get-Acl -LiteralPath $fixture).Sddl -ne $expectedAcl) {
        throw 'Opening an existing warehouse changed its database permissions.'
    }
    if (!(Test-Path "$env:INVENTORY_TEST_HOME\data.db")) { throw 'Missing test database' }
}
# Publish the executable, checksum and operator guide after all tests pass.
$release = Join-Path $root 'release'
New-Item -ItemType Directory -Path $release | Out-Null
Copy-Item -LiteralPath $exe -Destination $release
Copy-Item -LiteralPath RECOVERY-377.md -Destination $release
Copy-Item -LiteralPath docs/HUONG-DAN-377.md -Destination $release
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
"$hash  TrungTamVatTu.Desktop.exe" | Set-Content -Path "$release\SHA256.txt" -Encoding ASCII
Write-Host "BNT Works Desktop v3.7.9 x64 SHA256 $hash"
