# Jembatan PC 1 <-> Fold 4
# PC 1 hanya mengunduh video. File dikirim ke Fold 4 lewat USB (adb reverse 3892).
# Potong, analisis, render, dan pengiriman hasil ke bot/web tetap dari Fold 4.
$ErrorActionPreference = "Continue"
$serial = "RRCT900MNNM"
$adb = "C:\Users\USER\AppData\Local\QuickMirror\adb.exe"
$svc = "C:\kerja\fold4-jembatan\pc-jembatan.mjs"

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -match "urus-klip\\worker\\server\.mjs|urus-potong\\worker\\server\.mjs"
} | ForEach-Object {
  Write-Output "Menghentikan worker edit PC PID $($_.ProcessId)"
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

& $adb -s $serial forward --remove tcp:13890 2>$null
& $adb -s $serial forward --remove tcp:13891 2>$null
& $adb -s $serial forward tcp:3890 tcp:3890
& $adb -s $serial forward tcp:3891 tcp:3891
& $adb -s $serial reverse tcp:3892 tcp:3892
& $adb -s $serial forward --list
& $adb -s $serial reverse --list

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "pc-jembatan\.mjs" }
if (-not $running) {
  New-Item -ItemType Directory -Force -Path "C:\kerja\fold4-jembatan" | Out-Null
  Start-Process -FilePath "node" -ArgumentList $svc -WorkingDirectory "C:\kerja\fold4-jembatan" -WindowStyle Hidden -RedirectStandardOutput "C:\kerja\fold4-jembatan\svc.out.log" -RedirectStandardError "C:\kerja\fold4-jembatan\svc.err.log"
  Write-Output "Pengunduh PC dimulai."
} else {
  Write-Output "Pengunduh PC sudah berjalan."
}

$cfKlip = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "klip-api\.yml" }
if (-not $cfKlip) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-klip\publik\klip-api.yml","--protocol","http2","--logfile","C:\kerja\urus-klip\publik\tunnel-klip.log","run","urus-klip" -WindowStyle Hidden
}
$cfPotong = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "potong-api\.yml" }
if (-not $cfPotong) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-potong\publik\potong-api.yml","--protocol","http2","--logfile","C:\kerja\urus-potong\publik\tunnel-potong.log","run","urus-potong" -WindowStyle Hidden
}
Write-Output "Jembatan PC 1 <-> Fold 4 siap. Hasil tetap dikirim dari Fold 4."
