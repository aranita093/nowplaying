param(
  [Parameter(Mandatory = $true)][string]$PackagePath,
  [Parameter(Mandatory = $true)][string]$CertificatePath
)

$ErrorActionPreference = 'Stop'

try {
  if (-not (Test-Path -LiteralPath $PackagePath)) {
    throw "No se encontró el paquete MSIX: $PackagePath"
  }
  if (-not (Test-Path -LiteralPath $CertificatePath)) {
    throw "No se encontró el certificado de prueba: $CertificatePath"
  }

  $certificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertificatePath)
  $store = New-Object System.Security.Cryptography.X509Certificates.X509Store('TrustedPeople', 'LocalMachine')
  $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
  try {
    $alreadyTrusted = $false
    foreach ($existing in $store.Certificates) {
      if ($existing.Thumbprint -eq $certificate.Thumbprint) {
        $alreadyTrusted = $true
        break
      }
    }
    if (-not $alreadyTrusted) {
      $store.Add($certificate)
    }
  }
  finally {
    $store.Close()
  }

  Add-AppxPackage -Path $PackagePath -ForceUpdateFromAnyVersion -ErrorAction Stop
  Write-Host 'NowPlaying MSIX instalado correctamente.'
  exit 0
}
catch {
  Write-Error $_
  exit 1
}
