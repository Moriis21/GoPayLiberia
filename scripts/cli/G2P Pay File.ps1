<#
  GoPay Liberia: pay a G2P payment file from the command line (live or practice).
  Same rules as the portal: the maker uploads and submits, the checker approves, every row is validated first.

  Example (from the repository folder):
    powershell -ep Bypass -File ".\scripts\cli\G2P Pay File.ps1" -File ".\data\demo\Live Demo Test Payroll.csv" -Programme "Test Payroll"
#>
param(
  [Parameter(Mandatory = $true)][string]$File,
  [string]$Programme = "Test Payroll",
  [string]$Period = (Get-Date -Format "yyyy-MM"),
  [string]$BaseUrl = "http://localhost:3000",
  [string]$Maker = "mof.maker",
  [string]$Checker = "mof.checker"
)
$ErrorActionPreference = "Stop"
$Headers = @{}

function Call-Api([string]$Method, [string]$Path, $Body, [string]$Token) {
  $h = $Headers.Clone()
  if ($Token) { $h["Authorization"] = "Bearer $Token" }
  try {
    if ($null -ne $Body) {
      $json = $Body | ConvertTo-Json -Depth 10
      $r = Invoke-RestMethod -Method $Method -Uri ($BaseUrl + $Path) -Headers $h -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($json))
    } else {
      $r = Invoke-RestMethod -Method $Method -Uri ($BaseUrl + $Path) -Headers $h
    }
    # Windows PowerShell 5 returns a JSON list as one object: unroll it so each item is separate.
    if ($r -is [System.Array]) { foreach ($item in $r) { $item } } else { $r }
    return
  } catch {
    $msg = $_.ErrorDetails.Message
    if (-not $msg) { $msg = $_.Exception.Message }
    throw "GoPay answered: $msg"
  }
}
function Login([string]$User, [string]$Password) {
  $r = Call-Api "POST" "/api/auth/login" @{ username = $User; password = $Password } $null
  return $r.token
}

# 1. Read the file and work out the control totals
if (-not (Test-Path $File)) { throw "File not found: $File" }
$rows = @(Import-Csv -Path $File)
if ($rows.Count -eq 0) { throw "The file has no payment rows." }
$totals = @{}
foreach ($r in $rows) {
  $cur = ("" + $r.currency).Trim().ToUpper()
  [decimal]$amt = 0
  if ([decimal]::TryParse(("" + $r.amount), [System.Globalization.NumberStyles]::Number, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$amt)) {
    if (-not $totals.ContainsKey($cur)) { $totals[$cur] = [decimal]0 }
    $totals[$cur] += [decimal]$amt
  }
}
$controlTotals = @{}
foreach ($k in $totals.Keys) { $controlTotals[$k] = $totals[$k].ToString("0.00", [System.Globalization.CultureInfo]::InvariantCulture) }

$null = Call-Api "GET" "/api/public/config" $null $null
Write-Host ""
Write-Host "GoPay Liberia G2P payment from file" -ForegroundColor Cyan
Write-Host "  App:        $BaseUrl"
Write-Host "  File:       $File"
Write-Host "  Programme:  $Programme   Period: $Period"
Write-Host ("  Rows:       " + $rows.Count)
foreach ($k in $controlTotals.Keys) { Write-Host ("  Total:      $k " + $controlTotals[$k]) }
Write-Host ""

$sec = Read-Host "Password for $Maker and $Checker" -AsSecureString
$pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))

# 2. Maker uploads (validated straight away)
$tm = Login $Maker $pw
$records = @()
foreach ($r in $rows) {
  $records += @{ row_no = "" + $r.row_no; beneficiary_name = "" + $r.beneficiary_name; beneficiary_id = "" + $r.beneficiary_id;
    id_type = "" + $r.id_type; id_value = "" + $r.id_value; payee_dfsp_id = "" + $r.payee_dfsp_id;
    amount = "" + $r.amount; currency = "" + $r.currency; description = "" + $r.description }
}
$batch = Call-Api "POST" "/api/g2p/api/batches" @{ programme = $Programme; period = $Period; controlCount = $rows.Count; controlTotals = $controlTotals; records = $records } $tm
Write-Host ("Batch #" + $batch.id + " created. Status: " + $batch.status) -ForegroundColor Yellow

$recs = @(Call-Api "GET" ("/api/g2p/batches/" + $batch.id + "/records") $null $tm)
$recs | Select-Object row_no, beneficiary_name, id_value, payee_dfsp_id, amount, currency, status, @{ n = "errors"; e = { (@($_.validation_errors) -join "; ") } } | Format-Table -AutoSize -Wrap | Out-String | Write-Host

if ($batch.status -ne "VALIDATED") {
  Write-Host "The batch has validation errors (see the rows above). Nothing was sent. Fix the file and run again." -ForegroundColor Red
  exit 1
}

# 3. Confirm before any money moves
Write-Host "This will SUBMIT and APPROVE the batch and PAY every row through the switch." -ForegroundColor Red
$ok = Read-Host "Type YES to continue"
if ($ok -ne "YES") { Write-Host "Stopped. Batch #$($batch.id) stays validated and unpaid."; exit 0 }

Call-Api "POST" ("/api/g2p/batches/" + $batch.id + "/submit") $null $tm | Out-Null
Write-Host "Submitted by $Maker."
$tc = Login $Checker $pw
$res = Call-Api "POST" ("/api/g2p/batches/" + $batch.id + "/approve") $null $tc
Write-Host ("Approved by $Checker. Status: " + $res.status)

# 4. Watch it run
$final = @("COMPLETED", "PARTIALLY_COMPLETED", "FAILED", "HELD_INSUFFICIENT_FUNDS", "REJECTED")
$status = $res.status
for ($i = 0; $i -lt 60 -and ($final -notcontains $status); $i++) {
  Start-Sleep -Seconds 3
  $status = (Call-Api "GET" ("/api/g2p/batches/" + $batch.id) $null $tc).status
  Write-Host ("  ... " + $status)
}

$recs = @(Call-Api "GET" ("/api/g2p/batches/" + $batch.id + "/records") $null $tc)
Write-Host ""
Write-Host ("Batch #" + $batch.id + " finished: " + $status) -ForegroundColor Cyan
$recs | Select-Object row_no, beneficiary_name, id_value, amount, currency, status, error_code, error_reason, transfer_id | Format-Table -AutoSize -Wrap | Out-String | Write-Host
if ($status -eq "HELD_INSUFFICIENT_FUNDS") { Write-Host "The batch is held for funds. Nothing was sent. Do not retry it from the portal." -ForegroundColor Yellow }
Write-Host "See it in the portal: sign in as $Checker, Batches, batch #$($batch.id)."
