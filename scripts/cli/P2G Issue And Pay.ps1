<#
  GoPay Liberia: issue a government bill and pay it as a citizen from the command line (live or practice).
  The agency (lra.revenue) issues the reference, then the citizen wallet looks it up and pays it through the switch.

  Examples (from the repository folder):
    powershell -ep Bypass -File ".\scripts\cli\P2G Issue And Pay.ps1" -Service BIZ-REG -Amount 5.00
    powershell -ep Bypass -File ".\scripts\cli\P2G Issue And Pay.ps1" -Service CUS-DUTY -Amount 5.00 -Msisdn 181818118
    powershell -ep Bypass -File ".\scripts\cli\P2G Issue And Pay.ps1" -Service DL-FEE -Msisdn 28282828
  Pay a reference that already exists instead:
    powershell -ep Bypass -File ".\scripts\cli\P2G Issue And Pay.ps1" -Reference LRA-D-XXXXXX
#>
param(
  [string]$Service = "BIZ-REG",
  [string]$Amount = "5.00",
  [string]$Taxpayer = "Command Line Test Company",
  [string]$Msisdn = "89898989",
  [string]$Reference = "",
  [string]$BaseUrl = "http://localhost:3000",
  [string]$Revenue = "lra.revenue"
)
$ErrorActionPreference = "Stop"
$Headers = @{}
$Protected = @("LRA-D-0002", "LRA-C-0002", "LRA-C-125158")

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

Write-Host ""
Write-Host "GoPay Liberia P2G: issue a bill and pay it" -ForegroundColor Cyan
Write-Host "  App: $BaseUrl"
$sec = Read-Host "Password for $Revenue" -AsSecureString
$pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
$tr = (Call-Api "POST" "/api/auth/login" @{ username = $Revenue; password = $pw } $null).token

# 1. Issue the bill (or use an existing one)
if ($Reference) {
  $Reference = $Reference.Trim().ToUpper()
  if ($Protected -contains $Reference) { throw "$Reference is kept for the judges or under investigation. It must not be paid." }
  $ob = @(Call-Api "GET" "/api/p2g/obligations" $null $tr) | Where-Object { $_.reference -eq $Reference } | Select-Object -First 1
  if (-not $ob) { throw "Reference $Reference was not found." }
} else {
  $svc = @(Call-Api "GET" "/api/p2g/services" $null $tr) | Where-Object { $_.code -eq $Service.ToUpper() } | Select-Object -First 1
  if (-not $svc) { throw "Service $Service was not found. Use BIZ-REG, CUS-DUTY or DL-FEE." }
  $ob = Call-Api "POST" "/api/p2g/obligations" @{ serviceId = $svc.id; taxpayerName = $Taxpayer; amountDue = $Amount } $tr
  Write-Host ("Bill issued: " + $ob.reference + "  " + $svc.name + "  " + $ob.currency + " " + $ob.amount_due) -ForegroundColor Yellow
}
if ($ob.status -ne "UNPAID") { throw ("Reference " + $ob.reference + " is " + $ob.status + ", not UNPAID.") }

# 2. The citizen's wallet finds the bill through the switch
$biller = @(Call-Api "GET" "/api/citizen/billers" $null $null) | Where-Object { $_.payment_type -eq $ob.payment_type -and $_.agency_name -like "Liberia Revenue*" } | Select-Object -First 1
if (-not $biller) { throw ("No agency alias for payment type " + $ob.payment_type + ".") }
$bill = Call-Api "POST" "/api/citizen/lookup" @{ alias = $biller.alias; reference = $ob.reference } $null
Write-Host ""
Write-Host "Bill found through the switch:" -ForegroundColor Cyan
Write-Host ("  Agency:    " + $bill.agencyName)
Write-Host ("  Service:   " + $bill.serviceName + " (" + $bill.paymentType + ")")
Write-Host ("  Reference: " + $bill.reference)
Write-Host ("  Taxpayer:  " + $bill.taxpayerName)
Write-Host ("  Amount:    " + $bill.currency + " " + $bill.amountDue + "   Fee: 0.00")
Write-Host ("  Payer:     wallet number $Msisdn")
Write-Host ""

# 3. Confirm before any money moves
Write-Host "This will PAY the bill through the switch. Send it ONCE only." -ForegroundColor Red
$ok = Read-Host "Type YES to pay"
if ($ok -ne "YES") { Write-Host ("Stopped. " + $ob.reference + " stays UNPAID."); exit 0 }

$pay = $null
try {
  $pay = Call-Api "POST" "/api/citizen/pay" @{ msisdn = $Msisdn; alias = $biller.alias; reference = $bill.reference; amount = $bill.amountDue; currency = $bill.currency; paymentType = $bill.paymentType } $null
} catch {
  Write-Host ("Payment refused before any money moved. " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Do not retry. The reference stays UNPAID."
  exit 1
}
Write-Host ("Payment sent. Transfer: " + $pay.transferId) -ForegroundColor Green
if ($pay.receipt) { Write-Host ("Citizen receipt: " + $pay.receipt.receipt_no) }

# 4. Wait for the agency side to be credited (up to 2 minutes)
$paid = $false
for ($i = 0; $i -lt 40; $i++) {
  $o = @(Call-Api "GET" "/api/p2g/obligations?status=PAID" $null $tr) | Where-Object { $_.reference -eq $bill.reference } | Select-Object -First 1
  if ($o) { $paid = $true; break }
  Start-Sleep -Seconds 3
}
if (-not $paid) {
  Write-Host ("The switch accepted the payment, but GoPay has not been credited yet for " + $bill.reference + ".") -ForegroundColor Yellow
  Write-Host "Do NOT pay again. Note the reference and the time and tell the team. Reconciliation will flag it."
  exit 2
}
$split = (Call-Api "GET" ("/api/p2g/splits?reference=" + $bill.reference) $null $tr).rows | Where-Object { $_.reference -eq $bill.reference } | Select-Object -First 1
Write-Host ""
Write-Host ($bill.reference + " is PAID. Revenue split (rule version " + $split.rule_version + "):") -ForegroundColor Green
Write-Host ("  Collected (G):        " + $split.gross)
Write-Host ("  Collecting agency (A):" + " " + $split.agency_share)
Write-Host ("  Service partner (B):  " + $split.partner_share)
Write-Host ("  Hub fee:              " + $split.hub_fee)
Write-Host ("  DFSP fee commission:  " + $split.dfsp_fee)
Write-Host ("  Government treasury:  " + $split.treasury_share)
$rc = @(Call-Api "GET" ("/api/p2g/obligations/" + $bill.reference + "/receipts") $null $tr)
foreach ($x in $rc) { Write-Host ("  Receipt " + $x.party + ": " + $x.receipt_no) }
