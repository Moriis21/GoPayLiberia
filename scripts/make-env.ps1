# Creates the .env settings file for a local GoPay Liberia demo.
# It copies .env.example and fills in fresh random secrets for this computer only.
# Run by "Setup GoPay.cmd". Never share or commit the .env file it creates.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$example = Join-Path $root '.env.example'
$target = Join-Path $root '.env'

if (Test-Path $target) {
  Write-Host '.env already exists. Keeping it.'
  exit 0
}

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
function New-RandomText([int]$length, [string]$alphabet) {
  $bytes = New-Object byte[] $length
  $rng.GetBytes($bytes)
  $chars = foreach ($b in $bytes) { $alphabet[$b % $alphabet.Length] }
  return (-join $chars)
}

$hex = '0123456789abcdef'
$friendly = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'

$jwtSecret = New-RandomText 64 $hex
$demoPassword = New-RandomText 12 $friendly
$dbPassword = New-RandomText 24 $friendly

$lines = Get-Content -Path $example
$out = foreach ($line in $lines) {
  if ($line -eq 'JWT_SECRET=') { "JWT_SECRET=$jwtSecret" }
  elseif ($line -eq 'DEMO_PASSWORD=') { "DEMO_PASSWORD=$demoPassword" }
  else { $line }
}
$out += ''
$out += '# Database password for the local Docker database (created by Setup GoPay.cmd)'
$out += "POSTGRES_PASSWORD=$dbPassword"

# Write without a byte order mark so Docker and Node read the first line correctly
$utf8 = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($target, (($out -join "`r`n") + "`r`n"), $utf8)

Write-Host 'Created .env with new secrets for this computer.'
