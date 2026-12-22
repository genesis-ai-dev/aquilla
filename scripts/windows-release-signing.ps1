# Only run on an ephemeral Windows release runner, after unsigned smoke tests.
$ErrorActionPreference = "Stop"
if ($env:RUNNER_OS -ne "Windows" -or $env:GITHUB_ACTIONS -ne "true") { throw "Expected a Windows Actions runner" }
if ($env:EXPECTED_SIGNER -notmatch '^[0-9a-f]{40}$' -or
    !$env:WINDOWS_CERTIFICATE -or !$env:WINDOWS_CERTIFICATE_PASSWORD) {
  throw "A Windows signing certificate, password and expected signer thumbprint are required"
}
$pfx = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString() + ".pfx")
try {
  [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERTIFICATE))
  $password = ConvertTo-SecureString $env:WINDOWS_CERTIFICATE_PASSWORD -AsPlainText -Force
  $certs = Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password $password
  $signer = @($certs | Where-Object { $_.HasPrivateKey -and $_.Thumbprint -eq $env:EXPECTED_SIGNER })
  if ($signer.Count -ne 1 -or $signer[0].NotBefore -gt (Get-Date) -or $signer[0].NotAfter -le (Get-Date)) {
    throw "Missing, expired or unexpected Windows signing identity"
  }
  $config = Get-Content src-tauri/tauri.release.conf.json -Raw | ConvertFrom-Json -AsHashtable
  $config.bundle.windows = @{
    certificateThumbprint = $signer[0].Thumbprint
    digestAlgorithm = "sha256"
    timestampUrl = "http://timestamp.digicert.com"
    tsp = $true
  }
  $config | ConvertTo-Json -Depth 16 | Set-Content src-tauri/tauri.release.conf.json -Encoding utf8NoBOM
} finally {
  Remove-Item -LiteralPath $pfx -ErrorAction SilentlyContinue
}
