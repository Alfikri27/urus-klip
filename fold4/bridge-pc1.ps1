# Jembatan PC 1 <-> Fold 4
# PC 1 mengunduh video. Fold 4 memotong, menganalisis, merender, dan menggabungkan.
# Hasil dikirim balik ke PC 1 lewat USB, lalu disajikan ke web atau bot dari PC.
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

# Port publik 3890/3891 dipegang gateway PC. Fold 4 dicapai lewat 13890/13891.
& $adb -s $serial forward --remove tcp:3890 2>$null
& $adb -s $serial forward --remove tcp:3891 2>$null
& $adb -s $serial forward tcp:13890 tcp:3890
& $adb -s $serial forward tcp:13891 tcp:3891
# Fold 4 mengakses pengunduh PC di 127.0.0.1:3892
& $adb -s $serial reverse tcp:3892 tcp:3892
& $adb -s $serial forward --list
& $adb -s $serial reverse --list

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "pc-jembatan\.mjs" }
if (-not $running) {
  New-Item -ItemType Directory -Force -Path "C:\kerja\fold4-jembatan" | Out-Null
  Start-Process -FilePath "node" -ArgumentList $svc -WorkingDirectory "C:\kerja\fold4-jembatan" -WindowStyle Hidden -RedirectStandardOutput "C:\kerja\fold4-jembatan\svc.out.log" -RedirectStandardError "C:\kerja\fold4-jembatan\svc.err.log"
  Write-Output "Pengunduh/gateway PC dimulai."
} else {
  Write-Output "Pengunduh/gateway PC sudah berjalan."
}

$cfKlip = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "klip-api\.yml" }
if (-not $cfKlip) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-klip\publik\klip-api.yml","--protocol","http2","--logfile","C:\kerja\urus-klip\publik\tunnel-klip.log","run","urus-klip" -WindowStyle Hidden
}
$cfPotong = Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match "potong-api\.yml" }
if (-not $cfPotong) {
  Start-Process -FilePath "C:\Program Files (x86)\cloudflared\cloudflared.exe" -ArgumentList "tunnel","--config","C:\kerja\urus-potong\publik\potong-api.yml","--protocol","http2","--logfile","C:\kerja\urus-potong\publik\tunnel-potong.log","run","urus-potong" -WindowStyle Hidden
}
Write-Output "Jembatan PC 1 <-> Fold 4 siap."
