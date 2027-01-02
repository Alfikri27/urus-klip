# Jembatan PC 1 -> Fold 4 (tanpa worker lokal di PC 1)
$ErrorActionPreference = "Continue"
$serial = "RRCT900MNNM"
$adb = "C:\Users\USER\AppData\Local\QuickMirror\adb.exe"

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -match "urus-klip\\worker\\server\.mjs|urus-potong\\worker\\server\.mjs"
} | ForEach-Object {
  Write-Output "Menghentikan worker PC PID $($_.ProcessId)"
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

& $adb -s $serial forward tcp:3890 tcp:3890
& $adb -s $serial forward tcp:3891 tcp:3891
& $adb -s $serial forward --list

$cfKlip = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "klip-api\.yml" }
if (-not $cfKlip) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-klip\publik\klip-api.yml","--protocol","http2","--logfile","C:\kerja\urus-klip\publik\tunnel-klip.log","run","urus-klip" -WindowStyle Hidden
}
$cfPotong = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "potong-api\.yml" }
if (-not $cfPotong) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-potong\publik\potong-api.yml","--protocol","http2","--logfile","C:\kerja\urus-potong\publik\tunnel-potong.log","run","urus-potong" -WindowStyle Hidden
}
Write-Output "Jembatan PC 1 -> Fold 4 siap."
