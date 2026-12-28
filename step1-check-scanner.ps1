# Step 1: find out which driver (WIA or TWAIN) the scanner works with, and test one manual scan.
# Run on the scanning PC, in a normal PowerShell window (not as admin).
#   powershell -ExecutionPolicy Bypass -File .\step1-check-scanner.ps1
# Switch the scan test with:  -Driver twain   and/or  -Source flatbed

param(
  [ValidateSet('wia','twain')] [string]$Driver = 'wia',
  [ValidateSet('feeder','glass')] [string]$Source = 'feeder',
  [switch]$SkipScan
)

$ErrorActionPreference = 'Continue'
Write-Host "== 1. NAPS2 ==" -ForegroundColor Cyan
$candidates = @(
  "$env:ProgramFiles\NAPS2\NAPS2.Console.exe",
  "${env:ProgramFiles(x86)}\NAPS2\NAPS2.Console.exe",
  "$env:LOCALAPPDATA\Programs\NAPS2\NAPS2.Console.exe"
)
$naps2 = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $naps2) {
  Write-Host "NAPS2 not found. Install it (free): https://www.naps2.com/download  (use the installer, not the portable zip)" -ForegroundColor Yellow
  Write-Host "Or:  winget install --id Cyanfish.NAPS2 -e"
  exit 1
}
Write-Host "Found: $naps2"

Write-Host "`n== 2. Scanners Windows sees (WIA) ==" -ForegroundColor Cyan
try {
  $dm = New-Object -ComObject WIA.DeviceManager
  if ($dm.DeviceInfos.Count -eq 0) { Write-Host "No WIA scanners found." -ForegroundColor Yellow }
  foreach ($d in $dm.DeviceInfos) {
    $name = ($d.Properties | Where-Object { $_.Name -eq 'Name' }).Value
    Write-Host "  WIA: $name"
  }
} catch { Write-Host "WIA query failed: $($_.Exception.Message)" -ForegroundColor Yellow }

Write-Host "`n== 3. Scanners NAPS2 sees ==" -ForegroundColor Cyan
foreach ($drv in 'wia','twain') {
  Write-Host "-- driver: $drv"
  & $naps2 --listdevices --driver $drv
}

if ($SkipScan) { exit 0 }

Write-Host "`n== 4. Test scan ($Driver, $Source, 200 dpi, grey) ==" -ForegroundColor Cyan
Write-Host "Put ONE page in the scanner now." -ForegroundColor Yellow
Read-Host "Press Enter to scan"
$out = Join-Path $env:TEMP "naps2-test-$(Get-Date -Format yyyyMMdd-HHmmss).pdf"
& $naps2 -o $out --driver $Driver --dpi 200 --bitdepth gray --source $Source --noprofile --verbose
Write-Host "NAPS2 exit code: $LASTEXITCODE"
if (Test-Path $out) {
  Write-Host "OK: $out ($((Get-Item $out).Length) bytes)" -ForegroundColor Green
  Start-Process $out
} else {
  Write-Host "No PDF produced. Try -Driver twain, or -Source glass, and send me the output above." -ForegroundColor Red
}
