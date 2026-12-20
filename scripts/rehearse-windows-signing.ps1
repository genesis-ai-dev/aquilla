# Only a disposable, untrusted identity on a hosted runner. Never change
# trusted roots, sign an uploaded artifact or access any release credential.
$ErrorActionPreference = "Stop"
if ($env:RUNNER_OS -ne "Windows" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  throw "Expected an ephemeral hosted Windows runner"
}
$dir = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $dir
$signer = $null
try {
  $signer = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Aquilla disposable CI test" -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1) -KeyExportPolicy NonExportable
  $root = "src-tauri/target/x86_64-pc-windows-msvc/release"
  $installers = @(Get-ChildItem "$root/bundle/nsis/*.exe" -File)
  if ($installers.Count -ne 1) { throw "Expected one NSIS installer" }
  $tool = Get-ChildItem "${env:ProgramFiles(x86)}/Windows Kits/10/bin/*/x64/signtool.exe" |
    Sort-Object FullName -Descending | Select-Object -First 1
  if (!$tool) { throw "Windows SDK SignTool missing" }
  foreach ($source in @("$root/app.exe", $installers[0].FullName)) {
    $file = Copy-Item -LiteralPath $source -Destination $dir -PassThru
    & $tool.FullName sign /sha1 $signer.Thumbprint /fd SHA256 $file.FullName
    if ($LASTEXITCODE -ne 0) { throw "Disposable signing failed" }
    $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($sig.SignerCertificate.Thumbprint -ne $signer.Thumbprint -or $sig.Status -eq "Valid" -or $sig.TimeStamperCertificate) {
      throw "Expected an untrusted, untimestamped test signature with the disposable thumbprint"
    }
    Write-Host "Verified test signer and rejected untrusted status on $($file.Name)"
  }
} finally {
  if ($signer) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($signer.Thumbprint)" -DeleteKey }
  Remove-Item -LiteralPath $dir -Recurse -Force
}
