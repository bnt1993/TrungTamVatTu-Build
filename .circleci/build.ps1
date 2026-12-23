# Windows x64, CircleCI cloud only. All test data stays outside the artifact folder.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:CIRCLECI -ne 'true') {
    throw 'Run only in the CircleCI Windows job.'
}
Set-Location (Split-Path $PSScriptRoot -Parent)
$root = (Get-Location).Path
$temp = Join-Path $env:TEMP ("bnt400-" + [guid]::NewGuid().ToString('N'))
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
    # Pull request builds are for testing only and are never signed.
    if ($env:CIRCLE_BRANCH -ne 'main') { Write-Host 'Test build. Not signed.'; return }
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
# Use exactly this SDK. The checksum comes from Microsoft's release metadata and
# the SDK must also carry a valid Microsoft signature.
$sdkVersion = '10.0.405'
if (!(Get-Command dotnet.exe -ErrorAction SilentlyContinue) -or (dotnet.exe --version) -ne $sdkVersion) {
    $sdk = Join-Path $temp 'dotnet'
    $archive = Join-Path $temp 'dotnet.zip'
    $index = Join-Path $temp 'dotnet-releases.json'
    Invoke-WebRequest 'https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json' -UseBasicParsing -OutFile $index
    $entry = (Get-Content $index -Raw | ConvertFrom-Json).releases | ForEach-Object { $_.sdks } |
        Where-Object { $_.version -eq $sdkVersion } | ForEach-Object { $_.files } |
        Where-Object { $_.name -eq 'dotnet-sdk-win-x64.zip' } | Select-Object -First 1
    if (!$entry -or $entry.hash -notmatch '^[0-9a-fA-F]{128}$') { throw 'Missing SDK checksum' }
    Invoke-WebRequest "https://builds.dotnet.microsoft.com/dotnet/Sdk/$sdkVersion/dotnet-sdk-$sdkVersion-win-x64.zip" -UseBasicParsing -OutFile $archive
    if ((Get-FileHash $archive -Algorithm SHA512).Hash -ne $entry.hash) { throw 'SDK checksum mismatch' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive,$sdk)
    $signed = Get-AuthenticodeSignature (Join-Path $sdk 'dotnet.exe')
    if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.Subject -notmatch 'Microsoft Corporation|\.NET') {
        throw 'Invalid SDK signature'
    }
    $env:DOTNET_ROOT = $sdk
    $env:Path = "$sdk;$env:Path"
}
if ((dotnet.exe --version) -ne $sdkVersion) { throw 'Unexpected .NET SDK' }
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
    if ($meta.CompanyName -ne 'BNT Works' -or $meta.FileVersion -notmatch '^4\.0\.0(\.|$)') {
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
Write-Host "BNT Works Desktop v4.0.0 x64 SHA256 $hash"
